import { CompletionItemKind, InsertTextFormat, MarkupKind } from 'vscode-languageserver/node';
import { componentTagItems, isComponentTag, propItems, styleBlockItems, styleBlockNameStart } from './components.js';
import { attributeNamePlace, completeActionBody, completeExpression, completeHtmlAttributes } from './expressions.js';
import { defCompletionItems } from '../styles/defs.js';

/** The declaration tags, in the order they are offered. */
export const DECLARATION_TAGS = ['state', 'computed', 'action', 'resource', 'contract'];

/**
 * Snippets per tag; the metadata has descriptions, not snippets. A tag
 * without one gets `<name>$0</name>`.
 *
 * `@elseif` / `@elif` / `@else` end at the next arm or `</@if>`, and `@empty`
 * at `</@for>`: they have no closing tag of their own.
 */
export const SNIPPETS = {
  state: '<state ${1:key}="${2:value}" />',
  computed: '<computed name="$1" value="$2" />',
  action: '<action name="$1">\n\t$0\n</action>',
  resource: '<resource name="$1">\n\t$0\n</resource>',
  contract: '<contract ${1:pure} />',
  '@if': '<@if ${1:condition}>\n\t$0\n</@if>',
  '@elseif': '<@elseif ${1:condition}>\n\t$0',
  '@elif': '<@elif ${1:condition}>\n\t$0',
  '@else': '<@else>\n\t$0',
  '@for': '<@for ${1:item} in ${2:items}>\n\t$0\n</@for>',
  '@empty': '<@empty>\n\t$0',
  '@defer': '<@defer when="${1:idle}">\n\t$0\n</@defer>',
  '@placeholder': '<@placeholder>\n\t$0\n</@placeholder>',
  '@loading': '<@loading>\n\t$0\n</@loading>',
  '@suspense': '<@suspense>\n\t$0\n\t<@fallback>\n\t\t$1\n\t</@fallback>\n</@suspense>',
  '@errorBoundary': '<@errorBoundary>\n\t$0\n\t<@fallback as="${1:error}">\n\t\t$2\n\t</@fallback>\n</@errorBoundary>',
  '@deadlock': '<@deadlock name="$1">\n\t$0\n\t<@fallback>\n\t\t$2\n\t</@fallback>\n</@deadlock>',
  '@fallback': '<@fallback>\n\t$0\n</@fallback>',
  '@css': '<@css ${1:block} />',
  slot: '<slot>$0</slot>',
};

/** Tags whose open tag gets its closing tag added when typing `>` (#10). */
export const AUTO_CLOSED_TAGS = new Set([
  'action',
  'resource',
  '@if',
  '@for',
  '@defer',
  '@placeholder',
  '@loading',
  '@suspense',
  '@errorBoundary',
  '@deadlock',
  '@fallback',
  'slot',
]);

/**
 * @typedef {object} CompletionContext
 * @property {import('../documents/document.js').AvenxDocument} document The component or page.
 * @property {number} offset The cursor.
 * @property {(offset: number) => import('../regions/model.js').RegionHit | null} regionAt What lies at an offset.
 * @property {ReadonlyArray<import('../regions/model.js').Region>} regions The document's top-level regions.
 * @property {import('../avenx/adapter.js').LanguageMetadata} metadata Tags, attributes, lifecycle actions.
 * @property {boolean} snippets Whether the client supports snippets.
 * @property {import('../regions/model.js').RegionMap} map The document's regions, for its symbols.
 * @property {import('./components.js').CrossFile} [crossFile] Child components, their props and the
 *   companion stylesheet's blocks; without it only the component's own names are offered.
 */

/** Section snippets of a `.component.css` / `.page.css`. */
export const STYLESHEET_SNIPPETS = {
  '@css': {
    snippet: '<@css>\n\t${1:block} {\n\t\t$0\n\t}\n</@css>',
    description:
      'Scoped style blocks. Each `name { … }` becomes a class the template applies with `@css name`; its rules stay inside the component.',
  },
  '@global': {
    snippet: '<@global>\n\t$0\n</@global>',
    description: 'Rules emitted as written, not scoped to the component; also where `@def` tokens are declared.',
  },
};

