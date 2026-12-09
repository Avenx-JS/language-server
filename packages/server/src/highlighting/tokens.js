/**
 * Semantic tokens: what the TextMate grammar `source.avenx` cannot know,
 * because it takes the component's declarations to tell a state key from an
 * action or from an unknown name.
 *
 * Names resolve as everywhere else in the server (completion, hover,
 * navigation): an identifier that resolves to nothing gets no token.
 */
import { collectSymbols } from '../completion/symbols.js';
import { declaredBlocks, styleBlockUses } from '../diagnostics/place.js';
import { ownerOf } from '../hover/hover.js';
import { componentTagUses, loopBinding, resolveName, scanIdentifiers } from '../navigation/symbols.js';
import { declaredDefs, defUses, styleBodies } from '../styles/defs.js';

/**
 * The token types, in legend order. Each has a standard super type, so
 * themes without Avenx rules still color it (see the README for the legend).
 */
export const TOKEN_TYPES = [
  'stateKey',
  'computed',
  'action',
  'resource',
  'loopVariable',
  'component',
  'controlFlow',
  'styleBlock',
  'directive',
  // Standard: `@def` tokens of stylesheets, with `readonly`.
  'variable',
];

/** The token modifiers, in legend order. */
export const TOKEN_MODIFIERS = ['declaration', 'readonly', 'defaultLibrary'];

/** @type {import('vscode-languageserver/node').SemanticTokensLegend} */
export const LEGEND = { tokenTypes: TOKEN_TYPES, tokenModifiers: TOKEN_MODIFIERS };

/** Symbol kinds of the navigation model → token types. */
const SYMBOL_TYPES = {
  state: 'stateKey',
  computed: 'computed',
  action: 'action',
  resource: 'resource',
  loop: 'loopVariable',
};

/**
 * @typedef {object} Token
 * @property {number} start Offset.
 * @property {number} end Past it; on the same line.
 * @property {string} type One of {@link TOKEN_TYPES}.
 * @property {string[]} modifiers Of {@link TOKEN_MODIFIERS}.
 */

/**
 * The tokens of a component, page or stylesheet, sorted, without overlaps.
 * @param {import('../regions/model.js').RegionMap} map
 * @param {import('../documents/fileKind.js').FileKind} kind
 * @param {object} options
 * @param {ReadonlyArray<string>} options.lifecycleHooks
 * @param {ReadonlySet<string>} options.builtins Built-in component tags.
 * @param {ReadonlySet<string>} [options.defNames] The project's `@def` tokens; default: the stylesheet's own.
 * @returns {Token[]}
 */
