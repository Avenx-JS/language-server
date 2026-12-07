/**
 * The virtual JavaScript file of a component or page (#40, follow-up 2 of the
 * JavaScript spike #20, option A of docs/design/javascript-in-components.md).
 *
 * The TypeScript language service (#36) runs on this file to give action
 * bodies and template expressions completion, hover and signature help. The
 * file expresses avenx-core's scoping rules, not plain JavaScript's, and keeps
 * an {@link OffsetMap} back to the component. Everything the user wrote is
 * copied verbatim; everything else is frame code.
 *
 * For `<state count="0" />`, `<computed name="double" value="count * 2" />`,
 * `<action name="inc">count++;</action>` and `<p @click="inc()">{{ double }}</p>`:
 *
 * ```js
 * function __ax_each(list) { … }          // types what <@for> iterates
 * let count = 0;                          // value as the compiler reads it
 * const state = { count };
 * const props = ({});
 * const double = (count * 2
 * );
 * /** @typedef {{ … } & Record<string, any>} __ax_Component *\/
 * /** @this {__ax_Component} *\/
 * async function inc(event) {
 * count++;
 * }
 * /** @this {__ax_Component} *\/
 * function __ax_template_0() {
 * (async (event) => {
 * inc()
 * });
 * void ( double
 * );
 * }
 * ```
 *
 * - The component's `import` lines come first, verbatim, so bridges and
 *   modules resolve.
 * - Each state key is a `let` whose value is the one the compiler reads
 *   (`readStateValue`), so its type is inferred; `state` holds all of them, as
 *   `state.count` in an action body writes `count`.
 * - Each computed value is a `const` of its expression; each action and
 *   resource an `async function` with the body verbatim and `this` the
 *   component. Free names in bodies resolve to the declarations above.
 * - Template expressions sit in one wrapper function per template region:
 *   events as `(async (event) => { … })`, `<@for>` as a `for … of` over
 *   `__ax_each(list)` with the loop variables (and the implicit `index`)
 *   declared, so they get their types; every other expression as `void ( … );`.
 *
 * Frame names start with {@link FRAME_PREFIX}, so completion (#37) can drop
 * them. A name the component declares twice, or one that is not a usable
 * JavaScript identifier, is declared once / not at all; its expression or body
 * is still copied, under a frame name. Broken components still give a file:
 * what the region model could not read is simply not there.
 *
 * The file ends with `export {};`: it is a module even without `import`
 * lines, so the language service (#36) keeps each component's names to its
 * own file.
 */
import { CodeBuilder, readForHeader } from '../regions/virtual.js';
import { getRegions } from '../regions/model.js';
import { OffsetMap } from './mapping.js';

/** Prefix of every name the frame declares. */
export const FRAME_PREFIX = '__ax_';

/** Frame code in front of the component's declarations. */
const PRELUDE = `/**
 * What <@for> iterates: the items of an array, set or other iterable, the
 * entries of a map or object, 0 to n - 1 of a number.
 * @template T
 * @param {T} list
 * @returns {T extends number ? number[] : T extends Iterable<infer U> ? U[] : T extends object ? Array<[string, T[keyof T]]> : any[]}
 */
function ${FRAME_PREFIX}each(list) {
  return /** @type {any} */ ([]);
}
`;

/** Words that cannot name a `let`, `const` or function in strict code. */
const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends false finally for ' +
    'function if import in instanceof new null return super switch this throw true try typeof var void while with ' +
    'yield let static implements interface package private protected public await arguments eval undefined NaN Infinity'
  ).split(' '),
);

/**
 * @typedef {object} VirtualFileOptions
 * @property {((raw: string) => { value: unknown }) | null} [readStateValue] How the compiler coerces a
 *   `<state>` value (`MarkupParser#readStateValue`); without it every state key is `any`.
 */