/**
 * The completions at the cursor of a component or page.
 * @param {CompletionContext} context
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
export function complete(context) {
  const hit = context.regionAt(context.offset);
  const blockStart = styleBlockNameStart(context.document.text, hit, context.offset);
  if (blockStart !== null) {
    const blocks = context.crossFile?.cssBlocks;
    return blocks ? styleBlockItems(blocks, context.document.rangeAt(blockStart, context.offset)) : [];
  }
  if (hit?.type === 'expression') {
    return completeExpression(context, hit);
  }
  if (hit?.type === 'actionBody') {
    return completeActionBody(context, hit);
  }
  if (hit?.inOpenTag && hit.element?.declaration) {
    return completeInDeclaration(context, hit);
  }
  if (hit?.inOpenTag && hit.element && !hit.element.directive && hit.type === 'template') {
    const attributes = completeHtmlAttributes(context, hit);
    const props = context.crossFile?.props;
    const place = props?.length && isComponentTag(hit.element.name) ? attributeNamePlace(context, hit) : null;
    if (!place) {
      return attributes;
    }
    const component = hit.element.name;
    return [
      ...propItems(props, { component, present: place.others, range: place.range, snippets: context.snippets }),
      ...attributes,
    ];
  }
  return completeTags(context);
}

/**
 * Tags: declarations at the top level, blocks in the template.
 * @param {CompletionContext} context
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
function completeTags(context) {
  const { document, offset, metadata } = context;
  const lineStart = document.offsetAt({ line: document.positionAt(offset).line, character: 0 });
  const before = document.text.slice(lineStart, offset);
  // After `<`, `<@`, `<ac`: replace from the `<`. Otherwise only at the start
  // of a line, so typing text in the template is not interrupted by tags.
  const typed = /<(@?[\w-]*)$/.exec(before) ?? /^\s*([\w-]*)$/.exec(before);
  if (!typed) {
    return [];
  }
  const start = offset - typed[0].length + (typed[0].startsWith('<') ? 0 : typed[0].length - typed[1].length);

  // Where the tag would go: what surrounds its start, not the tag being typed.
  const hit = context.regionAt(start);
  if (!hit || hit.type !== 'template' || hit.inOpenTag) {
    return [];
  }
  const container = hit.element && hit.element.openEnd <= start ? hit.element : null;

  const range = document.rangeAt(start, offset);
  const withBracket = typed[0].startsWith('<');
  const byName = new Map(metadata.tags.map((tag) => [tag.name, tag]));
  const items = [];

  if (!container) {
    const hasState = context.regions.some(
      (region) =>
        region.type === 'declaration' && region.kind === 'state' && !(region.start <= start && start < region.end),
    );
    for (const [index, name] of DECLARATION_TAGS.entries()) {
      if (name === 'state' && hasState) {
        continue; // only the first <state> is read
      }
      items.push(
        tagItem(name, byName.get(name), { range, withBracket, snippets: context.snippets, sort: `0${index}` }),
      );
    }
  }
  for (const [index, tag] of metadata.tags.entries()) {
    if (tag.name.startsWith('@') || tag.name === 'slot') {
      items.push(
        tagItem(tag.name, tag, {
          range,
          withBracket,
          snippets: context.snippets,
          sort: `1${String(index).padStart(2, '0')}`,
        }),
      );
    }
  }
  if (context.crossFile) {
    items.push(...componentTagItems(context.crossFile.components, { range, withBracket, snippets: context.snippets }));
  }
  return items;
}

/**
 * `<@css>` / `<@global>` sections in a `.component.css` / `.page.css`,
 * between sections; inside a section, the project's `@def` tokens after `@`.
 * @param {Pick<CompletionContext, 'document' | 'offset' | 'regionAt' | 'snippets'> & {
 *   defs?: Map<string, import('../styles/defs.js').LocatedDef[]>,
 *   root?: string | null,
 * }} context
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
export function completeStylesheet({ document, offset, regionAt, snippets, defs, root }) {
  const lineStart = document.offsetAt({ line: document.positionAt(offset).line, character: 0 });
  const before = document.text.slice(lineStart, offset);
  const hit = regionAt(offset);
  if (hit?.type === 'cssBlock' || hit?.type === 'globalBlock') {
    return defs ? completeDefs(document, offset, before, hit, defs, root) : [];
  }
  const typed = /<(@?[\w-]*)$/.exec(before) ?? /^\s*(@?[\w-]*)$/.exec(before);
  if (!typed) {
    return [];
  }
  const withBracket = typed[0].startsWith('<');
  const start = offset - typed[1].length - (withBracket ? 1 : 0);
  if (regionAt(start)?.type !== 'other') {
    return [];
  }
  const range = document.rangeAt(start, offset);
  return Object.entries(STYLESHEET_SNIPPETS).map(([name, { snippet, description }], index) => ({
    label: name,
    kind: CompletionItemKind.Snippet,
    detail: 'Avenx stylesheet section',
    documentation: markdown(description),
    filterText: withBracket ? `<${name}` : name,
    sortText: String(index),
    textEdit: { range, newText: snippets ? snippet : plain(snippet) },
    insertTextFormat: snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
  }));
}

/**
 * The tokens of the project, where `@name` is being typed in a section: not
 * right after `@def` (a new name is declared there), not inside a longer word.
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {number} offset
 * @param {string} before The line up to the cursor.
 * @param {import('../regions/model.js').RegionHit} hit
 * @param {Map<string, import('../styles/defs.js').LocatedDef[]>} defs
 * @param {string | null | undefined} root
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
function completeDefs(document, offset, before, hit, defs, root) {
  const typed = /(^|[^\w@-])@([\w-]*)$/.exec(before);
  const body = hit.region.body;
  const at = typed ? offset - typed[2].length - 1 : -1;
  if (!typed || !body || at < body.start || offset > body.end || /@def\s+[\w-]*$/.test(before)) {
    return [];
  }
  let end = offset;
  while (end < document.text.length && /[\w-]/.test(document.text[end])) end++;
  return defCompletionItems(defs, document.rangeAt(at, end), root, CompletionItemKind);
}

/**
 * Attribute names in a declaration's open tag, and values of `<action name>`
 * (lifecycle actions) and of attributes with a fixed set.
 * @param {CompletionContext} context
 * @param {import('../regions/model.js').RegionHit} hit
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
function completeInDeclaration(context, hit) {
  const { document, offset, metadata } = context;
  const element = hit.element;
  const tagName = element.name.toLowerCase();
  const tag = metadata.tags.find((candidate) => candidate.name === tagName);
  const attribute = hit.attribute;

  if (attribute && attribute.valueStart !== -1 && attribute.valueStart <= offset && offset <= attribute.valueEnd) {
    const range = document.rangeAt(attribute.valueStart, attribute.valueEnd);
    if (tagName === 'action' && attribute.name === 'name') {
      return metadata.lifecycleHooks.map((name) => ({
        label: name,
        kind: CompletionItemKind.Event,
        detail: 'Lifecycle action',
        textEdit: { range, newText: name },
      }));
    }
    const values = tag?.attributes.find((candidate) => candidate.name === attribute.name)?.values ?? [];
    return values.map((value) => ({
      label: value.name,
      kind: CompletionItemKind.EnumMember,
      ...(value.description ? { documentation: markdown(value.description) } : {}),
      textEdit: { range, newText: value.name },
    }));
  }
  if (attribute && attribute.valueStart !== -1) {
    return []; // past a value, inside the attribute
  }

  const typing = attribute && offset <= attribute.nameEnd ? attribute : null;
  const present = new Set(element.attributes.filter((a) => a !== typing).map((a) => a.name));
  const range = document.rangeAt(typing ? typing.start : offset, offset);
  return (tag?.attributes ?? [])
    .filter((candidate) => !present.has(candidate.name))
    .map((candidate) => {
      const bare = candidate.valueSet === 'v';
      return {
        label: candidate.name,
        kind: CompletionItemKind.Property,
        ...(candidate.description ? { documentation: markdown(candidate.description) } : {}),
        textEdit: {
          range,
          newText: bare ? candidate.name : context.snippets ? `${candidate.name}="$1"` : `${candidate.name}=""`,
        },
        insertTextFormat: !bare && context.snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
      };
    });
}

/**
 * @param {string} name
 * @param {import('../avenx/adapter.js').TagMetadata | undefined} tag
 * @param {{ range: import('vscode-languageserver/node').Range, withBracket: boolean, snippets: boolean, sort: string }} options
 * @returns {import('vscode-languageserver/node').CompletionItem}
 */