export function computeTokens(map, kind, { lifecycleHooks, builtins, defNames }) {
  const tokens = [];
  const add = (start, end, type, ...modifiers) => {
    if (end > start) {
      tokens.push({ start, end, type, modifiers: modifiers.filter(Boolean) });
    }
  };
  const { text } = map;

  if (kind === 'componentCss' || kind === 'pageCss') {
    for (const [name, block] of declaredBlocks(text)) {
      add(block.start, block.start + name.length, 'styleBlock', 'declaration');
    }
    const declared = declaredDefs(text);
    const known = defNames ?? new Set(declared.map((def) => def.name));
    for (const def of declared) {
      add(def.start, def.end, 'variable', 'declaration', 'readonly');
    }
    for (const use of defUses(text, styleBodies(map))) {
      if (known.has(use.name)) {
        add(use.at, use.end, 'variable', 'readonly');
      }
    }
    return finish(tokens);
  }
  if (kind !== 'component' && kind !== 'page') {
    return [];
  }

  const symbols = collectSymbols(map, lifecycleHooks);
  const value = (attribute) => (attribute.valueStart === -1 ? null : trimmed(text, attribute));

  // Declarations.
  for (const region of map.regions) {
    const element = region.type === 'declaration' ? region.element : null;
    if (!element) {
      continue;
    }
    if (region.kind === 'state' && region === map.regions.find((r) => r.type === 'declaration' && r.kind === 'state')) {
      for (const attribute of element.attributes) {
        add(attribute.start, attribute.nameEnd, 'stateKey', 'declaration');
      }
    }
    const type = SYMBOL_TYPES[region.kind];
    const name = element.attributes.find((attribute) => attribute.name === 'name');
    const named = name && value(name);
    if (type && region.kind !== 'state' && named && !lifecycleHooks.includes(named.text)) {
      add(named.start, named.end, type, 'declaration', region.kind === 'computed' && 'readonly');
    }
  }

  // Names in expressions and action bodies.
  for (const region of map.regions) {
    for (const child of region.children) {
      if (child.type !== 'expression' && child.type !== 'actionBody') {
        continue;
      }
      for (const token of scanIdentifiers(text, child.start, child.end)) {
        if (child.kind === 'forHeader' && (token.name === 'in' || token.name === 'of')) {
          add(token.start, token.end, 'controlFlow');
          continue;
        }
        const owner = ownerOf(text.slice(child.start, token.start));
        const resolved = resolveName(map, token.name, owner, child.type, token.start, symbols);
        const type = resolved && SYMBOL_TYPES[resolved.kind];
        if (!type) {
          continue; // unknown, a ref, or JavaScript's own
        }
        const declaration =
          resolved.kind === 'loop' && loopBinding(text, resolved.loop, token.name)?.start === token.start;
        add(token.start, token.end, type, declaration && 'declaration', resolved.kind === 'computed' && 'readonly');
      }
    }
  }

  // Template: blocks, component tags, directives, style blocks.
  const inTemplate = (offset) => map.at(offset)?.type === 'template';
  for (const element of map.elements) {
    const nameStart = element.start + 1;
    if (element.directive) {
      const type = element.name === '@css' ? 'directive' : 'controlFlow';
      add(nameStart, nameStart + element.name.length, type);
      const close = closingTagName(text, element);
      if (close !== -1) {
        add(close, close + element.name.length, type);
      }
    }
    for (const attribute of element.attributes) {
      const lower = attribute.name.toLowerCase();
      if (lower === '@css' || lower.startsWith('data-ax-')) {
        add(attribute.start, attribute.nameEnd, 'directive');
      }
    }
  }
  const components = new Set(
    map.elements.filter((element) => !element.directive && /^[A-Z]/.test(element.name)).map((element) => element.name),
  );
  for (const name of components) {
    for (const start of componentTagUses(text, name).filter(inTemplate)) {
      add(start, start + name.length, 'component', builtins.has(name) && 'defaultLibrary');
    }
  }
  for (const name of new Set([...text.matchAll(/@css\s+([\w-]+)/g)].map((match) => match[1]))) {
    for (const start of styleBlockUses(text, name).filter(inTemplate)) {
      add(start, start + name.length, 'styleBlock');
    }
  }
  return finish(tokens);
}

/**
 * Encodes tokens for one document: relative lines and characters in the
 * document's position encoding.
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {Token[]} tokens
 * @param {import('vscode-languageserver/node').SemanticTokensBuilder} builder
 * @param {import('vscode-languageserver/node').Range} [range] Only tokens that overlap it.
 */
export function pushTokens(document, tokens, builder, range) {
  const first = range ? document.offsetAt(range.start) : 0;
  const last = range ? document.offsetAt(range.end) : Infinity;
  for (const token of tokens) {
    if (token.end <= first || token.start >= last) {
      continue;
    }
    const start = document.positionAt(token.start);
    const end = document.positionAt(token.end);
    if (end.line !== start.line) {
      continue; // tokens are single-line
    }
    const modifiers = token.modifiers.reduce((bits, modifier) => bits | (1 << TOKEN_MODIFIERS.indexOf(modifier)), 0);
    builder.push(
      start.line,
      start.character,
      end.character - start.character,
      TOKEN_TYPES.indexOf(token.type),
      modifiers,
    );
  }
}

/**
 * @param {Token[]} tokens
 * @returns {Token[]} Sorted by start; of overlapping tokens the first is kept.
 */
function finish(tokens) {
  tokens.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const token of tokens) {
    if (!kept.length || token.start >= kept.at(-1).end) {
      kept.push(token);
    }
  }
  return kept;
}

/**
 * Where the name of an element's closing tag (`</@if>`) starts, or -1.
 * @param {string} text
 * @param {import('../regions/model.js').Element} element
 * @returns {number}
 */
function closingTagName(text, element) {
  const close = `</${element.name}`;
  if (element.end <= element.openEnd) {
    return -1;
  }
  const at = text.lastIndexOf(close, element.end);
  return at >= element.openEnd ? at + 2 : -1;
}

/**
 * @param {string} text
 * @param {import('../regions/model.js').Attribute} attribute With a value.
 * @returns {{ text: string, start: number, end: number }}
 */
function trimmed(text, attribute) {
  const raw = text.slice(attribute.valueStart, attribute.valueEnd);
  const start = attribute.valueStart + (raw.length - raw.trimStart().length);
  return { text: raw.trim(), start, end: start + raw.trim().length };
}
