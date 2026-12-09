/**
 * Which symbol is at the cursor, and where one file uses and declares it.
 *
 * File-local symbols: state keys, computed values, actions, resources,
 * `data-ax-ref` names and `<@for>` variables. Cross-file ones: a style block
 * (declared in the companion stylesheet, used in the template), a
 * component (its file, and its tags in every template of the project) and
 * an `@def` design token (declared and used in any stylesheet of the project).
 *
 * Names resolve as in hover and completion: bare in expressions (a loop
 * variable shadows the component's names), after `state.` / `this.state.`
 * (state, computed), after `this.` (computed, actions, resources) and after
 * `$refs.` / `this.$refs.` (refs) also in action bodies. Bare names in action
 * bodies are JavaScript's.
 */
import { isComponentTag } from '../completion/components.js';
import { collectSymbols, forVariables } from '../completion/symbols.js';
import { declaredBlocks, styleBlockUses } from '../diagnostics/place.js';
import { ownerOf, styleBlockAt, wordAt } from '../hover/hover.js';
import { defAt, defOccurrences } from '../styles/defs.js';

/**
 * @typedef {'state' | 'computed' | 'action' | 'resource' | 'ref' | 'loop' | 'styleBlock' | 'component' | 'def'} SymbolKind
 */

/**
 * @typedef {object} NavSymbol
 * @property {SymbolKind} kind What declares it.
 * @property {string} name As written.
 * @property {number} start Of the name at the cursor.
 * @property {number} end Past it.
 * @property {import('../regions/model.js').Element} [loop] kind `loop`: the `<@for>` that binds it.
 */

/**
 * @typedef {object} Occurrence
 * @property {number} start Offset of the name.
 * @property {number} end Past the name.
 * @property {boolean} declaration Where the symbol is declared (`<state count>`, `<action name="x">`, …).
 */

/** The file-local kinds. */
export const LOCAL_KINDS = new Set(['state', 'computed', 'action', 'resource', 'ref', 'loop']);

/**
 * The symbol at `offset` of a component, page or companion stylesheet.
 * @param {import('../regions/model.js').RegionMap} map
 * @param {import('../documents/fileKind.js').FileKind} kind
 * @param {number} offset
 * @param {ReadonlyArray<string>} lifecycleHooks
 * @returns {NavSymbol | null}
 */
export function symbolAt(map, kind, offset, lifecycleHooks) {
  if (kind === 'componentCss' || kind === 'pageCss') {
    const def = defAt(map, offset);
    return def ? { kind: 'def', name: def.name, start: def.start, end: def.end } : stylesheetSymbolAt(map.text, offset);
  }
  if (kind !== 'component' && kind !== 'page') {
    return null;
  }
  const { text } = map;
  const hit = map.at(offset);

  const block = styleBlockAt(text, hit, offset);
  if (block) {
    return { kind: 'styleBlock', name: block.name, start: block.start, end: block.end };
  }

  const tag = wordAt(text, offset, /[\w@-]/);
  if (tag && isComponentTag(tag.word) && tagOpener(text, tag.start)) {
    return { kind: 'component', name: tag.word, start: tag.start, end: tag.end };
  }

  const declared = hit?.inOpenTag && hit.attribute ? declarationSymbolAt(map, hit, offset, lifecycleHooks) : null;
  if (declared) {
    return declared;
  }

  if (hit?.type === 'expression' || hit?.type === 'actionBody') {
    const word = wordAt(text, offset, /[\w$]/);
    if (!word || /^\d/.test(word.word)) {
      return null;
    }
    const owner = ownerOf(text.slice(hit.start, word.start));
    const resolved = resolveName(map, word.word, owner, hit.type, word.start, collectSymbols(map, lifecycleHooks));
    return resolved && { ...resolved, name: word.word, start: word.start, end: word.end };
  }
  return null;
}

/**
 * A block name where the stylesheet declares it (`title {` in `<@css>`).
 * @param {string} css
 * @param {number} offset
 * @returns {NavSymbol | null}
 */
function stylesheetSymbolAt(css, offset) {
  for (const [name, block] of declaredBlocks(css)) {
    if (block.start <= offset && offset <= block.start + name.length) {
      return { kind: 'styleBlock', name, start: block.start, end: block.start + name.length };
    }
  }
  return null;
}