/** A generated file: its text, the copied spans, and lookups through them. */
export class VirtualFile {
  /**
   * @param {string} text The generated JavaScript.
   * @param {import('./mapping.js').Mapping[]} mappings In generated order.
   * @param {string} source The component text.
   */
  constructor(text, mappings, source) {
    this.text = text;
    /** @type {ReadonlyArray<import('./mapping.js').Mapping>} */
    this.mappings = Object.freeze(mappings.map((mapping) => Object.freeze({ ...mapping })));
    this.offsets = new OffsetMap(this.mappings, source);
    Object.freeze(this);
  }

  /**
   * @param {number} sourceOffset
   * @returns {number | null} See {@link OffsetMap#toGenerated}.
   */
  toGenerated(sourceOffset) {
    return this.offsets.toGenerated(sourceOffset);
  }

  /**
   * @param {number} generatedOffset
   * @returns {number | null} See {@link OffsetMap#toSource}.
   */
  toSource(generatedOffset) {
    return this.offsets.toSource(generatedOffset);
  }
}

/**
 * Generates the virtual file of a component or page.
 * @param {import('../regions/model.js').RegionMap} map The component's regions.
 * @param {VirtualFileOptions} [options]
 * @returns {VirtualFile} Never throws, also for broken components.
 */
export function generateVirtualFile(map, { readStateValue = null } = {}) {
  const { text } = map;
  const out = new CodeBuilder(text);
  const declared = new Set();
  /**
   * @param {string} name
   * @returns {boolean} Whether `name` is declared now: the first time, and only if it can name a binding.
   */
  const declare = (name) => {
    if (!isDeclarable(name) || declared.has(name)) return false;
    declared.add(name);
    return true;
  };
  let frameNames = 0;
  const frameName = (what) => `${FRAME_PREFIX}${what}_${frameNames++}`;

  const declarations = map.regions.filter((region) => region.type === 'declaration');

  for (const region of declarations) {
    if (region.kind === 'import') {
      out.copy(region.start, region.end).append('\n');
    }
  }
  out.append(PRELUDE);

  // State: one `let` per key, then `state` over all of them.
  const stateKeys = [];
  for (const region of declarations) {
    if (region.kind !== 'state' || !region.element) continue;
    for (const attribute of region.element.attributes) {
      if (!declare(attribute.name)) continue;
      const raw = attribute.valueStart === -1 ? '' : text.slice(attribute.valueStart, attribute.valueEnd);
      out
        .append('let ')
        .copy(attribute.start, attribute.nameEnd)
        .append(` = ${stateLiteral(readStateValue, raw)};\n`);
      stateKeys.push(attribute.name);
    }
  }
  const hasState = declare('state');
  if (hasState) {
    out.append(`const state = { ${stateKeys.join(', ')} };\n`);
  }
  const hasProps = declare('props');
  if (hasProps) {
    out.append('const props = /** @type {Record<string, any>} */ ({});\n');
  }

  // Computed values; expressions of other declarations (a resource `handler`) wait for a wrapper.
  const computed = [];
  const loose = [];
  for (const region of declarations) {
    for (const child of region.children) {
      if (child.type !== 'expression') continue;
      const name = child.kind === 'computed' ? nameOf(text, child.element) : null;
      if (name && declare(name.text)) {
        out.append('const ').copy(name.start, name.end).append(' = (');
        expressionBody(out, text, child);
        out.append(');\n');
        computed.push(name.text);
      } else {
        loose.push(child);
      }
    }
  }

  // Actions and resources: names first, for the component type.
  const bodies = [];
  for (const region of declarations) {
    for (const child of region.children) {
      if (child.type !== 'actionBody') continue;
      const name = nameOf(text, child.element);
      const own = name && declare(name.text) ? name : null;
      bodies.push({ region: child, name: own, kind: child.kind === 'resource' ? 'resource' : 'action' });
    }
  }
  const members = [
    ...(hasState ? ['state: typeof state'] : []),
    ...(hasProps ? ['props: typeof props'] : []),
    ...computed.map((name) => `${name}: typeof ${name}`),
    ...bodies.filter((body) => body.name).map(({ name }) => `${name.text}: typeof ${name.text}`),
  ];
  out.append(`/** @typedef {{ ${members.join('; ')} } & Record<string, any>} ${FRAME_PREFIX}Component */\n`);

  for (const body of bodies) {
    out.append(`/** @this {${FRAME_PREFIX}Component} */\nasync function `);
    if (body.name) {
      out.copy(body.name.start, body.name.end);
    } else {
      out.append(frameName(body.kind));
    }
    out.append(body.kind === 'action' ? '(event) {\n' : '() {\n');
    out.copy(body.region.start, body.region.end).append('\n}\n');
  }

  if (loose.length > 0) {
    out.append(`/** @this {${FRAME_PREFIX}Component} */\nfunction ${frameName('declarations')}() {\n`);
    for (const child of loose) {
      expression(out, text, child);
    }
    out.append('}\n');
  }

  for (const region of map.regions) {
    if (region.type !== 'template' || region.children.length === 0) continue;
    out.append(`/** @this {${FRAME_PREFIX}Component} */\nfunction ${frameName('template')}() {\n`);
    template(out, text, region.children);
    out.append('}\n');
  }
  // A module, also without `import` lines: the names of one component must not
  // be globals that other components' files see in the same TypeScript program.
  out.append('export {};\n');

  return new VirtualFile(out.text, out.segments, text);
}

