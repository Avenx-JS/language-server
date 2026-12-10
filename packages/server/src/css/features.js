/**
 * Completion, hover, colors and validation of the CSS language service on a
 * document's virtual CSS (see `registry.js`), with ranges converted back to
 * the document.
 *
 * The virtual text has the file's offsets, so a position is converted by its
 * offset: the virtual document gives positions in UTF-16, the real one in
 * the negotiated encoding.
 */
import { DiagnosticSeverity, InsertTextFormat } from 'vscode-languageserver/node';
import { plain } from '../completion/tags.js';
import { declaredDefs, defUses, styleBodies } from '../styles/defs.js';
import { inCss } from './virtualCss.js';

/** The `source` of the CSS diagnostics. */
export const CSS_SOURCE = 'avenx(css)';

/**
 * @typedef {import('./registry.js').CssContext} CssContext
 * @typedef {import('../documents/document.js').AvenxDocument} AvenxDocument
 * @typedef {import('vscode-languageserver/node').Range} Range
 */

/**
 * @param {CssContext} context
 * @param {AvenxDocument} document
 * @param {Range} range In the virtual document.
 * @returns {Range} In the document.
 */
function toRange(context, document, range) {
  return document.rangeAt(context.textDocument.offsetAt(range.start), context.textDocument.offsetAt(range.end));
}

/**
 * @param {CssContext} context
 * @param {AvenxDocument} document
 * @param {{ range: Range, newText: string }} edit
 */
const toEdit = (context, document, edit) => ({ ...edit, range: toRange(context, document, edit.range) });

/**
 * CSS completion at an offset in CSS (properties, values, at-rules, …).
 * @param {CssContext} context
 * @param {AvenxDocument} document
 * @param {number} offset
 * @param {{ snippets: boolean }} options Off: snippet items become plain text.
 * @returns {{ items: import('vscode-languageserver/node').CompletionItem[], isIncomplete: boolean } | null}
 *   Null outside CSS.
 */
export function cssCompletion(context, document, offset, { snippets }) {
  if (!inCss(context.css, offset)) {
    return null;
  }
  // `@me|` was rewritten to `_me` like a token reference: put the `@` back, so an at-rule can complete.
  const typing = context.css.masked.find((m) => m.start < offset && offset <= m.end);
  let { textDocument, stylesheet } = context;
  if (typing) {
    const text = context.css.text;
    textDocument = context.api.TextDocument.create(
      textDocument.uri,
      textDocument.languageId,
      textDocument.version,
      `${text.slice(0, typing.start)}@${text.slice(typing.start + 1)}`,
    );
    stylesheet = context.service.parseStylesheet(textDocument);
  }
  const list = context.service.doComplete(textDocument, textDocument.positionAt(offset), stylesheet);
  // After `@` only at-rules: the Avenx items offer the tokens there, and a value makes no sense.
  const lineStart = Math.max(context.css.text.lastIndexOf('\n', offset - 1) + 1, 0);
  const atWord = /(^|[^\w@-])@[\w-]*$/.test(document.text.slice(lineStart, offset));
  const items = list.items
    .filter((item) => !atWord || item.label.startsWith('@'))
    .map((item) => {
      const converted = { ...item };
      const textEdit = item.textEdit;
      if (textEdit && 'range' in textEdit) {
        converted.textEdit = toEdit(context, document, textEdit);
      } else if (textEdit) {
        const insert = toRange(context, document, textEdit.insert);
        const replace = toRange(context, document, textEdit.replace);
        converted.textEdit = { newText: textEdit.newText, insert, replace };
      }
      if (item.additionalTextEdits) {
        converted.additionalTextEdits = item.additionalTextEdits.map((edit) => toEdit(context, document, edit));
      }
      if (!snippets && item.insertTextFormat === InsertTextFormat.Snippet) {
        converted.insertTextFormat = InsertTextFormat.PlainText;
        if (converted.textEdit)
          converted.textEdit = { ...converted.textEdit, newText: plain(converted.textEdit.newText) };
        if (converted.insertText) converted.insertText = plain(converted.insertText);
      }
      return converted;
    });
  return { items, isIncomplete: Boolean(list.isIncomplete) };
}

/**
 * CSS hover (property and at-rule documentation, selector specificity, …).
 * @param {CssContext} context
 * @param {AvenxDocument} document
 * @param {number} offset
 * @returns {{ markdown: string, start: number, end: number } | null}
 */