function tagItem(name, tag, { range, withBracket, snippets, sort }) {
  const snippet = SNIPPETS[name] ?? `<${name}>$0</${name}>`;
  return {
    label: name,
    kind: DECLARATION_TAGS.includes(name) ? CompletionItemKind.Keyword : CompletionItemKind.Snippet,
    detail: DECLARATION_TAGS.includes(name) ? 'Avenx declaration' : 'Avenx template block',
    ...(tag?.description ? { documentation: markdown(tag.description) } : {}),
    // Matched against what was typed, `<` included when there is one.
    filterText: withBracket ? `<${name}` : name,
    sortText: sort,
    textEdit: { range, newText: snippets ? snippet : plain(snippet) },
    insertTextFormat: snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
  };
}

/**
 * The snippet with its tab stops removed and placeholders kept as text.
 * @param {string} snippet
 * @returns {string}
 */
export function plain(snippet) {
  return snippet.replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\d+/g, '');
}

/**
 * @param {string} value
 * @returns {import('vscode-languageserver/node').MarkupContent}
 */
const markdown = (value) => ({ kind: MarkupKind.Markdown, value });

/**
 * The closing tag to add after `>` was typed at `offset - 1`, if it ends
 * the open tag of a block (or `<action>` / `<resource>`) that is not closed yet.
 * @param {string} text
 * @param {number} offset Right after the `>`.
 * @param {(offset: number) => import('../regions/model.js').RegionHit | null} regionAt
 * @returns {string | null} E.g. `</@if>`.
 */