/**
 * The name a declaration gives, with the cursor on it: a key of `<state>`,
 * the `name` of `<computed>` / `<action>` / `<resource>`, a `data-ax-ref`
 * value, the `item` of `<@for item="x">`.
 * @param {import('../regions/model.js').RegionMap} map
 * @param {import('../regions/model.js').RegionHit} hit
 * @param {number} offset
 * @param {ReadonlyArray<string>} lifecycleHooks
 * @returns {NavSymbol | null}
 */
function declarationSymbolAt(map, hit, offset, lifecycleHooks) {
  const { element, attribute } = hit;
  const onName = attribute.start <= offset && offset <= attribute.nameEnd;
  const value = valueRange(map.text, attribute);
  const onValue = value && value.start <= offset && offset <= value.end;
  const tagName = element.name.toLowerCase();

  if (element.declaration && tagName === 'state' && onName) {
    const declared = collectSymbols(map, lifecycleHooks).state.some((symbol) => symbol.name === attribute.name);
    return declared ? { kind: 'state', name: attribute.name, start: attribute.start, end: attribute.nameEnd } : null;
  }
  if (
    element.declaration &&
    attribute.name === 'name' &&
    onValue &&
    ['computed', 'action', 'resource'].includes(tagName)
  ) {
    const symbols = collectSymbols(map, lifecycleHooks);
    const list = { computed: symbols.computed, action: symbols.actions, resource: symbols.resources }[tagName];
    return list.some((symbol) => symbol.name === value.text) ? { kind: tagName, name: value.text, ...value } : null;
  }
  if (!element.declaration && attribute.name.toLowerCase() === 'data-ax-ref' && onValue) {
    return { kind: 'ref', name: value.text, start: value.start, end: value.end };
  }
  if (element.name === '@for' && attribute.name === 'item' && onValue) {
    return { kind: 'loop', name: value.text, start: value.start, end: value.end, loop: element };
  }
  return null;
}

/**
 * What a name in JavaScript resolves to.
 * @param {import('../regions/model.js').RegionMap} map
 * @param {string} name
 * @param {'state' | '$refs' | 'this' | null | undefined} owner See `ownerOf`.
 * @param {'expression' | 'actionBody'} regionType
 * @param {number} offset Where the name is.
 * @param {import('../completion/symbols.js').ComponentSymbols} symbols
 * @returns {{ kind: SymbolKind, loop?: import('../regions/model.js').Element } | null}
 */
export function resolveName(map, name, owner, regionType, offset, symbols) {
  const has = (list) => list.some((symbol) => symbol.name === name);
  if (owner === undefined || (owner === null && regionType === 'actionBody')) {
    return null;
  }
  if (owner === '$refs') {
    return has(symbols.refs) ? { kind: 'ref' } : null;
  }
  if (owner === null) {
    const loop = bindingLoop(map, name, offset);
    if (loop) {
      return { kind: 'loop', loop };
    }
  }
  if (owner !== 'this' && has(symbols.state)) return { kind: 'state' };
  if (has(symbols.computed)) return { kind: 'computed' };
  if (owner === 'state') return null;
  if (has(symbols.actions)) return { kind: 'action' };
  if (has(symbols.resources)) return { kind: 'resource' };
  return null;
}

/**
 * The innermost `<@for>` around `offset` that binds `name`.
 * @param {import('../regions/model.js').RegionMap} map
 * @param {string} name
 * @param {number} offset
 * @returns {import('../regions/model.js').Element | null}
 */
function bindingLoop(map, name, offset) {
  let found = null;
  for (const element of map.elements) {
    if (element.name !== '@for' || !(element.start < offset && offset < element.end)) {
      continue;
    }
    const header = map.text.slice(element.start, element.openEnd);
    if (![...forVariables(header, element), 'index'].includes(name)) {
      continue;
    }
    // In its own header a loop binds only the names before `in` / `of`:
    // `<@for item in item.children>` reads the outer `item`.
    if (offset < element.openEnd) {
      const binding = loopBinding(map.text, element, name);
      if (!binding || offset < binding.start || offset > binding.end) {
        continue;
      }
    }
    if (!found || element.start > found.start) {
      found = element;
    }
  }
  return found;
}

/**
 * Every place `map` uses or declares `symbol`, in source order.
 * @param {import('../regions/model.js').RegionMap} map A component, page or stylesheet.
 * @param {import('../documents/fileKind.js').FileKind} kind
 * @param {Pick<NavSymbol, 'kind' | 'name' | 'loop'>} symbol
 * @param {ReadonlyArray<string>} lifecycleHooks
 * @returns {Occurrence[]}
 */