export function cssHover(context, document, offset) {
  if (!inCss(context.css, offset)) {
    return null;
  }
  const hover = context.service.doHover(
    context.textDocument,
    context.textDocument.positionAt(offset),
    context.stylesheet,
  );
  if (!hover?.contents) {
    return null;
  }
  const markdown = markdownOf(hover.contents);
  if (!markdown) {
    return null;
  }
  const range = hover.range;
  if (!range) {
    return { markdown, start: offset, end: offset };
  }
  const start = context.textDocument.offsetAt(range.start);
  return { markdown, start, end: context.textDocument.offsetAt(range.end) };
}

/**
 * @param {unknown} contents `MarkupContent`, `MarkedString` or an array of those.
 * @returns {string}
 */
function markdownOf(contents) {
  if (Array.isArray(contents)) {
    return contents.map(markdownOf).filter(Boolean).join('\n\n');
  }
  if (typeof contents === 'string') {
    return contents;
  }
  if (contents && typeof contents === 'object' && 'value' in contents) {
    const { value, language } = /** @type {{ value: string, language?: string }} */ (contents);
    return language ? `\`\`\`${language}\n${value}\n\`\`\`` : value;
  }
  return '';
}

/**
 * The CSS diagnostics of a document, without those about what the virtual
 * text rewrote (token references) and, in `style` attributes, without empty
 * rule warnings (`style=""` is no rule).
 * @param {CssContext} context
 * @param {AvenxDocument} document
 * @returns {import('vscode-languageserver/node').Diagnostic[]}
 */
export function cssDiagnostics(context, document) {
  const template = document.kind === 'component' || document.kind === 'page';
  return context.service
    .doValidation(context.textDocument, context.stylesheet)
    .filter((diagnostic) => {
      if (template && diagnostic.code === 'emptyRules') {
        return false;
      }
      const start = context.textDocument.offsetAt(diagnostic.range.start);
      const end = context.textDocument.offsetAt(diagnostic.range.end);
      return !context.css.masked.some((m) => start <= m.end && m.start <= end);
    })
    .map((diagnostic) => ({
      range: toRange(context, document, diagnostic.range),
      severity: diagnostic.severity ?? DiagnosticSeverity.Warning,
      ...(diagnostic.code !== undefined ? { code: diagnostic.code } : {}),
      source: CSS_SOURCE,
      message: diagnostic.message,
    }));
}

// ---------------------------------------------------------------------------
// Colors

/** @type {WeakMap<object, Map<string, import('vscode-languageserver/node').Color | null>>} service → value → color */
const valueColors = new WeakMap();

/**
 * A value on its own, parsed by the service: the color it is, if it is one.
 * @param {CssContext} context
 * @param {string} value `#6366f1`, `rgb(…)`, `white`, …
 * @returns {{ color: import('vscode-languageserver/node').Color, presentations: (color: import('vscode-languageserver/node').Color) => string[] } | null}
 */
function colorOfValue(context, value) {
  const mini = (text) => {
    const textDocument = context.api.TextDocument.create('avenx-css:value', 'css', 0, text);
    return { textDocument, stylesheet: context.cssService.parseStylesheet(textDocument) };
  };
  const prefix = 'x{color:';
  let cache = valueColors.get(context.cssService);
  if (!cache) {
    cache = new Map();
    valueColors.set(context.cssService, cache);
  }
  if (!cache.has(value)) {
    const { textDocument, stylesheet } = mini(`${prefix}${value}}`);
    const found = context.cssService
      .findDocumentColors(textDocument, stylesheet)
      .find(
        (info) =>
          info.range.start.character === prefix.length && info.range.end.character === prefix.length + value.length,
      );
    cache.set(value, found?.color ?? null);
  }
  const color = cache.get(value);
  if (!color) {
    return null;
  }
  return {
    color,
    presentations: (next) => {
      const { textDocument, stylesheet } = mini(`${prefix}${value}}`);
      const range = {
        start: { line: 0, character: prefix.length },
        end: { line: 0, character: prefix.length + value.length },
      };
      return context.cssService.getColorPresentations(textDocument, stylesheet, next, range).map((p) => p.label);
    },
  };
}

