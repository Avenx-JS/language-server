import { CompletionItemKind, InsertTextFormat, MarkupKind } from 'vscode-languageserver/node';
import { collectSymbols, loopVariablesAt } from './symbols.js';

/** Bare helpers that are functions; the others are values. */
const FUNCTION_HELPERS = new Set(['$emit', '$watch', '$watchEffect', '$nextTick', 'signal']);

/**
 * Component members only reachable through `this.` that `componentHelpers.js`
 * does not list (it covers the `$` ones): `this.state`, `this.props`, `this.el`.
 */
const THIS_PROPERTIES = [
  { name: 'state', documentation: 'The reactive state; `this.state.count` is `count`.' },
  { name: 'props', documentation: 'The props the parent passed.' },
  { name: 'el', documentation: "The component's root element, like `$element`." },
];

/** Directives that bind a state key, not an expression. */
const BINDING_DIRECTIVES = new Set(['data-ax-bind', 'data-ax-model']);

/**
 * Directives the issue requires that older html-data lacks (1.0.0-rc.1 and
 * main, 2026-12, have no `data-ax-ref`).
 */
export const EXTRA_ATTRIBUTES = [
  {
    name: 'data-ax-ref',
    description: 'Names the element; actions reach it as `$refs.<name>`. The value is a name, not an expression.',
  },
];

/**
 * @typedef {import('./tags.js').CompletionContext & { map: import('../regions/model.js').RegionMap }} SymbolContext
 */

/**
 * Inside an expression (`{{ }}`, `@click="…"`, `data-ax-*="…"`, `<computed
 * value="…">`, `<@if (…)>`, `<@for …>`): the component's symbols, the loop
 * variables in scope and the bare helpers; after `state.`, `this.`, `$refs.`
 * their members.
 * @param {SymbolContext} context
 * @param {import('../regions/model.js').RegionHit} hit
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
export function completeExpression(context, hit) {
  const before = context.document.text.slice(hit.start, context.offset);
  const members = completeMembers(context, before);
  if (members) {
    return members;
  }
  if (/(?:\.|\?\.)\s*[\w$]*$/.test(before) || inString(before)) {
    return []; // a member of something else, or text
  }
  const word = /[\w$]*$/.exec(before)[0];
  const range = context.document.rangeAt(context.offset - word.length, context.offset);
  const symbols = collectSymbols(context.map, context.metadata.lifecycleHooks);

  if (hit.attribute && BINDING_DIRECTIVES.has(hit.attribute.name.toLowerCase())) {
    return symbols.state.map((symbol) => stateItem(symbol, range));
  }
  const items = [
    ...loopVariablesAt(context.map, context.offset).map((symbol) => ({
      label: symbol.name,
      kind: CompletionItemKind.Variable,
      detail: symbol.name === 'index' ? 'loop index' : 'loop variable',
      documentation: markdown(`Bound by \`${symbol.value}\`.`),
      sortText: `0${symbol.name}`,
      textEdit: { range, newText: symbol.name },
    })),
    ...symbols.state.map((symbol) => stateItem(symbol, range)),
    ...symbols.computed.map((symbol) => computedItem(symbol, range)),
    ...symbols.actions.map((symbol) => actionItem(symbol, range, context.snippets)),
    ...symbols.resources.map((symbol) => resourceItem(symbol, range)),
    ...context.metadata.bareHelpers.map((name) => helperItem(name, range)),
  ];
  if (hit.kind === 'event') {
    items.push({
      label: 'event',
      kind: CompletionItemKind.Variable,
      detail: 'DOM event',
      documentation: markdown('The event the handler runs for.'),
      sortText: '1event',
      textEdit: { range, newText: 'event' },
    });
  }
  return dedupe(items);
}

/**
 * Inside an action or resource body: members after `state.`, `this.state.`,
 * `this.$refs.`, `$refs.` and `this.`. Bare names are left to JavaScript
 * completion (#20).
 * @param {SymbolContext} context
 * @param {import('../regions/model.js').RegionHit} hit
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
export function completeActionBody(context, hit) {
  const before = context.document.text.slice(hit.start, context.offset);
  return inString(before) ? [] : (completeMembers(context, before) ?? []);
}

/**
 * Members after `state.` / `this.state.` (state keys and computed values),
 * `$refs.` / `this.$refs.` (refs) and `this.` (everything on the component).
 * @param {SymbolContext} context
 * @param {string} before The expression text up to the cursor.
 * @returns {import('vscode-languageserver/node').CompletionItem[] | null} Null when not after one of those.
 */
