/**
 * The structure of an Avenx file, read from its regions: document symbols
 * (the outline), folding ranges and selection ranges.
 */
import { FoldingRangeKind, SymbolKind } from 'vscode-languageserver/node';
import { isComponentTag } from '../completion/components.js';
import { declaredBlocks } from '../diagnostics/place.js';

/** Template blocks that structure the template, shown in the outline. */
const OUTLINE_BLOCKS = new Set([
  '@if',
  '@elseif',
  '@elif',
  '@else',
  '@for',
  '@empty',
  '@defer',
  '@placeholder',
  '@loading',
  '@suspense',
  '@errorBoundary',
  '@deadlock',
  '@fallback',
  'slot',
]);

/** Blocks shown with their header: `@if user.admin`, `@for item in items`. */
const HEADER_BLOCKS = new Set(['@if', '@elseif', '@elif', '@for', '@defer', '@deadlock']);

/** Longest header shown in a symbol name. */
const HEADER_LENGTH = 40;

/** Arms that continue a block: `<@if>` … `<@else>`, `<@for>` … `<@empty>`. */
const ARMS = { '@if': new Set(['@elseif', '@elif', '@else']), '@for': new Set(['@empty']) };

/**
 * Where an element's own part ends: at its first arm for `<@if>` / `<@for>`
 * (the arms are its siblings in the outline and fold on their own), else at
 * its end.
 * @param {RegionMap} map
 * @param {Element} element
 * @returns {number}
 */
export function ownEnd(map, element) {
  const arms = ARMS[element.name];
  if (!arms) {
    return element.end;
  }
  for (const candidate of map.elements) {
    if (candidate.start <= element.openEnd || candidate.start >= element.end) {
      continue;
    }
    // Not an arm of a block nested inside this one.
    const nested = map.elements.some(
      (other) =>
        other !== element &&
        ARMS[other.name] &&
        other.start > element.start &&
        other.start < candidate.start &&
        candidate.start < other.end,
    );
    if (!nested && arms.has(candidate.name)) {
      return candidate.start;
    }
  }
  return element.end;
}

/**
 * @typedef {import('vscode-languageserver/node').DocumentSymbol} DocumentSymbol
 * @typedef {import('../regions/model.js').RegionMap} RegionMap
 * @typedef {import('../regions/model.js').Element} Element
 * @typedef {import('../documents/document.js').AvenxDocument} AvenxDocument
 */

/**
 * The outline of a component, page or stylesheet.
 * @param {AvenxDocument} document
 * @param {RegionMap} map
 * @param {ReadonlyArray<string>} lifecycleHooks
 * @returns {DocumentSymbol[]}
 */