export function occurrencesIn(map, kind, symbol, lifecycleHooks) {
  if (kind === 'componentCss' || kind === 'pageCss') {
    if (symbol.kind === 'def') {
      return defOccurrences(map, symbol.name);
    }
    const block = symbol.kind === 'styleBlock' ? declaredBlocks(map.text).get(symbol.name) : undefined;
    return block ? [{ start: block.start, end: block.start + symbol.name.length, declaration: true }] : [];
  }
  if (kind !== 'component' && kind !== 'page') {
    return [];
  }
  const inTemplate = (offset) => map.at(offset)?.type === 'template';
  let found;
  if (symbol.kind === 'styleBlock') {
    found = styleBlockUses(map.text, symbol.name)
      .filter(inTemplate)
      .map((start) => ({ start, end: start + symbol.name.length, declaration: false }));
  } else if (symbol.kind === 'component') {
    found = componentTagUses(map.text, symbol.name)
      .filter(inTemplate)
      .map((start) => ({ start, end: start + symbol.name.length, declaration: false }));
  } else {
    found = [...localDeclarations(map, symbol, lifecycleHooks), ...localUses(map, symbol, lifecycleHooks)];
  }
  return dedupe(found);
}

/**
 * @param {import('../regions/model.js').RegionMap} map
 * @param {Pick<NavSymbol, 'kind' | 'name' | 'loop'>} symbol
 * @param {ReadonlyArray<string>} lifecycleHooks
 * @returns {Occurrence[]}
 */
function localDeclarations(map, symbol, lifecycleHooks) {
  const { text } = map;
  const declared = (range) => (range ? [{ start: range.start, end: range.end, declaration: true }] : []);
  if (symbol.kind === 'state') {
    // Only the first <state> is read.
    const state = map.regions.find((region) => region.type === 'declaration' && region.kind === 'state');
    const attribute = state?.element?.attributes.find((candidate) => candidate.name === symbol.name);
    if (!attribute || !collectSymbols(map, lifecycleHooks).state.some((s) => s.name === symbol.name)) {
      return [];
    }
    return declared({ start: attribute.start, end: attribute.nameEnd });
  }
  if (symbol.kind === 'computed' || symbol.kind === 'action' || symbol.kind === 'resource') {
    return map.regions
      .filter((region) => region.type === 'declaration' && region.kind === symbol.kind)
      .map((region) => region.element?.attributes.find((attribute) => attribute.name === 'name'))
      .map((attribute) => attribute && valueRange(text, attribute))
      .filter((value) => value?.text === symbol.name)
      .flatMap(declared);
  }
  if (symbol.kind === 'ref') {
    return map.elements
      .map((element) => element.attributes.find((attribute) => attribute.name.toLowerCase() === 'data-ax-ref'))
      .map((attribute) => attribute && valueRange(text, attribute))
      .filter((value) => value?.text === symbol.name)
      .flatMap(declared);
  }
  if (symbol.kind === 'loop' && symbol.loop) {
    return declared(loopBinding(text, symbol.loop, symbol.name));
  }
  return [];
}

/**
 * Where a `<@for>` header binds `name`: the `item` value, or the name before
 * `in` / `of`. `index` is bound by the tag itself.
 * @param {string} text
 * @param {import('../regions/model.js').Element} loop
 * @param {string} name
 * @returns {{ start: number, end: number } | null}
 */
export function loopBinding(text, loop, name) {
  const item = loop.attributes.find((attribute) => attribute.name === 'item');
  const value = item && valueRange(text, item);
  if (value) {
    return value.text === name ? value : null;
  }
  const header = text.slice(loop.start, loop.openEnd);
  const keyword = /\s(?:in|of)\b/.exec(header.slice('<@for'.length));
  const bindings = header.slice(0, keyword ? '<@for'.length + keyword.index : header.length);
  const match = new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).exec(bindings);
  if (match && match.index >= '<@for'.length) {
    return { start: loop.start + match.index, end: loop.start + match.index + name.length };
  }
  return name === 'index' ? { start: loop.start + 1, end: loop.start + '<@for'.length } : null;
}