function completeMembers(context, before) {
  const match = /(?:^|[^\w$.])((?:this\s*\.\s*)?(?:state|\$refs)|this)\s*\??\.\s*([\w$]*)$/.exec(before);
  if (!match) {
    return null;
  }
  const owner = match[1].replace(/\s/g, '');
  const range = context.document.rangeAt(context.offset - match[2].length, context.offset);
  const symbols = collectSymbols(context.map, context.metadata.lifecycleHooks);

  if (owner.endsWith('state')) {
    return [
      ...symbols.state.map((symbol) => stateItem(symbol, range)),
      ...symbols.computed.map((symbol) => computedItem(symbol, range)),
    ];
  }
  if (owner.endsWith('$refs')) {
    return symbols.refs.map((symbol) => ({
      label: symbol.name,
      kind: CompletionItemKind.Property,
      detail: 'data-ax-ref',
      documentation: markdown(`The element with \`data-ax-ref="${symbol.name}"\`.`),
      textEdit: { range, newText: symbol.name },
    }));
  }
  // this.
  return dedupe([
    ...THIS_PROPERTIES.map(({ name, documentation }) => ({
      label: name,
      kind: CompletionItemKind.Property,
      detail: 'component',
      documentation: markdown(documentation),
      textEdit: { range, newText: name },
    })),
    ...symbols.actions.map((symbol) => actionItem(symbol, range, context.snippets)),
    ...symbols.computed.map((symbol) => computedItem(symbol, range)),
    ...symbols.resources.map((symbol) => resourceItem(symbol, range)),
    ...context.metadata.bareHelpers.filter((name) => name.startsWith('$')).map((name) => helperItem(name, range)),
    ...context.metadata.thisMembers.map((name) => ({
      label: name,
      kind: CompletionItemKind.Property,
      detail: 'component',
      textEdit: { range, newText: name },
    })),
  ]);
}

/**
 * Attribute names on template elements: events (`@click`, …) and directives
 * (`data-ax-*`) from the metadata, plus `data-ax-ref`.
 * @param {SymbolContext} context
 * @param {import('../regions/model.js').RegionHit} hit
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
export function completeHtmlAttributes(context, hit) {
  const place = attributeNamePlace(context, hit);
  if (!place) {
    return [];
  }
  const { range, others } = place;
  const present = new Set(others.map((a) => a.name));
  const known = new Set(context.metadata.globalAttributes.map((a) => a.name));
  return [...context.metadata.globalAttributes, ...EXTRA_ATTRIBUTES.filter((a) => !known.has(a.name))]
    .filter((candidate) => !present.has(candidate.name))
    .map((candidate) => ({
      label: candidate.name,
      kind: candidate.name.startsWith('@') ? CompletionItemKind.Event : CompletionItemKind.Property,
      detail: candidate.name.startsWith('@') ? 'Avenx event' : 'Avenx directive',
      ...(candidate.description ? { documentation: markdown(candidate.description) } : {}),
      textEdit: { range, newText: context.snippets ? `${candidate.name}="$1"` : `${candidate.name}=""` },
      insertTextFormat: context.snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
    }));
}

/**
 * Where an attribute name typed at the cursor of an open tag goes.
 * @param {SymbolContext} context
 * @param {import('../regions/model.js').RegionHit} hit In the open tag of `hit.element`.
 * @returns {{ range: import('vscode-languageserver/node').Range, others: import('../regions/model.js').Attribute[] } | null}
 *   The range to replace and the tag's other attributes; null when the
 *   cursor is in or past a value, or after stray characters (`<div <|`).
 */