export function documentSymbols(document, map, lifecycleHooks) {
  if (document.kind === 'componentCss' || document.kind === 'pageCss') {
    return stylesheetSymbols(document, map);
  }
  if (document.kind !== 'component' && document.kind !== 'page') {
    return [];
  }
  const symbol = (name, kind, start, end, selection, extra = {}) => ({
    name,
    kind,
    range: document.rangeAt(start, end),
    selectionRange: document.rangeAt(selection.start, selection.end),
    ...extra,
  });
  const value = (attribute) =>
    attribute.valueStart === -1 ? undefined : map.text.slice(attribute.valueStart, attribute.valueEnd);
  const tagName = (element) => ({ start: element.start + 1, end: element.start + 1 + element.name.length });
  const hooks = new Set(lifecycleHooks);

  const symbols = [];
  for (const region of map.regions) {
    const element = region.type === 'declaration' ? region.element : null;
    if (!element) {
      continue;
    }
    const name = element.attributes.find((attribute) => attribute.name === 'name');
    const named = name && value(name) ? value(name) : null;
    if (region.kind === 'state') {
      const children = element.attributes.map((attribute) =>
        symbol(
          attribute.name,
          SymbolKind.Field,
          attribute.start,
          attribute.end,
          {
            start: attribute.start,
            end: attribute.nameEnd,
          },
          value(attribute) === undefined ? {} : { detail: value(attribute) },
        ),
      );
      symbols.push(symbol('State', SymbolKind.Struct, region.start, region.end, tagName(element), { children }));
    } else if (region.kind === 'computed') {
      const expression = element.attributes.find((attribute) => attribute.name === 'value');
      symbols.push(
        symbol(named ?? '<computed>', SymbolKind.Property, region.start, region.end, tagName(element), {
          detail: expression && value(expression) !== undefined ? `computed: ${value(expression)}` : 'computed',
        }),
      );
    } else if (region.kind === 'action') {
      const lifecycle = named !== null && hooks.has(named);
      symbols.push(
        symbol(
          named ?? '<action>',
          lifecycle ? SymbolKind.Event : SymbolKind.Method,
          region.start,
          region.end,
          tagName(element),
          {
            detail: lifecycle ? 'lifecycle action' : 'action',
          },
        ),
      );
    } else if (region.kind === 'resource') {
      const poll = element.attributes.find((attribute) => /^:?pollInterval$/.test(attribute.name));
      symbols.push(
        symbol(named ?? '<resource>', SymbolKind.Variable, region.start, region.end, tagName(element), {
          detail: poll && value(poll) ? `resource, every ${value(poll)} ms` : 'resource',
        }),
      );
    } else if (region.kind === 'contract' || region.kind === '@contract') {
      const flags = element.attributes.map((attribute) => attribute.name).join(' ');
      symbols.push(
        symbol(
          'Contract',
          SymbolKind.Interface,
          region.start,
          region.end,
          tagName(element),
          flags ? { detail: flags } : {},
        ),
      );
    }
  }

  const template = templateSymbol(document, map, symbol, tagName);
  if (template) {
    symbols.push(template);
  }
  return symbols;
}

/**
 * The template: from its first to its last content, with the blocks and
 * component tags nested as they are written.
 * @param {AvenxDocument} document
 * @param {RegionMap} map
 * @param {Function} symbol Builds a DocumentSymbol.
 * @param {(element: Element) => { start: number, end: number }} tagName
 * @returns {DocumentSymbol | null}
 */