/**
 * The uses of a file-local symbol in the JavaScript of `map`.
 * @param {import('../regions/model.js').RegionMap} map
 * @param {Pick<NavSymbol, 'kind' | 'name' | 'loop'>} symbol
 * @param {ReadonlyArray<string>} lifecycleHooks
 * @returns {Occurrence[]}
 */
function localUses(map, symbol, lifecycleHooks) {
  const symbols = collectSymbols(map, lifecycleHooks);
  const uses = [];
  for (const region of map.regions) {
    for (const child of region.children) {
      if (child.type !== 'expression' && child.type !== 'actionBody') {
        continue;
      }
      for (const token of scanIdentifiers(map.text, child.start, child.end)) {
        if (token.name !== symbol.name) {
          continue;
        }
        const owner = ownerOf(map.text.slice(child.start, token.start));
        const resolved = resolveName(map, token.name, owner, child.type, token.start, symbols);
        if (resolved?.kind === symbol.kind && (symbol.kind !== 'loop' || resolved.loop === symbol.loop)) {
          uses.push({ start: token.start, end: token.end, declaration: false });
        }
      }
    }
  }
  return uses;
}

/**
 * Offsets of the name in each `<Name` and `</Name` of a component tag.
 * @param {string} text
 * @param {string} name
 * @returns {number[]}
 */
export function componentTagUses(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...text.matchAll(new RegExp(`<\\/?(${escaped})(?=[\\s/>])`, 'g'))].map(
    (match) => match.index + match[0].length - name.length,
  );
}

/**
 * The identifiers of a JavaScript snippet, outside strings and comments
 * (`${ }` of template literals included).
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @returns {Array<{ name: string, start: number, end: number }>}
 */
export function scanIdentifiers(text, from, to) {
  const found = [];
  const templates = []; // brace depth at each open `${`
  let depth = 0;
  let i = from;

  /**
   * Skips template literal text.
   * @param {number} j Where the text starts.
   * @returns {number} Where code resumes.
   */
  const templateText = (j) => {
    while (j < to) {
      if (text[j] === '\\') {
        j += 2;
      } else if (text[j] === '`') {
        return j + 1;
      } else if (text[j] === '$' && text[j + 1] === '{') {
        templates.push(depth);
        return j + 2;
      } else {
        j++;
      }
    }
    return to;
  };

  while (i < to) {
    const char = text[i];
    if (char === '`') {
      i = templateText(i + 1);
    } else if (char === '}' && templates.length && templates.at(-1) === depth) {
      templates.pop();
      i = templateText(i + 1);
    } else if (char === '"' || char === "'") {
      let j = i + 1;
      while (j < to && text[j] !== char && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      i = j + 1;
    } else if (char === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      i = end === -1 || end > to ? to : end;
    } else if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 || end > to ? to : end + 2;
    } else if (/[A-Za-z_$]/.test(char)) {
      let j = i + 1;
      while (j < to && /[\w$]/.test(text[j])) j++;
      found.push({ name: text.slice(i, j), start: i, end: j });
      i = j;
    } else if (/\d/.test(char)) {
      while (i < to && /[\w.$]/.test(text[i])) i++;
    } else {
      if (char === '{') depth++;
      else if (char === '}') depth--;
      i++;
    }
  }
  return found;
}

/**
 * The value of an attribute without surrounding blanks.
 * @param {string} text
 * @param {import('../regions/model.js').Attribute} attribute
 * @returns {{ text: string, start: number, end: number } | null}
 */
function valueRange(text, attribute) {
  if (attribute.valueStart === -1) {
    return null;
  }
  const raw = text.slice(attribute.valueStart, attribute.valueEnd);
  const start = attribute.valueStart + (raw.length - raw.trimStart().length);
  const value = raw.trim();
  return { text: value, start, end: start + value.length };
}

/**
 * @param {string} text
 * @param {number} start Of a tag name.
 * @returns {boolean} Whether `<` or `</` opens it.
 */
const tagOpener = (text, start) => text[start - 1] === '<' || text.slice(start - 2, start) === '</';

/**
 * @param {Occurrence[]} occurrences
 * @returns {Occurrence[]} Sorted, one per start.
 */
function dedupe(occurrences) {
  const byStart = new Map();
  for (const occurrence of occurrences) {
    if (!byStart.has(occurrence.start) || occurrence.declaration) {
      byStart.set(occurrence.start, occurrence);
    }
  }
  return [...byStart.values()].sort((a, b) => a.start - b.start);
}