/**
 * The colors of a document: CSS literals, the values of `@def` declarations
 * and, on a token reference, the color of the value that wins.
 * @param {CssContext} context
 * @param {AvenxDocument} document
 * @param {import('../regions/model.js').RegionMap} map
 * @param {Map<string, import('../styles/defs.js').LocatedDef[]>} defs The project's tokens.
 * @returns {import('vscode-languageserver/node').ColorInformation[]}
 */
export function documentColors(context, document, map, defs) {
  const colors = context.service
    .findDocumentColors(context.textDocument, context.stylesheet)
    .map((info) => ({ color: info.color, range: toRange(context, document, info.range) }));
  if (document.kind !== 'componentCss' && document.kind !== 'pageCss') {
    return colors;
  }
  for (const def of declaredDefs(map.text)) {
    const found = colorOfValue(context, def.value);
    if (found) {
      colors.push({ color: found.color, range: document.rangeAt(def.valueStart, def.valueEnd) });
    }
  }
  for (const use of defUses(map.text, styleBodies(map))) {
    const value = defs.get(use.name)?.at(-1)?.value;
    const found = value === undefined ? null : colorOfValue(context, value);
    if (found) {
      colors.push({ color: found.color, range: document.rangeAt(use.at, use.end) });
    }
  }
  return colors;
}

/**
 * How a picked color is written at `range`.
 *
 * - On a token reference (`@primary`) the reference stays: the one
 *   presentation is the reference itself. When the declaration that wins is
 *   in the same stylesheet, its value is changed instead (an additional
 *   edit), in the notation it is written in.
 * - On an `@def` value, or any CSS color, the service's notations.
 * @param {CssContext} context
 * @param {AvenxDocument} document
 * @param {import('../regions/model.js').RegionMap} map
 * @param {Map<string, import('../styles/defs.js').LocatedDef[]>} defs
 * @param {import('vscode-languageserver/node').Color} color
 * @param {Range} range
 * @returns {import('vscode-languageserver/node').ColorPresentation[]}
 */
export function colorPresentations(context, document, map, defs, color, range) {
  const start = document.offsetAt(range.start);
  const end = document.offsetAt(range.end);
  const stylesheet = document.kind === 'componentCss' || document.kind === 'pageCss';

  const use = stylesheet ? defUses(map.text, styleBodies(map)).find((u) => u.at === start && u.end === end) : null;
  if (use) {
    const reference = `@${use.name}`;
    const presentation = { label: reference, textEdit: { range, newText: reference } };
    const winner = defs.get(use.name)?.at(-1);
    const found = winner ? colorOfValue(context, winner.value) : null;
    if (found && winner.document.uri === document.uri) {
      const newText = sameNotation(winner.value, found.presentations(color));
      presentation.additionalTextEdits = [{ range: document.rangeAt(winner.valueStart, winner.valueEnd), newText }];
    }
    return [presentation];
  }

  const def = stylesheet ? declaredDefs(map.text).find((d) => d.valueStart === start && d.valueEnd === end) : null;
  if (def) {
    const found = colorOfValue(context, def.value);
    return (found?.presentations(color) ?? []).map((label) => ({ label, textEdit: { range, newText: label } }));
  }

  const virtualRange = {
    start: context.textDocument.positionAt(start),
    end: context.textDocument.positionAt(end),
  };
  return context.service
    .getColorPresentations(context.textDocument, context.stylesheet, color, virtualRange)
    .map((presentation) => ({
      ...presentation,
      ...(presentation.textEdit ? { textEdit: toEdit(context, document, presentation.textEdit) } : {}),
      ...(presentation.additionalTextEdits
        ? { additionalTextEdits: presentation.additionalTextEdits.map((edit) => toEdit(context, document, edit)) }
        : {}),
    }));
}

/**
 * The presentation in the notation `value` is written in.
 * @param {string} value
 * @param {string[]} labels `rgb(…)`, `#…`, `hsl(…)`, `hwb(…)`, …
 * @returns {string}
 */
function sameNotation(value, labels) {
  const lower = value.trim().toLowerCase();
  // `rgba(` → `rgb`, `hsla(` → `hsl`; a named color (`white`) → hex.
  const notation = /^[a-z]+(?=\()/.exec(lower)?.[0].replace(/a$/, '') ?? '#';
  return labels.find((label) => label.toLowerCase().startsWith(notation)) ?? labels[0];
}