export function attributeNamePlace(context, hit) {
  const { offset } = context;
  const attribute = hit.attribute;
  if (attribute && (attribute.valueStart !== -1 ? offset >= attribute.valueStart : offset > attribute.nameEnd)) {
    return null;
  }
  if (!/[\s\w@:.-]$/.test(context.document.text.slice(Math.max(0, offset - 1), offset))) {
    return null;
  }
  const typing = attribute && offset <= attribute.nameEnd ? attribute : null;
  return {
    range: context.document.rangeAt(typing ? typing.start : offset, offset),
    others: hit.element.attributes.filter((a) => a !== typing),
  };
}

/**
 * @param {import('./symbols.js').ComponentSymbol} symbol
 * @param {import('vscode-languageserver/node').Range} range
 * @returns {import('vscode-languageserver/node').CompletionItem}
 */
function stateItem(symbol, range) {
  return {
    label: symbol.name,
    kind: CompletionItemKind.Variable,
    detail: symbol.value === undefined ? 'state' : `state = ${symbol.value}`,
    documentation: markdown(
      symbol.value === undefined ? 'State key.' : `State key, initially \`${symbol.value.replace(/`/g, "'")}\`.`,
    ),
    sortText: `1${symbol.name}`,
    textEdit: { range, newText: symbol.name },
  };
}

/**
 * @param {import('./symbols.js').ComponentSymbol} symbol
 * @param {import('vscode-languageserver/node').Range} range
 * @returns {import('vscode-languageserver/node').CompletionItem}
 */
function computedItem(symbol, range) {
  return {
    label: symbol.name,
    kind: CompletionItemKind.Property,
    detail: symbol.value === undefined ? 'computed' : `computed: ${symbol.value}`,
    documentation: markdown('Computed value; re-evaluated when what it reads changes.'),
    sortText: `1${symbol.name}`,
    textEdit: { range, newText: symbol.name },
  };
}

/**
 * Actions insert a call: `reset()`.
 * @param {import('./symbols.js').ComponentSymbol} symbol
 * @param {import('vscode-languageserver/node').Range} range
 * @param {boolean} snippets
 * @returns {import('vscode-languageserver/node').CompletionItem}
 */
function actionItem(symbol, range, snippets) {
  return {
    label: `${symbol.name}()`,
    filterText: symbol.name,
    kind: CompletionItemKind.Function,
    detail: 'action',
    documentation: markdown(`Calls the action \`${symbol.name}\`.`),
    sortText: `1${symbol.name}`,
    textEdit: { range, newText: snippets ? `${symbol.name}($1)` : `${symbol.name}()` },
    insertTextFormat: snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
  };
}

/**
 * @param {import('./symbols.js').ComponentSymbol} symbol
 * @param {import('vscode-languageserver/node').Range} range
 * @returns {import('vscode-languageserver/node').CompletionItem}
 */
function resourceItem(symbol, range) {
  return {
    label: symbol.name,
    kind: CompletionItemKind.Variable,
    detail: 'resource',
    documentation: markdown('Async data; the resolved value once it arrives.'),
    sortText: `1${symbol.name}`,
    textEdit: { range, newText: symbol.name },
  };
}

/**
 * @param {string} name
 * @param {import('vscode-languageserver/node').Range} range
 * @returns {import('vscode-languageserver/node').CompletionItem}
 */
function helperItem(name, range) {
  return {
    label: name,
    kind: FUNCTION_HELPERS.has(name) ? CompletionItemKind.Function : CompletionItemKind.Property,
    detail: 'Avenx helper',
    sortText: `2${name}`,
    textEdit: { range, newText: name },
  };
}

/**
 * The first item of each label; symbols come before helpers.
 * @param {import('vscode-languageserver/node').CompletionItem[]} items
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
function dedupe(items) {
  const seen = new Set();
  return items.filter((item) => !seen.has(item.label) && seen.add(item.label));
}

/**
 * True when the text ends inside a string literal.
 * @param {string} text
 * @returns {boolean}
 */
function inString(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === '\\') {
        i++;
      } else if (char === quote) {
        quote = null;
      }
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char;
    }
  }
  return quote !== null;
}

/**
 * @param {string} value
 * @returns {import('vscode-languageserver/node').MarkupContent}
 */
const markdown = (value) => ({ kind: MarkupKind.Markdown, value });
