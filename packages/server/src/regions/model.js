/**
 * The region model: which language each part of an Avenx file is written in.
 *
 * A component or page mixes Avenx declarations, JavaScript action bodies, HTML
 * markup and JavaScript expressions; a component stylesheet holds `<@css>` and
 * `<@global>` blocks. Every feature first asks where the cursor is, so the
 * split is computed once per document version and cached.
 *
 * Shape: the top-level regions tile the text without gaps (`declaration`,
 * `template`, `cssBlock`, `globalBlock`, `other`). JavaScript regions inside
 * them (`actionBody`, `expression`) are their `children`.
 *
 * Nothing here is a second parser. Markup is read with avenx-core's lexer
 * (`tokenizeMarkup`) and declarations with the compiler's declaration scanner
 * (`scanTags`), both handed in as a {@link MarkupParser} by the adapter. Which
 * attribute values are expressions follows avenx-core's `outline()` (avenx-js
 * main). `maskDeclarations` and `extractTemplateLocations` are not used: the
 * first is regex based and leaves an unclosed `<action>` unmasked, the second
 * reports neither event handlers nor where an expression ends.
 *
 * Tolerance: avenx-core reads an unterminated construct to the end of the file.
 * Here it ends at the next line that starts with a tag ({@link findRecoveryPoint})
 * and reading resumes there, so the rest of the file still has its regions.
 * Such regions carry `unterminated: true`.
 *
 * All offsets are UTF-16 offsets into the document text; `[start, end)` is
 * half-open.
 * @typedef {import('../avenx/adapter.js').MarkupParser} MarkupParser
 */

import { createVirtualDocument } from './virtual.js';

/**
 * @typedef {'declaration' | 'actionBody' | 'template' | 'expression' | 'cssBlock' | 'globalBlock' | 'other'} RegionType
 */

/**
 * @typedef {object} Attribute
 * @property {string} name As written.
 * @property {number} start Offset of the first name character.
 * @property {number} end Past the closing quote.
 * @property {number} nameEnd Past the name.
 * @property {number} valueStart First value character, or -1 without a value.
 * @property {number} valueEnd Past the last value character, or -1 without a value.
 */

/**
 * An element, component, `<@…>` block or declaration tag.
 * @typedef {object} Element
 * @property {string} name As written.
 * @property {number} start Offset of the `<`.
 * @property {number} openEnd Past the open tag's `>`.
 * @property {number} end Past the close tag; `openEnd` for void, self-closing and unterminated tags.
 * @property {boolean} directive `<@…>`.
 * @property {boolean} declaration `<state>`, `<action>`, …
 * @property {boolean} unterminated The open tag has no `>` of its own.
 * @property {ReadonlyArray<Attribute>} attributes In source order.
 */

/**
 * @typedef {object} Region
 * @property {RegionType} type What the region is.
 * @property {'avenx' | 'html' | 'javascript' | 'css' | 'plaintext'} language The language it is written in.
 * @property {number} start First offset.
 * @property {number} end Past the last offset.
 * @property {string} [kind] What the region holds. declaration: the lower-case tag
 *   name or `import`; actionBody: `action` / `resource`; expression: `interpolation`,
 *   `rawInterpolation`, `percentInterpolation`, `event`, `binding`, `directive`,
 *   `deferTrigger`, `dynamicAttributeName`, `dynamicAttributeValue`, `blockHeader`,
 *   `forHeader`, `computed`, `handler`.
 * @property {Element | null} [element] The tag the region belongs to.
 * @property {Attribute | null} [attribute] The attribute an expression is the value of.
 * @property {{ start: number, end: number }} [body] cssBlock / globalBlock: the CSS between the tags.
 * @property {boolean} [unterminated] Read from broken input.
 * @property {ReadonlyArray<Region>} children Nested JavaScript regions.
 */

