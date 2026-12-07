/**
 * Syntax errors in `<action>` and `<resource>` bodies (#40, follow-up 1 of
 * the JavaScript spike #20).
 *
 * A body is ordinary JavaScript that the build parses; one that does not
 * parse fails the build, but avenx-core reports nothing while typing. The
 * server parses each body with the parser and options of the project's own
 * avenx-core ({@link import('../avenx/adapter.js').AvenxCore#actionParser})
 * and reports the first error at its exact position, code {@link ACTION_SYNTAX_CODE}.
 */
import { pathKey } from '../project/paths.js';
import { computeLineStarts } from '../documents/positions.js';
import { isSuppressed } from '../javascript/suppressed.js';
import { FRAME_PREFIX } from '../javascript/virtualFile.js';
import { positionOf } from './place.js';

/** The server's code for a body that does not parse; avenx-core has none. */
export const ACTION_SYNTAX_CODE = 'AVX_LS01';

/** Where {@link ACTION_SYNTAX_CODE} is documented. */
export const ACTION_SYNTAX_DOCS_URL =
  'https://github.com/Avenx-JS/language-server/tree/main/packages/server#codes-of-the-server';

/**
 * @typedef {import('../avenx/check.js').CheckRecord & {
 *   origin: 'javascript',
 *   docsUrl: string,
 *   source?: string,
 * }} JavaScriptRecord
 */

/**
 * The first syntax error of one body, as the compiler would hit it.
 *
 * The compiler parses the trimmed body, and a `<resource>` body after
 * `resourceBody` (which may add a `return`). The error's position is mapped
 * back into `text`; one inside what the compiler added lands on the nearest
 * character of the body.
 * @param {import('../avenx/adapter.js').ActionParser} parser
 * @param {string} text The body as written.
 * @param {'action' | 'resource'} kind
 * @returns {{ message: string, offset: number } | null} `offset` into `text`; null when it parses.
 */
export function actionSyntaxError(parser, text, kind) {
  const trimmed = text.trim();
  if (trimmed === '') {
    return null;
  }
  const lead = text.length - text.trimStart().length;
  let source = trimmed;
  let at = 0;
  if (kind === 'resource') {
    source = parser.resourceBody(trimmed);
    at = Math.max(0, source.indexOf(trimmed));
  }
  const error = parser.parse(source);
  if (!error) {
    return null;
  }
  const offset = lead + Math.min(Math.max(error.pos - at, 0), trimmed.length);
  return { message: cleanMessage(error.message), offset };
}

/**
 * The parser's message without the `(line:column)` it appends, which counts
 * from the start of the body, not of the file.
 * @param {string} message
 * @returns {string}
 */
export function cleanMessage(message) {
  return message.replace(/\s*\(\d+:\d+\)\s*$/, '');
}

/**
 * What to mark for an error at `offset`: the character there, or, at a line
 * break or the end of the body (an unexpected end), the last character
 * before it. A surrogate pair counts as one character.
 * @param {string} text The whole file.
 * @param {number} offset Of the error.
 * @param {number} bodyStart
 * @param {number} bodyEnd
 * @returns {{ start: number, length: number }}
 */
export function markedSpan(text, offset, bodyStart, bodyEnd) {
  const isBreak = (i) => text[i] === '\n' || text[i] === '\r';
  let start = offset;
  if (start >= bodyEnd || isBreak(start)) {
    let i = Math.min(start, bodyEnd) - 1;
    while (i >= bodyStart && /\s/.test(text[i])) i--;
    if (i < bodyStart) {
      return { start: offset, length: 0 };
    }
    start = isLowSurrogate(text, i) && isHighSurrogate(text, i - 1) && i - 1 >= bodyStart ? i - 1 : i;
  }
  const pair = isHighSurrogate(text, start) && isLowSurrogate(text, start + 1);
  return { start, length: pair ? 2 : 1 };
}

/**
 * @param {string} text
 * @param {number} i
 * @returns {boolean}
 */