export function closingTagFor(text, offset, regionAt) {
  if (text[offset - 1] !== '>') {
    return null;
  }
  const open = text.lastIndexOf('<', offset - 1);
  const tag = open === -1 ? '' : text.slice(open, offset);
  const match = /^<(@?[A-Za-z][\w-]*)/.exec(tag);
  if (!match || tag.endsWith('/>') || !AUTO_CLOSED_TAGS.has(match[1]) || !balanced(tag)) {
    return null;
  }
  const name = match[1];
  const hit = regionAt(open);
  const declaration = name === 'action' || name === 'resource';
  if (!hit || (declaration ? hit.type !== 'declaration' : hit.type !== 'template')) {
    return null;
  }
  // Only when the document has more open tags of this name than closing
  // ones: `<@if a> <@if b>| </@if>` needs one, `<@if a>| </@if>` does not.
  // Tag names are `@`, word characters and `-`: nothing to escape.
  let unclosed = 0;
  for (const found of text.matchAll(new RegExp(`<(/?)${name}(?=[\\s>/])[^>]*?(/?)>`, 'g'))) {
    if (found[1]) {
      unclosed--;
    } else if (!found[2]) {
      unclosed++;
    }
  }
  return unclosed > 0 ? `</${name}>` : null;
}

/**
 * True when brackets and quotes in an open tag are balanced, so its last `>`
 * ends the tag rather than a comparison: `<@if (count >` is not done yet.
 * @param {string} tag
 * @returns {boolean}
 */
function balanced(tag) {
  let depth = 0;
  let quote = null;
  for (const char of tag) {
    if (quote) {
      if (char === quote) {
        quote = null;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(' || char === '[' || char === '{') {
      depth++;
    } else if (char === ')' || char === ']' || char === '}') {
      depth--;
    }
  }
  return depth === 0 && quote === null;
}