/**
 * What lies at an offset.
 * @typedef {object} RegionHit
 * @property {RegionType} type Of the innermost region.
 * @property {string | undefined} kind Of the innermost region.
 * @property {number} start Of the innermost region.
 * @property {number} end Of the innermost region.
 * @property {Region} region The innermost region.
 * @property {Region | null} parent The top-level region around a nested one.
 * @property {Element | null} element The tag the offset is in or belongs to.
 * @property {Attribute | null} attribute The attribute the offset is in.
 * @property {boolean} inOpenTag Inside the open tag of `element`, between `<` and `>`.
 */

const HEADER_BLOCKS = new Set(['@if', '@elseif', '@elif', '@for']);
const IF_ARMS = new Set(['@elseif', '@elif', '@else']);
const NON_EXPRESSION_DIRECTIVES = new Set(['data-ax-ref', 'data-ax-validate']);
const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

/** The import pattern of avenx-core's `maskDeclarations` (atlas/source.js). */
const IMPORT_LINE = /^[ \t]*import\s+(?:[\s\w$,{}*]*?\s+from\s+)?['"][^'"]*['"];?[ \t]*$/gm;

/** Style block tags, as avenx-core's `outline()` reads them (`</ @css>` included). */
const STYLE_OPEN = /<@(css|global)\b[^>]*>/gi;

const LANGUAGES = {
  declaration: 'avenx',
  actionBody: 'javascript',
  template: 'html',
  expression: 'javascript',
  cssBlock: 'css',
  globalBlock: 'css',
  other: 'plaintext',
};

/**
 * Where reading resumes after an unterminated construct: the first `<` that
 * starts a tag (`<x`, `</`, `<@`, `<!`) as the first non-blank of a line after
 * `from`, before `to`.
 * @param {string} text
 * @param {number} from
 * @param {number} [to]
 * @returns {number} The offset of that `<`, or -1.
 */