function isHighSurrogate(text, i) {
  const code = text.charCodeAt(i);
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * @param {string} text
 * @param {number} i
 * @returns {boolean}
 */
function isLowSurrogate(text, i) {
  const code = text.charCodeAt(i);
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Checks the bodies of a file and remembers each body's result, so a
 * keystroke re-parses only the body it changed. One cache per file, rebuilt
 * on every check: bodies that are gone are dropped.
 */
export class ActionSyntaxCheck {
  constructor() {
    /** @type {Map<string, { parser: object, results: Map<string, { message: string, offset: number } | null> }>} */
    this._files = new Map();
  }

  /**
   * The {@link ACTION_SYNTAX_CODE} records of one file.
   * @param {object} options
   * @param {import('../avenx/adapter.js').ActionParser} options.parser
   * @param {string} options.filePath
   * @param {string} options.text The file's text.
   * @param {import('../regions/model.js').ActionBody[]} options.bodies From `actionBodies`.
   * @param {ReadonlyArray<import('../avenx/check.js').CheckRecord>} [options.compilerRecords]
   *   What the compiler reported for this file: a body it has an error in is not reported again.
   * @returns {JavaScriptRecord[]}
   */
  check({ parser, filePath, text, bodies, compilerRecords = [] }) {
    const key = pathKey(filePath);
    const previous = this._files.get(key);
    const reusable = previous?.parser === parser ? previous.results : new Map();
    const results = new Map();
    const compilerErrors = errorOffsets(compilerRecords, filePath, text);
    const records = [];

    for (const body of bodies) {
      // The compiler skips an action without a name, and so does this check.
      if (body.name === null || body.name.trim() === '') {
        continue;
      }
      const cacheKey = `${body.kind}\0${body.text}`;
      let result = results.get(cacheKey) ?? reusable.get(cacheKey);
      if (result === undefined) {
        result = actionSyntaxError(parser, body.text, body.kind);
      }
      results.set(cacheKey, result);
      if (!result || compilerErrors.some((offset) => offset >= body.bodyStart && offset <= body.bodyEnd)) {
        continue;
      }
      const span = markedSpan(text, body.bodyStart + result.offset, body.bodyStart, body.bodyEnd);
      const { line, column } = positionOf(text, span.start);
      records.push({
        origin: 'javascript',
        file: filePath,
        code: ACTION_SYNTAX_CODE,
        severity: 'error',
        message: result.message,
        line,
        column,
        length: span.length,
        docsUrl: ACTION_SYNTAX_DOCS_URL,
      });
    }
    this._files.set(key, { parser, results });
    return records;
  }

  /**
   * Drops the cache of a file (closed, deleted).
   * @param {string} filePath
   */
  forget(filePath) {
    this._files.delete(pathKey(filePath));
  }
}

/**
 * Offsets of the positioned errors the compiler reported for `filePath`
 * (records without a file are about the unit's own file).
 * @param {ReadonlyArray<import('../avenx/check.js').CheckRecord>} records
 * @param {string} filePath
 * @param {string} text
 * @returns {number[]}
 */
function errorOffsets(records, filePath, text) {
  const key = pathKey(filePath);
  const errors = records.filter(
    (record) =>
      record.severity === 'error' && Number.isFinite(record.line) && (!record.file || pathKey(record.file) === key),
  );
  if (errors.length === 0) {
    return [];
  }
  const starts = computeLineStarts(text);
  return errors.map((record) => {
    const lineStart = starts[Math.min(Math.max(record.line - 1, 0), starts.length - 1)];
    return lineStart + (Number.isFinite(record.column) && record.column >= 1 ? record.column - 1 : 0);
  });
}

// ---- type errors (#39) ----

/** The `source` of type-check diagnostics, so users can tell them from avenx-core's. */
export const TYPE_CHECK_SOURCE = 'avenx(ts)';

/** Where the type check and its suppressed codes are documented. */
export const TYPE_CHECK_DOCS_URL =
  'https://github.com/Avenx-JS/language-server/tree/main/packages/server#type-checking';

/**
 * TypeScript's type errors in the action bodies and expressions of a
 * component (`avenx.diagnostics.typeCheck`, #39), from the project's
 * JavaScript service: semantic diagnostics of the generated file whose range
 * maps into the component, without the codes of `javascript/suppressed.js`.
 * Code `TS<number>`, source {@link TYPE_CHECK_SOURCE}.
 *
 * `// @ts-ignore` and `// @ts-expect-error` in an action body work as in any
 * JavaScript file.
 * @param {object} options
 * @param {import('../javascript/service.js').JavaScriptService} options.service
 * @param {string} options.uri The component.
 * @param {string} options.filePath Its path, for the records.
 * @param {'warning' | 'error'} options.severity
 * @param {(document: import('../documents/document.js').AvenxDocument) => boolean} options.isCurrent
 *   Whether the text the service has is the one being checked; null is returned otherwise.
 * @param {{ isCancellationRequested: boolean }} [options.token] Stops TypeScript at its next check.
 * @returns {Promise<JavaScriptRecord[] | null>} Null for an outdated text.
 */
export function typeCheckRecords({ service, uri, filePath, severity, isCurrent, token }) {
  return service.request(uri, 'semantic diagnostics', token, ({ ts, languageService, fileName, file, document }) => {
    if (!isCurrent(document)) {
      return null;
    }
    const records = [];
    for (const diagnostic of languageService.getSemanticDiagnostics(fileName)) {
      if (diagnostic.start === undefined || isSuppressed(diagnostic.code)) {
        continue;
      }
      const range = file.offsets.toSourceRange(diagnostic.start, diagnostic.start + (diagnostic.length ?? 0));
      if (!range || range.end <= range.start) {
        continue; // about the generated frame, not the user's code
      }
      const start = positionOf(document.text, range.start);
      const end = positionOf(document.text, range.end);
      records.push({
        origin: 'javascript',
        file: filePath,
        code: `TS${diagnostic.code}`,
        severity,
        message: ts
          .flattenDiagnosticMessageText(diagnostic.messageText, '\n')
          .replaceAll(`${FRAME_PREFIX}Component`, 'Component'),
        line: start.line,
        column: start.column,
        endLine: end.line,
        endColumn: end.column,
        source: TYPE_CHECK_SOURCE,
        docsUrl: TYPE_CHECK_DOCS_URL,
      });
    }
    return records;
  });
}