/**
 * The expressions of one template region, `<@for>` blocks nested.
 * @param {CodeBuilder} out
 * @param {string} text
 * @param {ReadonlyArray<import('../regions/model.js').Region>} children In text order.
 */
function template(out, text, children) {
  /** @type {number[]} Where each open loop's element ends. */
  const loops = [];
  for (const child of children) {
    while (loops.length > 0 && loops[loops.length - 1] <= child.start) {
      loops.pop();
      out.append('}\n');
    }
    if (child.kind === 'forHeader') {
      forLoop(out, text, child);
      loops.push(child.element?.end ?? text.length);
    } else {
      expression(out, text, child);
    }
  }
  out.append('}\n'.repeat(loops.length));
}

/**
 * Opens the block of a `<@for>`: `for (const item of __ax_each(list)) {`,
 * the second name of `(item, i)` and the implicit `index` declared inside,
 * then the `key` expression. Without a readable header, a plain block.
 * @param {CodeBuilder} out
 * @param {string} text
 * @param {import('../regions/model.js').Region} region
 */
function forLoop(out, text, region) {
  const loop = readForHeader(text, region.start, region.end);
  if (!loop) {
    out.append('{\n');
    return;
  }
  out.append('for (const ');
  const binding = loop.item && unwrap(text, loop.item);
  const item = binding && text.slice(binding.start, binding.end);
  let second = null;
  if (!item || item.trim() === '') {
    out.append(`${FRAME_PREFIX}item`);
  } else {
    // `(item, i) in items`: the second name is a counter, declared in the loop.
    const comma = /^\s*[[{]/.test(item) ? -1 : item.indexOf(',');
    if (comma === -1) {
      out.copy(binding.start, binding.end);
    } else {
      out.copy(binding.start, binding.start + comma);
      second = { start: binding.start + comma + 1, end: binding.end };
    }
  }
  out.append(` of ${FRAME_PREFIX}each(`).copy(loop.list.start, loop.list.end).append('\n)) {\n');
  if (second && text.slice(second.start, second.end).trim() !== '') {
    out.append('const ').copy(second.start, second.end).append(' = 0;\n');
  }
  if (!/\bindex\b/.test(item ?? '')) {
    out.append('const index = 0;\n');
  }
  if (loop.key) {
    out.append('void (').copy(loop.key.start, loop.key.end).append(blankTail(text, loop.key)).append(');\n');
  }
}

/**
 * A span without surrounding whitespace and one pair of wrapping parentheses
 * (`(item, i)` of `<@for (item, i) in items>`).
 * @param {string} text
 * @param {{ start: number, end: number }} span
 * @returns {{ start: number, end: number }}
 */
function unwrap(text, { start, end }) {
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  if (end - start >= 2 && text[start] === '(' && text[end - 1] === ')') {
    return { start: start + 1, end: end - 1 };
  }
  return { start, end };
}

/**
 * One template or declaration expression as a statement.
 * @param {CodeBuilder} out
 * @param {string} text
 * @param {import('../regions/model.js').Region} region
 */
function expression(out, text, region) {
  if (region.kind === 'event') {
    // An event handler is a statement list (`busy = true; save()`).
    out.append('(async (event) => {\n').copy(region.start, region.end).append('\n});\n');
    return;
  }
  out.append('void (');
  expressionBody(out, text, region);
  out.append(');\n');
}

/**
 * Copies an expression, followed by a line break (so a trailing `//` comment
 * does not swallow the frame) or, when it is blank, by `undefined`.
 * @param {CodeBuilder} out
 * @param {string} text
 * @param {{ start: number, end: number }} span
 */
function expressionBody(out, text, span) {
  out.copy(span.start, span.end).append(blankTail(text, span));
}

/**
 * @param {string} text
 * @param {{ start: number, end: number }} span
 * @returns {string} What makes the copied span a complete expression.
 */
function blankTail(text, span) {
  return text.slice(span.start, span.end).trim() === '' ? 'undefined\n' : '\n';
}

/**
 * The `name` attribute value of a declaration, with its offsets.
 * @param {string} text
 * @param {import('../regions/model.js').Element | null | undefined} element
 * @returns {{ text: string, start: number, end: number } | null} Null without one.
 */
function nameOf(text, element) {
  const attribute = element?.attributes.find((a) => a.name === 'name' && a.valueStart !== -1);
  if (!attribute) return null;
  return {
    text: text.slice(attribute.valueStart, attribute.valueEnd),
    start: attribute.valueStart,
    end: attribute.valueEnd,
  };
}

/**
 * @param {string} name
 * @returns {boolean} Whether `name` can be declared with `let` / `const` / `function` in strict code.
 */
function isDeclarable(name) {
  return (
    typeof name === 'string' && /^[A-Za-z_$][\w$]*$/.test(name) && !RESERVED.has(name) && !name.startsWith(FRAME_PREFIX)
  );
}

/**
 * The initial value of a state key as JavaScript source.
 * @param {VirtualFileOptions['readStateValue']} readStateValue
 * @param {string} raw The attribute value as written.
 * @returns {string}
 */
function stateLiteral(readStateValue, raw) {
  if (typeof readStateValue !== 'function') {
    return '/** @type {any} */ (undefined)';
  }
  try {
    const { value } = readStateValue(raw) ?? {};
    return literal(value);
  } catch {
    return '/** @type {any} */ (undefined)';
  }
}

/**
 * A value as JavaScript source. An empty array or object is typed loosely
 * (`any[]`, `Record<string, any>`): it is an initial value the component
 * fills later, not a promise to stay empty, and TypeScript would otherwise
 * type it `never[]` / `{}` and report every element or key added later.
 * @param {unknown} value
 * @returns {string}
 */
function literal(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? '/** @type {any[]} */ ([])' : `[${value.map(literal).join(', ')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    return entries.length === 0
      ? '/** @type {Record<string, any>} */ ({})'
      : `{ ${entries.map(([key, item]) => `${JSON.stringify(key)}: ${literal(item)}`).join(', ')} }`;
  }
  const json = JSON.stringify(value);
  return json === undefined ? 'undefined' : json;
}

/** @type {WeakMap<object, { parser: object | null, file: VirtualFile }>} */
const cache = new WeakMap();

/**
 * The virtual file of a document snapshot, cached like its regions: an
 * `AvenxDocument` is one version of one URI, so a new version (didChange)
 * gets a new file. Nothing else invalidates it; the file depends on the
 * component's own text only.
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {import('../avenx/adapter.js').MarkupParser | null} parser
 * @returns {VirtualFile}
 */
export function getVirtualFile(document, parser) {
  const cached = cache.get(document);
  if (cached && cached.parser === parser) {
    return cached.file;
  }
  const file = generateVirtualFile(getRegions(document, parser), { readStateValue: parser?.readStateValue ?? null });
  cache.set(document, { parser, file });
  return file;
}
