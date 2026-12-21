import { DiagnosticSeverity, DiagnosticTag } from 'vscode-languageserver/node';
import { ERRORS_DOCS_URL, errorDocsUrl, parseCodeFrame } from '../avenx/check.js';

export const SOURCE = 'avenx';

const SEVERITIES = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  hint: DiagnosticSeverity.Hint,
};

/**
 * @typedef {object} ConvertOptions
 * @property {{ docsUrl(code: string): string, remedies(code: string): string[] } | null} [catalogue]
 *   Documentation links and remedies, usually the project's `Checker`.
 * @property {boolean} [relatedInformation] Whether the client shows `relatedInformation`.
 */

/**
 * Converts a check record into an LSP diagnostic for `document`.
 * @param {import('../avenx/check.js').CheckRecord & { docsUrl?: string, remedies?: string[], data?: unknown, tags?: string[], source?: string }} record
 *   `source` replaces `avenx`; `docsUrl` and `remedies` replace the catalogue's; `data` is passed on (for code actions); the tag `unnecessary` greys the range out.
 * @param {import('../documents/document.js').AvenxDocument} document The text the record describes.
 * @param {ConvertOptions} [options]
 * @returns {import('vscode-languageserver/node').Diagnostic}
 */
export function toDiagnostic(record, document, { catalogue = null, relatedInformation = false } = {}) {
  const range = rangeOf(record, document);
  let message = record.message;
  if (!Number.isFinite(record.line) && record.frame) {
    // Without a position the frame is the only pointer to the place.
    message += `\n\n${record.frame}`;
  }

  const diagnostic = {
    range,
    severity: SEVERITIES[record.severity] ?? DiagnosticSeverity.Warning,
    code: record.code,
    codeDescription: {
      href: errorDocsUrl(record.code) ?? record.docsUrl ?? catalogue?.docsUrl(record.code) ?? ERRORS_DOCS_URL,
    },
    source: record.source ?? SOURCE,
    message,
    ...(record.tags?.includes('unnecessary') ? { tags: [DiagnosticTag.Unnecessary] } : {}),
    ...(record.data !== undefined ? { data: record.data } : {}),
  };

  // Remedies the message does not already spell out.
  const remedies = (record.remedies ?? catalogue?.remedies(record.code) ?? []).filter(
    (remedy) => !message.includes(remedy),
  );
  if (remedies.length > 0) {
    if (relatedInformation) {
      diagnostic.relatedInformation = remedies.map((remedy) => ({
        location: { uri: document.uri, range },
        message: `Fix: ${remedy}`,
      }));
    } else {
      diagnostic.message += `\n\nFix: ${remedies.join('\nFix: ')}`;
    }
  }
  return diagnostic;
}

/**
 * The range a record points at.
 *
 * Some avenx-core records count lines from the start of the template instead
 * of the file (AVX_W65–W75 on main, 2026-12); `avenx check` prints them the
 * same way. When the code frame's marked line does not match the document
 * there, the record is moved to the line that does, preferring the nearest
 * one after the reported line. The caret width gives the length.
 * @param {import('../avenx/check.js').CheckRecord} record
 * @param {import('../documents/document.js').AvenxDocument} document
 * @returns {import('vscode-languageserver/node').Range}
 */
export function rangeOf(record, document) {
  const location = locate(record, document);
  if (!Number.isFinite(location.column) && !Number.isFinite(location.endLine)) {
    return lineRange(document, document.lineOfAvenx(location.line));
  }
  return document.rangeFromAvenx(location);
}

/**
 * @param {import('../avenx/check.js').CheckRecord} record
 * @param {import('../documents/document.js').AvenxDocument} document
 * @returns {{ line?: number, column?: number, length?: number, endLine?: number, endColumn?: number }}
 */
function locate(record, document) {
  const { line, column, length, endLine, endColumn } = record;
  const location = { line, column, length, endLine, endColumn };
  const frame = parseCodeFrame(record.frame);
  if (!frame || frame.text.trim() === '') {
    return location;
  }
  const lines = document.text.split(/\r?\n/);
  const wanted = frame.text.trim();
  const matches = (index) => lines[index]?.trim() === wanted;
  const reported = Number.isFinite(line) ? line - 1 : Number.isFinite(frame.line) ? frame.line - 1 : 0;

  let index = reported;
  if (!matches(index)) {
    const after = lines.findIndex((_, i) => i > reported && matches(i));
    index = after !== -1 ? after : lines.findLastIndex((_, i) => i < reported && matches(i));
  }
  if (index === -1) {
    return location;
  }

  // The frame line may be indented differently than the document line.
  const shift = lines[index].indexOf(wanted) - frame.text.indexOf(wanted);
  const caretColumn = frame.column + shift;
  const sameLine = index === reported && Number.isFinite(column);
  return {
    line: index + 1,
    column: sameLine ? column : caretColumn,
    length: Number.isFinite(length) || Number.isFinite(endLine) ? length : frame.length,
    endLine: sameLine ? endLine : undefined,
    endColumn: sameLine ? endColumn : undefined,
  };
}

/**
 * The line without its leading and trailing whitespace (the whole line when blank).
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {number} index 0-based.
 * @returns {import('vscode-languageserver/node').Range}
 */
function lineRange(document, index) {
  const start = document.lineStarts[index];
  const end = index + 1 < document.lineStarts.length ? document.lineStarts[index + 1] : document.text.length;
  const text = document.text.slice(start, end).replace(/\r?\n$/, '');
  const first = text.length - text.trimStart().length;
  const last = text.trimEnd().length;
  return first < last ? document.rangeAt(start + first, start + last) : document.rangeAt(start, start + text.length);
}