export function findRecoveryPoint(text, from, to = text.length) {
  let newline = text.indexOf('\n', from);
  while (newline !== -1 && newline < to) {
    let i = newline + 1;
    while (i < to && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r')) i++;
    if (i < to && text[i] === '<' && /[A-Za-z@/!]/.test(text[i + 1] ?? '')) {
      return i;
    }
    newline = text.indexOf('\n', i);
  }
  return -1;
}

/**
 * Splits a document into regions.
 * @param {string} text
 * @param {import('../documents/fileKind.js').FileKind} kind
 * @param {MarkupParser | null} parser Null when no avenx-core parser is available:
 *   a component is then one `other` region.
 * @returns {RegionMap}
 */
export function computeRegions(text, kind, parser) {
  if ((kind === 'component' || kind === 'page') && parser) {
    const { regions, elements } = readComponent(text, parser);
    return new RegionMap(text, regions, elements);
  }
  if (kind === 'componentCss' || kind === 'pageCss') {
    return new RegionMap(text, readStylesheet(text), []);
  }
  return new RegionMap(text, [region('other', 0, text.length)], []);
}

/**
 * The regions of a document version, cached per snapshot.
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {MarkupParser | null} parser
 * @returns {RegionMap}
 */
export function getRegions(document, parser) {
  const cached = cache.get(document);
  if (cached && cached.parser === parser) {
    return cached.map;
  }
  const map = computeRegions(document.text, document.kind, parser);
  cache.set(document, { parser, map });
  return map;
}

/**
 * What lies at `offset` in `document`, with the LSP range of that region.
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {number} offset
 * @param {MarkupParser | null} parser
 * @returns {RegionHit & { range: import('vscode-languageserver/node').Range }}
 */
export function getRegionAt(document, offset, parser) {
  const hit = getRegions(document, parser).at(offset);
  return { ...hit, range: document.rangeAt(hit.start, hit.end) };
}

/**
 * The body of one `<action>` / `<resource>` element.
 * @typedef {object} ActionBody
 * @property {Element} element The declaration tag.
 * @property {'action' | 'resource'} kind Lower-case tag name.
 * @property {string | null} name Its `name` attribute (`:name` for a resource), null without one.
 * @property {number} bodyStart Offset past the open tag's `>`.
 * @property {number} bodyEnd Offset of the close tag's `<`.
 * @property {string} text The body as written, `text.slice(bodyStart, bodyEnd)`.
 */

/**
 * The bodies of the `<action>` and `<resource>` elements of a component or
 * page, in text order. A body without its close tag is left out: where it
 * ends is a guess, and the missing tag is reported already.
 * @param {RegionMap} map
 * @returns {ActionBody[]}
 */
export function actionBodies(map) {
  const bodies = [];
  for (const region of map.all()) {
    if (region.type !== 'actionBody' || region.unterminated || !region.element) {
      continue;
    }
    const kind = region.kind === 'resource' ? 'resource' : 'action';
    const names = kind === 'resource' ? ['name', ':name'] : ['name'];
    const attribute = region.element.attributes.find((a) => names.includes(a.name) && a.valueStart !== -1);
    bodies.push({
      element: region.element,
      kind,
      name: attribute ? map.text.slice(attribute.valueStart, attribute.valueEnd) : null,
      bodyStart: region.start,
      bodyEnd: region.end,
      text: map.text.slice(region.start, region.end),
    });
  }
  return bodies;
}

/** @type {WeakMap<object, { parser: MarkupParser | null, map: RegionMap }>} */
const cache = new WeakMap();

/** The regions of one text. Immutable. */
export class RegionMap {
  /**
   * @param {string} text
   * @param {Region[]} regions Top-level regions tiling `text`, at least one.
   * @param {Element[]} elements Template elements, by start.
   */
  constructor(text, regions, elements) {
    this.text = text;
    /** @type {ReadonlyArray<Region>} */
    this.regions = Object.freeze(regions.map(freezeRegion));
    /** @type {ReadonlyArray<Element>} */
    this.elements = Object.freeze(elements.map(freezeElement));
    this._virtual = new WeakMap();
    Object.freeze(this);
  }

  /**
   * Every region, top-level ones followed by their children, in text order.
   * @returns {Region[]}
   */
  all() {
    return this.regions.flatMap((r) => [r, ...r.children]);
  }

  /**
   * What lies at an offset. Out-of-range offsets are clamped. A nested region
   * includes its end, so the cursor right after `count` in `{{ count}}` is in
   * the expression.
   * @param {number} offset
   * @returns {RegionHit}
   */
  at(offset) {
    const o = Math.max(0, Math.min(Math.trunc(offset) || 0, this.text.length));
    const top = this.regions[lastStartingAtOrBefore(this.regions, o)];
    const child = top.children.find((c) => c.start <= o && o <= c.end);
    if (child) {
      const attribute = child.attribute ?? null;
      return hit(child, top, child.element ?? null, attribute, Boolean(attribute));
    }
    let element = top.element ?? null;
    if (top.type === 'template') {
      element = null;
      for (const candidate of this.elements) {
        if (candidate.start >= o) break;
        if (o < candidate.end) element = candidate;
      }
    }
    const inOpenTag = Boolean(element) && element.start < o && o < element.openEnd;
    const attribute = inOpenTag ? (element.attributes.find((a) => a.start <= o && o <= a.end) ?? null) : null;
    return hit(top, null, element, attribute, inOpenTag);
  }

  /**
   * The JavaScript text of an `actionBody` or `expression` region, with an
   * offset mapping back to this text. Cached per region.
   * @param {Region} region A region of this map.
   * @returns {import('./virtual.js').VirtualDocument | null} Null for other regions.
   */
  virtualDocument(region) {
    if (!this._virtual.has(region)) {
      this._virtual.set(region, createVirtualDocument(this.text, region));
    }
    return this._virtual.get(region);
  }
}

/**
 * @param {Region} region
 * @param {Region | null} parent
 * @param {Element | null} element
 * @param {Attribute | null} attribute
 * @param {boolean} inOpenTag
 * @returns {RegionHit}
 */
function hit(region, parent, element, attribute, inOpenTag) {
  return {
    type: region.type,
    kind: region.kind,
    start: region.start,
    end: region.end,
    region,
    parent,
    element,
    attribute,
    inOpenTag,
  };
}

/**
 * @param {ReadonlyArray<{ start: number }>} list Sorted by start, starting at 0.
 * @param {number} offset
 * @returns {number} Index of the last entry starting at or before `offset`.
 */
function lastStartingAtOrBefore(list, offset) {
  let low = 0;
  let high = list.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (list[mid].start <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * @param {RegionType} type
 * @param {number} start
 * @param {number} end
 * @param {Partial<Region>} [fields]
 * @returns {Region}
 */
function region(type, start, end, fields = {}) {
  return { type, language: LANGUAGES[type], start, end, ...fields, children: fields.children ?? [] };
}

/**
 * @param {Region} r
 * @returns {Region}
 */
function freezeRegion(r) {
  r.children = Object.freeze(r.children.map(freezeRegion));
  return Object.freeze(r);
}

/**
 * @param {Element} e
 * @returns {Element}
 */
function freezeElement(e) {
  if (!Object.isFrozen(e)) {
    e.attributes = Object.freeze(e.attributes.map((a) => Object.freeze(a)));
    Object.freeze(e);
  }
  return e;
}

// ---------------------------------------------------------------------------
// Components and pages

/**
 * @param {string} text
 * @param {MarkupParser} parser
 * @returns {{ regions: Region[], elements: Element[] }}
 */
function readComponent(text, parser) {
  /** @type {Region[]} */
  const declarations = [];
  /** @type {Region[]} */
  const expressions = [];
  /** @type {Element[]} */
  const elements = [];
  /** @type {Element[]} */
  const stack = [];
  const top = () => stack[stack.length - 1];

  let pos = 0;
  scan: while (pos < text.length) {
    // The lexer reads declaration bodies as markup, so after each declaration
    // or recovery the rest is lexed again from where reading resumes.
    for (const raw of parser.tokenizeMarkup(text.slice(pos))) {
      const token = shift(raw, pos);

      if (token.type === 'interpolation') {
        expressions.push(interpolation(text, token.start, token.end, true, top() ?? null, null));
        continue;
      }

      if (token.type === 'text') {
        if (stack.length === 0) {
          declarations.push(...imports(text, token.start, token.end));
        }
        if (!RAW_TEXT_ELEMENTS.has(top()?.name.toLowerCase())) {
          expressions.push(...unterminatedInterpolations(text, token.start, token.end, top() ?? null));
        }
        continue;
      }

      if (token.type === 'comment') {
        const resume = token.unterminated ? findRecoveryPoint(text, token.start + 4) : -1;
        if (resume !== -1) {
          pos = resume;
          continue scan;
        }
        continue;
      }

      const lower = token.name.toLowerCase();

      if (token.type === 'close') {
        // A close tag runs to the next `>`, which may be another tag's.
        const resume = findRecoveryPoint(text, token.start + 2, token.end);
        closeElement(stack, lower, token.start, resume === -1 ? token.end : resume);
        if (resume !== -1) {
          pos = resume;
          continue scan;
        }
        continue;
      }

      if (parser.declarationTags.has(lower)) {
        const declaration = readDeclaration(text, token, lower, parser);
        declarations.push(declaration);
        pos = declaration.end;
        continue scan;
      }

      // An open tag that swallowed the start of a following tag line lost its
      // `>` (or a closing quote); it ends where that line starts.
      const cut = findRecoveryPoint(text, token.start + 1, token.end);
      const element = templateElement(token, cut);
      elements.push(element);
      expressions.push(...tagExpressions(text, token, lower, element, parser));

      if (IF_ARMS.has(lower) && IF_ARMS.has(top()?.name.toLowerCase())) {
        stack.pop().end = token.start;
      }
      const isVoid = !token.directive && parser.voidTags.has(lower);
      if (!element.unterminated && !token.selfClosing && !isVoid) {
        stack.push(element);
      }
      if (cut !== -1) {
        pos = cut;
        continue scan;
      }
    }
    break;
  }
  for (const open of stack) {
    open.end = text.length;
  }

  return { regions: tile(text, declarations, expressions), elements };
}

/**
 * Shifts a token read from `text.slice(by)` to offsets into `text`.
 * @param {object} token
 * @param {number} by
 * @returns {object}
 */
function shift(token, by) {
  if (by === 0) return token;
  const moved = { ...token, start: token.start + by, end: token.end + by };
  if (token.nameEnd !== undefined) moved.nameEnd = token.nameEnd + by;
  if (token.attrEnd !== undefined) moved.attrEnd = token.attrEnd + by;
  if (token.attrs) {
    moved.attrs = token.attrs.map((a) => ({
      ...a,
      start: a.start + by,
      end: a.end + by,
      nameEnd: a.nameEnd + by,
      valueStart: a.valueStart === -1 ? -1 : a.valueStart + by,
      valueEnd: a.valueEnd === -1 ? -1 : a.valueEnd + by,
    }));
  }
  return moved;
}

/**
 * Closes the innermost open element named `lower`, and every element opened
 * inside it. A close tag without a matching open tag is ignored.
 * @param {Element[]} stack
 * @param {string} lower
 * @param {number} closeStart
 * @param {number} closeEnd
 */
function closeElement(stack, lower, closeStart, closeEnd) {
  // `</@if>` closes the whole chain, its `<@elseif>` / `<@else>` arms included.
  if (lower === '@if' && IF_ARMS.has(stack[stack.length - 1]?.name.toLowerCase())) {
    stack.pop().end = closeStart;
  }
  const match = stack.findLastIndex((e) => e.name.toLowerCase() === lower);
  if (match === -1) return;
  while (stack.length - 1 > match) stack.pop().end = closeStart;
  stack.pop().end = closeEnd;
}

/**
 * @param {object} token A lexer `open` token.
 * @param {number} cut Where the tag is cut off, or -1.
 * @returns {Element}
 */
function templateElement(token, cut) {
  const end = cut === -1 ? token.end : cut;
  const attributes = [];
  for (const a of token.attrs ?? []) {
    if (a.start >= end) continue;
    const valueStart = a.valueStart !== -1 && a.valueStart <= end ? a.valueStart : -1;
    attributes.push({
      name: a.name,
      start: a.start,
      end: Math.min(a.end, end),
      nameEnd: Math.min(a.nameEnd, end),
      valueStart,
      valueEnd: valueStart === -1 ? -1 : Math.min(a.valueEnd, end),
    });
  }
  return {
    name: token.name,
    start: token.start,
    openEnd: end,
    end,
    directive: Boolean(token.directive),
    declaration: false,
    unterminated: cut !== -1 || Boolean(token.unterminated),
    attributes,
  };
}

/**
 * The expressions in an open tag: a block header, or attribute values.
 * @param {string} text
 * @param {object} token
 * @param {string} lower
 * @param {Element} element
 * @param {MarkupParser} parser
 * @returns {Region[]}
 */
function tagExpressions(text, token, lower, element, parser) {
  const out = [];
  if (HEADER_BLOCKS.has(lower)) {
    const end = element.unterminated ? element.openEnd : token.attrEnd;
    out.push(
      expression(
        lower === '@for' ? 'forHeader' : 'blockHeader',
        token.nameEnd,
        end,
        element,
        null,
        element.unterminated,
      ),
    );
    return out;
  }
  for (const attribute of element.attributes) {
    const unterminated = element.unterminated && attribute.end === element.openEnd;
    if (attribute.valueStart === -1) {
      // `<div {{ attrs }}>`: an interpolation where an attribute would be.
      const end = parser.interpolationEnd(text, attribute.start);
      if (end === attribute.end) out.push(interpolation(text, attribute.start, end, true, element, attribute));
      continue;
    }
    const value = text.slice(attribute.valueStart, attribute.valueEnd);
    if (attribute.name.startsWith(':[') && attribute.name.endsWith(']')) {
      out.push(expression('dynamicAttributeName', attribute.start + 2, attribute.nameEnd - 1, element, attribute));
      out.push(
        expression('dynamicAttributeValue', attribute.valueStart, attribute.valueEnd, element, attribute, unterminated),
      );
      continue;
    }
    const kind = attributeExpressionKind(token.name, attribute.name);
    if (kind && !value.includes('{{')) {
      out.push(expression(kind, attribute.valueStart, attribute.valueEnd, element, attribute, unterminated));
      continue;
    }
    out.push(...interpolationsIn(text, attribute, element, parser));
  }
  return out;
}

/**
 * The expression kind of a template attribute value, or null when it is not an
 * expression. Mirrors `attributeExpressionKind` of avenx-core's `outline()`.
 * @param {string} tagName
 * @param {string} name
 * @returns {string | null}
 */
export function attributeExpressionKind(tagName, name) {
  const lower = name.toLowerCase();
  if (lower === '@css') return null;
  if (name.startsWith('@')) return 'event';
  if (tagName.toLowerCase() === '@defer' && (lower === 'when' || lower === ':when')) return 'deferTrigger';
  if (name.startsWith(':') || lower.startsWith('data-props-')) return 'binding';
  if (lower.startsWith('data-ax-') && !NON_EXPRESSION_DIRECTIVES.has(lower)) return 'directive';
  return null;
}

/**
 * `{{ }}` expressions inside an attribute value, an unclosed one included.
 * @param {string} text
 * @param {Attribute} attribute
 * @param {Element} element
 * @param {MarkupParser} parser
 * @returns {Region[]}
 */
function interpolationsIn(text, attribute, element, parser) {
  const out = [];
  for (let i = attribute.valueStart; i < attribute.valueEnd; i++) {
    if (!isOpener(text, i)) continue;
    const end = parser.interpolationEnd(text, i);
    if (end !== -1 && end <= attribute.valueEnd) {
      out.push(interpolation(text, i, end, true, element, attribute));
      i = end - 1;
    } else {
      out.push(interpolation(text, i, attribute.valueEnd, false, element, attribute));
      break;
    }
  }
  return out;
}

/**
 * Openers the lexer left as text have no terminator. Each becomes an
 * unterminated expression up to the next opener or the end of the text run.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {Element | null} element
 * @returns {Region[]}
 */
function unterminatedInterpolations(text, start, end, element) {
  const out = [];
  let i = start;
  while (i < end) {
    if (!isOpener(text, i)) {
      i++;
      continue;
    }
    let next = i + 2;
    while (next < end && !isOpener(text, next)) next++;
    out.push(interpolation(text, i, next, false, element, null));
    i = next;
  }
  return out;
}

/**
 * @param {string} text
 * @param {number} i
 * @returns {boolean} Whether `{{` or `{%` starts at `i`.
 */
function isOpener(text, i) {
  return text[i] === '{' && (text[i + 1] === '{' || text[i + 1] === '%');
}

/**
 * An interpolation region (`{{ }}`, `{{{ }}}`, `{% %}`, `{%% %%}`, …). Its
 * range is the text between the delimiters.
 * @param {string} text
 * @param {number} start Offset of the first `{`.
 * @param {number} end Past the closing delimiter, or where an unterminated one stops.
 * @param {boolean} terminated
 * @param {Element | null} element
 * @param {Attribute | null} attribute
 * @returns {Region}
 */
function interpolation(text, start, end, terminated, element, attribute) {
  let open = 2;
  let kind = 'interpolation';
  if (text[start + 1] === '%') {
    kind = 'percentInterpolation';
    while (text[start + open] === '%') open++;
  } else if (text[start + 2] === '{') {
    kind = 'rawInterpolation';
    open = 3;
  }
  const innerStart = Math.min(start + open, end);
  const innerEnd = terminated ? end - open : end;
  return region('expression', innerStart, Math.max(innerStart, innerEnd), {
    kind,
    element,
    attribute,
    ...(terminated ? {} : { unterminated: true }),
  });
}

/**
 * @param {string} kind
 * @param {number} start
 * @param {number} end
 * @param {Element} element
 * @param {Attribute | null} attribute
 * @param {boolean} [unterminated]
 * @returns {Region}
 */
function expression(kind, start, end, element, attribute, unterminated = false) {
  return region('expression', start, Math.max(start, end), {
    kind,
    element,
    attribute,
    ...(unterminated ? { unterminated } : {}),
  });
}

/**
 * Import lines in a text run outside any element, as `maskDeclarations` finds them.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {Region[]}
 */
function imports(text, start, end) {
  const out = [];
  const slice = text.slice(start, end);
  IMPORT_LINE.lastIndex = 0;
  for (const match of slice.matchAll(IMPORT_LINE)) {
    const at = start + match.index;
    const lineStart = at === 0 || text[at - 1] === '\n' || text[at - 1] === '\r';
    if (lineStart && match[0].length > 0) {
      out.push(region('declaration', at, at + match[0].length, { kind: 'import', element: null }));
    }
  }
  return out;
}

/**
 * Reads one declaration tag with the compiler's declaration scanner.
 * @param {string} text
 * @param {object} token The lexer's `open` token for it.
 * @param {string} lower
 * @param {MarkupParser} parser
 * @returns {Region}
 */
function readDeclaration(text, token, lower, parser) {
  const start = token.start;
  const [tag] = parser.scanTags(text.slice(start), new Set([lower]));
  const scanned = tag && tag.start === 0 ? tag : null;
  const swallowed = scanned ? findRecoveryPoint(text, start + 1, start + scanned.openEnd) : -1;

  let openEnd;
  let end;
  let attributes;
  let openTagCut = false; // the open tag has no `>` of its own
  let bodyUnclosed = false; // `<action>` without `</action>`
  let body = null;

  if (scanned && swallowed === -1) {
    openEnd = start + scanned.openEnd;
    end = start + scanned.end;
    attributes = declarationAttributes(text, scanned.attrOffsets, scanned.valueless, start);
    if (scanned.body !== null) {
      body = { start: start + scanned.bodyStart, end: start + scanned.bodyStart + scanned.body.length };
    } else if (scanned.unterminated) {
      // The body ends where the next tag line starts.
      const resume = findRecoveryPoint(text, openEnd);
      end = resume === -1 ? text.length : resume;
      body = { start: openEnd, end };
      bodyUnclosed = true;
    }
  } else {
    // The tag ends where the next tag line starts.
    const resume = swallowed !== -1 ? swallowed : findRecoveryPoint(text, start + 1);
    openEnd = end = resume === -1 ? text.length : resume;
    const read = parser.parseAttributeRegion(text, token.nameEnd, openEnd);
    attributes = declarationAttributes(text, read.offsets, read.valueless, 0);
    openTagCut = true;
  }

  /** @type {Element} */
  const element = {
    name: token.name,
    start,
    openEnd,
    end,
    directive: lower.startsWith('@'),
    declaration: true,
    unterminated: openTagCut,
    attributes,
  };

  const children = [];
  if (body && (lower === 'action' || lower === 'resource')) {
    children.push(
      region('actionBody', body.start, body.end, {
        kind: lower,
        element,
        ...(bodyUnclosed ? { unterminated: true } : {}),
      }),
    );
  }
  for (const attribute of attributes) {
    if (attribute.valueStart === -1) continue;
    const kind =
      lower === 'computed' && attribute.name === 'value'
        ? 'computed'
        : lower === 'resource' && (attribute.name === 'handler' || attribute.name === ':handler')
          ? 'handler'
          : null;
    if (kind) {
      const cut = openTagCut && attribute.end === openEnd;
      children.push(expression(kind, attribute.valueStart, attribute.valueEnd, element, attribute, cut));
    }
  }
  children.sort((a, b) => a.start - b.start);
  const unterminated = openTagCut || bodyUnclosed;

  return region('declaration', start, end, {
    kind: lower,
    element,
    ...(unterminated ? { unterminated } : {}),
    children,
  });
}

/**
 * Attributes from the declaration scanner's offsets.
 * @param {string} text
 * @param {Record<string, { start: number, end: number, valueStart: number }>} offsets
 * @param {Set<string>} valueless
 * @param {number} by Added to every offset.
 * @returns {Attribute[]}
 */
function declarationAttributes(text, offsets, valueless, by) {
  return Object.entries(offsets)
    .map(([name, o]) => {
      const start = o.start + by;
      const end = o.end + by;
      if (valueless.has(name)) {
        return { name, start, end, nameEnd: start + name.length, valueStart: -1, valueEnd: -1 };
      }
      const valueStart = o.valueStart + by;
      const quote = text[valueStart - 1];
      const quoted = (quote === '"' || quote === "'") && end - 1 >= valueStart && text[end - 1] === quote;
      return { name, start, end, nameEnd: start + name.length, valueStart, valueEnd: quoted ? end - 1 : end };
    })
    .sort((a, b) => a.start - b.start);
}

/**
 * Fills the gaps between declarations with template regions and hands each
 * expression to the region it lies in.
 * @param {string} text
 * @param {Region[]} declarations In text order, not overlapping.
 * @param {Region[]} expressions
 * @returns {Region[]}
 */
function tile(text, declarations, expressions) {
  const regions = [];
  let cursor = 0;
  for (const declaration of declarations) {
    if (declaration.start > cursor) regions.push(region('template', cursor, declaration.start));
    regions.push(declaration);
    cursor = declaration.end;
  }
  if (cursor < text.length || regions.length === 0) {
    regions.push(region('template', cursor, text.length));
  }
  expressions.sort((a, b) => a.start - b.start);
  for (const e of expressions) {
    const owner = regions[lastStartingAtOrBefore(regions, e.start)];
    // An unclosed `{{` runs to the end of its text run, which may hold an import line.
    e.end = Math.min(e.end, owner.end);
    owner.children.push(e);
  }
  return regions;
}

// ---------------------------------------------------------------------------
// Stylesheets

/**
 * `<@css>` and `<@global>` blocks of a `.component.css` / `.page.css` file.
 * An unclosed block ends where the next block opens.
 * @param {string} text
 * @returns {Region[]}
 */
function readStylesheet(text) {
  const blocks = [];
  const opener = new RegExp(STYLE_OPEN.source, 'gi');
  let match;
  while ((match = opener.exec(text)) !== null) {
    const name = match[1].toLowerCase();
    const bodyStart = match.index + match[0].length;
    const nextOpen = text.slice(bodyStart).search(STYLE_OPEN);
    const close = new RegExp(`<\\/\\s?@${name}\\s*>`, 'i').exec(text.slice(bodyStart));
    const closed = close && (nextOpen === -1 || close.index < nextOpen);
    const bodyEnd = closed ? bodyStart + close.index : nextOpen === -1 ? text.length : bodyStart + nextOpen;
    const end = closed ? bodyEnd + close[0].length : bodyEnd;
    blocks.push(
      region(name === 'css' ? 'cssBlock' : 'globalBlock', match.index, end, {
        kind: name,
        body: { start: bodyStart, end: bodyEnd },
        ...(closed ? {} : { unterminated: true }),
      }),
    );
    opener.lastIndex = end;
  }

  const regions = [];
  let cursor = 0;
  for (const block of blocks) {
    if (block.start > cursor) regions.push(region('other', cursor, block.start));
    regions.push(block);
    cursor = block.end;
  }
  if (cursor < text.length || regions.length === 0) {
    regions.push(region('other', cursor, text.length));
  }
  return regions;
}