function templateSymbol(document, map, symbol, tagName) {
  let start = -1;
  let end = -1;
  for (const region of map.regions) {
    if (region.type !== 'template') {
      continue;
    }
    const text = map.text.slice(region.start, region.end);
    const first = text.search(/\S/);
    if (first === -1) {
      continue;
    }
    if (start === -1) {
      start = region.start + first;
    }
    end = region.start + text.trimEnd().length;
  }
  if (start === -1) {
    return null;
  }

  const shown = map.elements.filter(
    (element) => OUTLINE_BLOCKS.has(element.name) || (!element.directive && isComponentTag(element.name)),
  );
  const root = { children: [], end: Infinity };
  const open = [root];
  for (const element of shown) {
    while (open.length > 1 && open.at(-1).end <= element.start) {
      open.pop();
    }
    const end = trimmedEnd(map.text, element.start, ownEnd(map, element));
    const node = symbol(label(map.text, element), kindOf(element), element.start, end, tagName(element), {
      children: [],
    });
    open.at(-1).children.push(node);
    open.push({ children: node.children, end });
  }
  const prune = (node) => {
    if (node.children.length === 0) {
      delete node.children;
    } else {
      node.children.forEach(prune);
    }
    return node;
  };
  return symbol(
    'Template',
    SymbolKind.Module,
    start,
    end,
    { start, end: start },
    {
      children: root.children.map(prune),
    },
  );
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {number} `end` without the blanks before it.
 */
function trimmedEnd(text, start, end) {
  while (end > start && /\s/.test(text[end - 1])) end--;
  return end;
}

/**
 * @param {string} text
 * @param {Element} element
 * @returns {string} `<UserCard>`, `@if user.admin`, `@else`.
 */
function label(text, element) {
  if (!element.directive) {
    return `<${element.name}>`;
  }
  if (!HEADER_BLOCKS.has(element.name)) {
    return element.name;
  }
  const header = text
    .slice(element.start + 1 + element.name.length, element.openEnd - 1)
    .replace(/\/$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const short = header.length > HEADER_LENGTH ? `${header.slice(0, HEADER_LENGTH - 1)}…` : header;
  return short ? `${element.name} ${short}` : element.name;
}

/**
 * @param {Element} element
 * @returns {import('vscode-languageserver/node').SymbolKind}
 */
function kindOf(element) {
  if (!element.directive && element.name !== 'slot') {
    return SymbolKind.Class;
  }
  return element.name === '@for' ? SymbolKind.Array : SymbolKind.Namespace;
}

/**
 * One symbol per `<@css>` section with its blocks, and one per `<@global>`.
 * @param {AvenxDocument} document
 * @param {RegionMap} map
 * @returns {DocumentSymbol[]}
 */
function stylesheetSymbols(document, map) {
  const blocks = declaredBlocks(map.text);
  const symbols = [];
  for (const region of map.regions) {
    if (region.type !== 'cssBlock' && region.type !== 'globalBlock') {
      continue;
    }
    const tag = region.type === 'cssBlock' ? '@css' : '@global';
    const children = [];
    if (region.type === 'cssBlock') {
      for (const [name, block] of blocks) {
        if (region.start <= block.start && block.start < region.end) {
          children.push({
            name,
            kind: SymbolKind.Class,
            detail: 'style block',
            range: document.rangeAt(block.start, block.end),
            selectionRange: document.rangeAt(block.start, block.start + name.length),
          });
        }
      }
    }
    const nameStart = region.start + 1;
    symbols.push({
      name: `<${tag}>`,
      kind: SymbolKind.Namespace,
      detail: region.type === 'cssBlock' ? 'scoped' : 'global',
      range: document.rangeAt(region.start, region.end),
      selectionRange: document.rangeAt(nameStart, nameStart + tag.length),
      ...(children.length ? { children } : {}),
    });
  }
  return symbols;
}

/**
 * Flat symbols for clients without hierarchical outlines.
 * @param {string} uri
 * @param {DocumentSymbol[]} symbols
 * @param {string} [container]
 * @returns {import('vscode-languageserver/node').SymbolInformation[]}
 */
export function flattenSymbols(uri, symbols, container) {
  return symbols.flatMap((symbol) => [
    {
      name: symbol.name,
      kind: symbol.kind,
      location: { uri, range: symbol.range },
      ...(container ? { containerName: container } : {}),
    },
    ...flattenSymbols(uri, symbol.children ?? [], symbol.name),
  ]);
}

// ---------------------------------------------------------------------------
// Folding

/**
 * Folding ranges: declarations over several lines (action and resource bodies,
 * a multi-line `<state>`), template elements and blocks, comments, and the
 * sections and blocks of a stylesheet. The closing tag stays visible.
 * @param {AvenxDocument} document
 * @param {RegionMap} map
 * @returns {import('vscode-languageserver/node').FoldingRange[]}
 */
export function foldingRanges(document, map) {
  const ranges = [];
  const add = (start, end, kind) => {
    // An `<@else>` arm ends where `</@if>` starts: not on that line.
    end = trimmedEnd(map.text, start, end);
    const startLine = document.positionAt(start).line;
    const endLine = closingLine(document, map.text, end);
    if (endLine > startLine) {
      ranges.push({ startLine, endLine, ...(kind ? { kind } : {}) });
    }
  };

  if (document.kind === 'componentCss' || document.kind === 'pageCss') {
    for (const region of map.regions) {
      if (region.type === 'cssBlock' || region.type === 'globalBlock') {
        add(region.start, region.end);
      }
    }
    for (const block of declaredBlocks(map.text).values()) {
      add(block.start, block.end);
    }
  } else if (document.kind === 'component' || document.kind === 'page') {
    for (const region of map.regions) {
      if (region.type === 'declaration' && region.element) {
        add(region.start, region.end);
      }
    }
    for (const element of map.elements) {
      if (element.end > element.openEnd) {
        add(element.start, ownEnd(map, element));
      } else if (element.openEnd > element.start) {
        add(element.start, element.openEnd); // a long self-closing tag
      }
    }
    for (const region of map.regions) {
      if (region.type === 'template') {
        const text = map.text.slice(region.start, region.end);
        for (const comment of text.matchAll(/<!--[\s\S]*?-->/g)) {
          add(region.start + comment.index, region.start + comment.index + comment[0].length, FoldingRangeKind.Comment);
        }
      }
    }
  }
  const seen = new Set();
  return ranges
    .filter(
      (range) => !seen.has(`${range.startLine}:${range.endLine}`) && seen.add(`${range.startLine}:${range.endLine}`),
    )
    .sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
}

/**
 * The last line to fold for a construct ending at `end`: the line before its
 * closing tag when that tag starts a line, else the closing line itself.
 * @param {AvenxDocument} document
 * @param {string} text
 * @param {number} end Past the construct.
 * @returns {number}
 */
function closingLine(document, text, end) {
  const last = Math.max(0, end - 1);
  const line = document.positionAt(last).line;
  const lineStart = document.offsetAt({ line, character: 0 });
  // `</action>`, `/>`, `}` or `-->` alone on its line: keep it visible.
  const closer = /<\/[^>]*>\s*$|\/?>\s*$|}\s*$|-->\s*$/.exec(text.slice(lineStart, end));
  return closer && text.slice(lineStart, lineStart + closer.index).trim() === '' ? line - 1 : line;
}

// ---------------------------------------------------------------------------
// Selection ranges

/**
 * The ranges expand-selection steps through at `offset`, innermost first:
 * the word, the expression, the attribute, the open tag, each enclosing
 * element, the region, the document.
 * @param {AvenxDocument} document
 * @param {RegionMap} map
 * @param {number} offset
 * @returns {import('vscode-languageserver/node').SelectionRange}
 */
export function selectionRange(document, map, offset) {
  const text = map.text;
  const spans = [];
  let start = offset;
  while (start > 0 && /[\w$@-]/.test(text[start - 1])) start--;
  let end = offset;
  while (end < text.length && /[\w$@-]/.test(text[end])) end++;
  spans.push([start, end]);

  const hit = map.at(offset);
  if (hit.parent) {
    spans.push([hit.start, hit.end]);
  }
  if (hit.attribute) {
    spans.push([hit.attribute.start, hit.attribute.end]);
  }
  const containing = map.elements.filter(
    (element) => element.start <= offset && offset < Math.max(element.end, element.openEnd),
  );
  if (hit.element && !containing.includes(hit.element)) {
    containing.push(hit.element); // a declaration
  }
  containing.sort((a, b) => b.start - a.start || a.end - b.end);
  for (const element of containing) {
    if (offset < element.openEnd) {
      spans.push([element.start, element.openEnd]);
    }
    spans.push([element.start, Math.max(element.end, element.openEnd)]);
  }
  const top = hit.parent ?? hit.region;
  spans.push([top.start, top.end], [0, text.length]);

  // Each step must strictly contain the one before; drop the others.
  const accepted = [];
  for (const [from, to] of spans) {
    const previous = accepted.at(-1);
    if (!previous ? to >= from : from <= previous[0] && to >= previous[1] && to - from > previous[1] - previous[0]) {
      accepted.push([from, to]);
    }
  }
  let node;
  for (const [from, to] of accepted.reverse()) {
    node = node ? { range: document.rangeAt(from, to), parent: node } : { range: document.rangeAt(from, to) };
  }
  return node;
}
