/**
 * What hovering shows, as Markdown:
 * - declaration tags, blocks, events and directives: their description and documentation page;
 * - names in expressions (and after `state.` / `this.` / `$refs.` in actions): what declares them,
 *   a state key with its type and initial value (`count: number = 0`) and its JSDoc;
 * - a child component tag: its file, state and props;
 * - the block name of `@css name`: that block's rules from the companion stylesheet;
 * - an `@def` token in a stylesheet (`@primary`): its value, a swatch for a color, and the
 *   stylesheets that declare it;
 * - a diagnostic code (`AVX_W29`, in comments too) and the diagnostics at the cursor: the
 *   `avenx explain` entry of their code;
 * - an imported bridge (`session`), its members (`session.signedIn`) and other imports, also
 *   in `*.app.js`, bridges and guards.
 */
import { basename, relative, sep } from 'node:path';
import { companionCssPath, isComponentTag, propsReadBy } from '../completion/components.js';
import { EXTRA_ATTRIBUTES } from '../completion/expressions.js';
import { collectSymbols, loopVariablesAt } from '../completion/symbols.js';
import { declaredBlocks } from '../diagnostics/place.js';
import { uriToPath } from '../project/paths.js';
import { computeRegions } from '../regions/model.js';
import { defAt, defHover } from '../styles/defs.js';

/** Lines of an action or resource body shown. */
const BODY_LINES = 6;

/**
 * @typedef {object} HoverContext
 * @property {import('../documents/document.js').AvenxDocument} document Any Avenx file.
 * @property {number} offset The hovered character.
 * @property {import('../regions/model.js').RegionMap} map The document's regions.
 * @property {import('../avenx/adapter.js').MarkupParser | null} parser For child components and state values.
 * @property {import('../avenx/adapter.js').LanguageMetadata} metadata Descriptions and documentation pages.
 * @property {string | null} root The project root, for the paths shown.
 * @property {() => Promise<ReadonlyArray<import('../completion/components.js').ComponentTag>>} components
 *   Child components of the project and the built-ins.
 * @property {(path: string) => Promise<string | null>} readText Open text, else the file on disk.
 * @property {(code: string) => Promise<import('../avenx/adapter.js').CatalogueEntry | null>} explain
 *   The `avenx explain` entry of a code.
 * @property {ReadonlyArray<import('vscode-languageserver/node').Diagnostic>} diagnostics The document's current ones.
 * @property {() => Promise<import('../navigation/modules.js').ResolvedImport | null>} [resolveImport]
 *   The import-related name at the cursor and the module it leads to.
 * @property {() => Promise<import('../styles/defs.js').DefTable>} [defs] The `@def` tokens the document sees.
 */

/**
 * @typedef {object} HoverResult
 * @property {string} markdown The hover text.
 * @property {number} start Offset of the hovered name.
 * @property {number} end Past it.
 */

/**
 * @param {HoverContext} context
 * @returns {Promise<HoverResult | null>}
 */
export async function computeHover(context) {
  const main = await hoverAt(context);
  const atCursor = diagnosticsAt(context);
  const shown = new Set(main?.codes ?? []);
  const explanations = [];
  for (const code of new Set(atCursor.map((diagnostic) => diagnostic.code))) {
    const entry = typeof code === 'string' && !shown.has(code) ? await context.explain(code) : null;
    if (entry) {
      shown.add(entry.code);
      explanations.push(explanation(entry));
    }
  }
  if (!main && explanations.length === 0) {
    return null;
  }
  const range = main ?? {
    start: context.document.offsetAt(atCursor[0].range.start),
    end: context.document.offsetAt(atCursor[0].range.end),
  };
  return {
    markdown: [main?.markdown, ...explanations].filter(Boolean).join('\n\n---\n\n'),
    start: range.start,
    end: range.end,
  };
}

/**
 * @param {HoverContext} context
 * @returns {Promise<(HoverResult & { codes?: string[] }) | null>}
 */
async function hoverAt(context) {
  const { document, offset, map } = context;
  const text = document.text;

  const code = wordAt(text, offset, /[\w]/);
  if (code && /^AVX_[A-Z]\d+$/i.test(code.word)) {
    const entry = await context.explain(code.word);
    return entry ? { markdown: explanation(entry), start: code.start, end: code.end, codes: [entry.code] } : null;
  }
  if ((document.kind === 'componentCss' || document.kind === 'pageCss') && context.defs) {
    const def = defAt(map, offset);
    return def ? withRange(defHover(def.name, (await context.defs()).defs.get(def.name), context.root), def) : null;
  }
  if (document.kind !== 'component' && document.kind !== 'page') {
    // JavaScript modules: their import statements.
    return ['app', 'bridge', 'guard'].includes(document.kind) ? importHover(context) : null;
  }
  const hit = map.at(offset);
  if (hit?.type === 'declaration' && hit.kind === 'import') {
    return importHover(context);
  }

  const block = styleBlockAt(text, hit, offset);
  if (block) {
    return withRange(await styleBlockHover(context, block.name), block);
  }

  const tag = wordAt(text, offset, /[\w@-]/);
  if (tag && (text[tag.start - 1] === '<' || text.slice(tag.start - 2, tag.start) === '</')) {
    return withRange(await tagHover(context, tag.word), tag);
  }

  if (hit?.inOpenTag && hit.attribute && hit.attribute.start <= offset && offset < hit.attribute.nameEnd) {
    const { attribute, element } = hit;
    return withRange(attributeHover(context, element, attribute), {
      start: attribute.start,
      end: attribute.nameEnd,
    });
  }

  if (hit?.type === 'expression' || hit?.type === 'actionBody') {
    const name = wordAt(text, offset, /[\w$]/);
    if (!name || /^\d/.test(name.word)) {
      return null;
    }
    const owner = ownerOf(text.slice(hit.start, name.start));
    // A member of something else, or a bare name in an action (JavaScript's):
    // only an imported module (a bridge) may explain it.
    const symbol =
      owner === undefined || (owner === null && hit.type === 'actionBody')
        ? null
        : symbolHover(context, name.word, owner);
    return symbol ? withRange(symbol, name) : importHover(context);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Imports and bridges

/**
 * An import at the cursor: a bridge (`(bridge) session` with its members), a
 * bridge member (`(bridge state) session.signedIn: boolean = false`), another
 * module (`(import) Counter` and its file).
 * @param {HoverContext} context
 * @returns {Promise<HoverResult | null>}
 */
async function importHover(context) {
  const resolved = await context.resolveImport?.();
  if (!resolved?.path) {
    return null;
  }
  const { reference, path, bridge, member } = resolved;
  const file = `\`${displayPath(path, context.root)}\``;
  const local = reference.binding?.local;
  let markdown;
  if (reference.member) {
    markdown = member ? bridgeMemberHover(local, member, file) : null;
  } else if (bridge) {
    markdown = bridgeHover(local ?? bridge.name, bridge, file);
  } else {
    markdown = local ? sections(fence('ts', `(import) ${local}`), `From ${file}.`) : file;
  }
  return withRange(markdown, reference);
}

/**
 * @param {string} local The name the component imports it under.
 * @param {{ members: import('../navigation/modules.js').BridgeMemberInfo[] }} bridge
 * @param {string} file
 * @returns {string}
 */
function bridgeHover(local, bridge, file) {
  const names = (kind, suffix = '') =>
    bridge.members.filter((member) => member.kind === kind).map((member) => `\`${member.name}${suffix}\``);
  const groups = [
    ['State', names('state')],
    ['Getters', names('getter')],
    ['Actions', names('action', '()')],
  ]
    .filter(([, list]) => list.length)
    .map(([label, list]) => `**${label}:** ${list.join(', ')}`);
  return sections(fence('ts', `(bridge) ${local}`), `Shared state from ${file}.`, groups.join('  \n'));
}

/**
 * @param {string} local
 * @param {import('../navigation/modules.js').BridgeMemberInfo} member
 * @param {string} file
 * @returns {string}
 */
function bridgeMemberHover(local, member, file) {
  const name = `${local}.${member.name}`;
  let signature;
  if (member.kind === 'state') {
    const type = member.jsdoc?.type ?? literalType(member.value);
    signature = `(bridge state) ${name}${type ? `: ${type}` : ''}${member.value ? ` = ${member.value}` : ''}`;
  } else if (member.kind === 'getter') {
    signature = `(bridge getter) ${name}`;
  } else if (member.kind === 'action') {
    signature = `(bridge action) ${name}(${member.params ?? ''})`;
  } else {
    signature = `(bridge) ${name}`;
  }
  return sections(fence('ts', signature), member.jsdoc?.description, `Declared in ${file}.`);
}

/**
 * The type of a JavaScript literal as written in a bridge's `state`; null for
 * anything that is not a literal (`new Map()`, a call).
 * @param {string | null} value
 * @returns {string | null}
 */
export function literalType(value) {
  if (!value) return null;
  if (/^(['"`])[\s\S]*\1$/.test(value)) return 'string';
  if (value === 'true' || value === 'false') return 'boolean';
  if (value === 'null') return 'null';
  if (/^-?\.?\d/.test(value) && !Number.isNaN(Number(value.replace(/_/g, '')))) return 'number';
  if (value.startsWith('[') || value.startsWith('{')) {
    try {
      return typeOf(JSON.parse(value));
    } catch {
      return value.startsWith('[') ? 'unknown[]' : 'object';
    }
  }
  return null;
}

/**
 * @param {string | null} markdown
 * @param {{ start: number, end: number }} range
 * @returns {HoverResult | null}
 */
const withRange = (markdown, { start, end }) => (markdown ? { markdown, start, end } : null);

// ---------------------------------------------------------------------------
// Tags and attributes

/**
 * @param {HoverContext} context
 * @param {string} name As written after `<` or `</`.
 * @returns {Promise<string | null>}
 */
async function tagHover(context, name) {
  if (isComponentTag(name)) {
    return componentHover(context, name);
  }
  const lookup = name.startsWith('@') ? name : name.toLowerCase();
  const tag = context.metadata.tags.find((candidate) => candidate.name === lookup);
  if (!tag) {
    return null;
  }
  const declaration = context.parser?.declarationTags.has(lookup) ?? !lookup.startsWith('@');
  const kind = lookup === 'slot' ? 'slot' : declaration ? 'declaration' : 'template block';
  return sections(`\`<${lookup}>\` · Avenx ${kind}`, tag.description, docsLink(context.metadata.docsUrl(lookup)));
}

/**
 * @param {HoverContext} context
 * @param {import('../regions/model.js').Element} element
 * @param {import('../regions/model.js').Attribute} attribute
 * @returns {string | null}
 */
function attributeHover(context, element, attribute) {
  const { metadata } = context;
  if (element.declaration) {
    const tagName = element.name.toLowerCase();
    if (tagName === 'state') {
      const symbol = collectSymbols(context.map, metadata.lifecycleHooks).state.find((s) => s.name === attribute.name);
      return symbol ? stateHover(context, symbol) : null;
    }
    const described = metadata.tags
      .find((tag) => tag.name === tagName)
      ?.attributes.find((candidate) => candidate.name === attribute.name);
    return described ? sections(`\`${attribute.name}\` · attribute of \`<${tagName}>\``, described.description) : null;
  }
  const name = attribute.name;
  const lower = name.toLowerCase();
  if (lower === '@css') {
    const tag = metadata.tags.find((candidate) => candidate.name === '@css');
    return sections('`@css` · Avenx styling', tag?.description, docsLink(metadata.docsUrl('@css')));
  }
  const described = [...metadata.globalAttributes, ...EXTRA_ATTRIBUTES].find((candidate) => candidate.name === lower);
  if (described || /^@[a-z]/i.test(name) || lower.startsWith('data-ax-')) {
    const event = name.startsWith('@');
    const description =
      described?.description ??
      (event ? `Runs when the element fires \`${name.slice(1)}\`. \`event\` is in scope.` : undefined);
    return sections(
      `\`${name}\` · Avenx ${event ? 'event' : 'directive'}`,
      description,
      docsLink(metadata.docsUrl(described?.name ?? lower)),
    );
  }
  return null;
}

/**
 * A child component: where it lives, its state and the props it reads.
 * @param {HoverContext} context
 * @param {string} name
 * @returns {Promise<string | null>}
 */
async function componentHover(context, name) {
  const tag = (await context.components()).find((candidate) => candidate.name === name);
  if (!tag) {
    return null;
  }
  if (tag.source === 'builtin') {
    return sections(`\`<${name}>\` · Avenx built-in component`, docsLink(context.metadata.docsUrl(name)));
  }
  const parts = [`\`<${name}>\` · Avenx component`, `\`${displayPath(tag.path, context.root)}\``];
  const text = await context.readText(tag.path);
  if (text !== null) {
    if (context.parser) {
      const child = computeRegions(text, 'component', context.parser);
      const state = collectSymbols(child, context.metadata.lifecycleHooks).state;
      if (state.length) {
        parts.push(fence('ts', state.map((symbol) => stateSignature(context, child, symbol, '')).join('\n')));
      }
    }
    const props = propsReadBy(text);
    if (props.length) {
      parts.push(`Props: ${props.map((prop) => `\`${prop}\``).join(', ')}`);
    }
  }
  return sections(...parts);
}

// ---------------------------------------------------------------------------
// Names in expressions

/**
 * The owner before a name: `state` (also `this.state`), `$refs` (also
 * `this.$refs`), `this`; null for a bare name; undefined for a member of
 * anything else.
 * @param {string} before The region's text up to the name.
 * @returns {'state' | '$refs' | 'this' | null | undefined}
 */
export function ownerOf(before) {
  if (!/\??\.\s*$/.test(before)) {
    return null;
  }
  const match = /(?:^|[^\w$.])((?:this\s*\.\s*)?(?:state|\$refs)|this)\s*\??\.\s*$/.exec(before);
  if (!match) {
    return undefined;
  }
  const owner = match[1].replace(/\s/g, '');
  return owner.endsWith('state') ? 'state' : owner.endsWith('$refs') ? '$refs' : 'this';
}

/**
 * @param {HoverContext} context
 * @param {string} name
 * @param {'state' | '$refs' | 'this' | null} owner
 * @returns {string | null}
 */
function symbolHover(context, name, owner) {
  const symbols = collectSymbols(context.map, context.metadata.lifecycleHooks);
  const find = (list) => list.find((symbol) => symbol.name === name);
  if (owner === '$refs') {
    const ref = find(symbols.refs);
    return ref
      ? sections(fence('ts', `(ref) ${name}: HTMLElement`), `The element with \`data-ax-ref="${name}"\`.`)
      : null;
  }
  if (owner === null) {
    const loop = find(loopVariablesAt(context.map, context.offset));
    if (loop) {
      const what = name === 'index' ? 'loop index' : 'loop variable';
      return sections(fence('ts', `(${what}) ${name}`), `Bound by \`${loop.value}\`.`);
    }
  }
  const state = owner === 'this' ? null : find(symbols.state);
  if (state) {
    return stateHover(context, state);
  }
  const computed = owner === '$refs' ? null : find(symbols.computed);
  if (computed) {
    return sections(
      fence('ts', `(computed) ${name}`),
      computed.value === undefined ? null : fence('js', computed.value),
      'Re-evaluated when what it reads changes.',
    );
  }
  if (owner === 'state') {
    return null;
  }
  if (find(symbols.actions)) {
    return actionHover(context, name);
  }
  if (find(symbols.resources)) {
    return resourceHover(context, name);
  }
  return null;
}

/**
 * @param {HoverContext} context
 * @param {import('../completion/symbols.js').ComponentSymbol} symbol
 * @returns {string}
 */
function stateHover(context, symbol) {
  const jsdoc = stateJsDoc(context.map, symbol.name);
  return sections(fence('ts', stateSignature(context, context.map, symbol, '(state) ')), jsdoc?.description);
}

/**
 * `count: number = 0`: the type from a JSDoc `@type`, else from the value as
 * the compiler coerces it.
 * @param {HoverContext} context
 * @param {import('../regions/model.js').RegionMap} map The component that declares it.
 * @param {import('../completion/symbols.js').ComponentSymbol} symbol
 * @param {string} prefix
 * @returns {string}
 */
function stateSignature(context, map, symbol, prefix) {
  const declared = stateJsDoc(map, symbol.name)?.type;
  if (symbol.value === undefined) {
    return `${prefix}${symbol.name}: ${declared ?? 'boolean'} = true`; // a bare attribute
  }
  const value = coerce(context.parser, symbol.value);
  const shown = typeof value === 'string' ? JSON.stringify(value) : symbol.value.trim();
  return `${prefix}${symbol.name}: ${declared ?? typeOf(value)} = ${shown}`;
}

/**
 * The JSDoc comment right before a key of the first `<state>`:
 * `<state /** @type {string} *\/ name="Alice" />`.
 * @param {import('../regions/model.js').RegionMap} map
 * @param {string} name
 * @returns {{ type?: string, description?: string } | null}
 */
export function stateJsDoc(map, name) {
  const region = map.regions.find((candidate) => candidate.type === 'declaration' && candidate.kind === 'state');
  const attribute = region?.element?.attributes.find((candidate) => candidate.name === name);
  if (!attribute) {
    return null;
  }
  const comment = /\/\*\*([\s\S]*?)\*\/\s*$/.exec(map.text.slice(region.element.start, attribute.start));
  if (!comment || comment[1].includes('*/')) {
    return null;
  }
  const body = comment[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*?\s?/, ''))
    .join('\n');
  const type = /@type\s*\{([^}]*)\}/.exec(body)?.[1].trim();
  const description = body
    .replace(/@type\s*\{[^}]*\}/, '')
    .split(/\n/)
    .filter((line) => !/^\s*@/.test(line))
    .join('\n')
    .trim();
  return { ...(type ? { type } : {}), ...(description ? { description } : {}) };
}

/**
 * @param {import('../avenx/adapter.js').MarkupParser | null} parser
 * @param {string} raw
 * @returns {unknown}
 */
function coerce(parser, raw) {
  if (parser?.readStateValue) {
    try {
      return parser.readStateValue(raw).value;
    } catch {
      // fall through to the basic rules
    }
  }
  const trimmed = raw.trim();
  if (trimmed === 'true' || trimmed === 'false') return trimmed === 'true';
  if (trimmed === 'null') return null;
  if (trimmed !== '' && !Number.isNaN(Number(trimmed))) return Number(trimmed);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * A TypeScript-like type of a coerced value: `number`, `string[]`,
 * `{ name: string; role: string }`.
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {string}
 */
export function typeOf(value, depth = 0) {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    const types = [...new Set(value.map((item) => typeOf(item, depth)))];
    if (types.length === 0) return 'unknown[]';
    return types.length === 1 && !types[0].includes(' | ') ? `${types[0]}[]` : `(${types.join(' | ')})[]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (depth > 1 || keys.length > 6) return 'object';
    if (keys.length === 0) return '{}';
    const key = (k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
    return `{ ${keys.map((k) => `${key(k)}: ${typeOf(value[k], depth + 1)}`).join('; ')} }`;
  }
  return typeof value;
}

/**
 * @param {HoverContext} context
 * @param {string} name
 * @returns {string | null}
 */
function actionHover(context, name) {
  const region = declarationNamed(context.map, 'action', name);
  const body = region ? bodyOf(context.map, region) : '';
  const signature = `(action) ${name}(${/\bargs\b/.test(body) ? '...args' : ''})`;
  return sections(fence('ts', signature), body ? fence('js', firstLines(body)) : null);
}

/**
 * @param {HoverContext} context
 * @param {string} name
 * @returns {string | null}
 */
function resourceHover(context, name) {
  const region = declarationNamed(context.map, 'resource', name);
  if (!region) {
    return null;
  }
  const value = (attribute) => {
    const found = region.element.attributes.find((a) => a.name === attribute || a.name === `:${attribute}`);
    return found && found.valueStart !== -1 ? context.map.text.slice(found.valueStart, found.valueEnd).trim() : null;
  };
  const handler = value('handler');
  const body = bodyOf(context.map, region);
  const poll = value('pollInterval');
  return sections(
    fence('ts', `(resource) ${name}`),
    handler ? `Handler:\n\n${fence('js', handler)}` : body ? fence('js', firstLines(body)) : null,
    poll ? `Fetched again every \`${poll}\` ms (\`pollInterval\`).` : null,
    'Async data: the template reads the resolved value and suspends until it arrives.',
  );
}

/**
 * @param {import('../regions/model.js').RegionMap} map
 * @param {string} kind `action` / `resource`.
 * @param {string} name
 * @returns {import('../regions/model.js').Region | undefined}
 */
function declarationNamed(map, kind, name) {
  return map.regions.find((region) => {
    const attribute =
      region.type === 'declaration' && region.kind === kind
        ? region.element?.attributes.find((a) => a.name === 'name')
        : null;
    return (
      attribute && attribute.valueStart !== -1 && map.text.slice(attribute.valueStart, attribute.valueEnd) === name
    );
  });
}

/**
 * @param {import('../regions/model.js').RegionMap} map
 * @param {import('../regions/model.js').Region} region
 * @returns {string} The body of an action / resource, without the common indentation.
 */
function bodyOf(map, region) {
  const body = region.children.find((child) => child.type === 'actionBody');
  if (!body) {
    return '';
  }
  const lines = map.text
    .slice(body.start, body.end)
    .replace(/^\s*\n|\s+$/g, '')
    .split(/\r?\n/);
  const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => /^\s*/.exec(line)[0].length));
  return lines.map((line) => line.slice(Number.isFinite(indent) ? indent : 0)).join('\n');
}

/**
 * @param {string} body
 * @returns {string}
 */
function firstLines(body) {
  const lines = body.split('\n');
  return lines.length > BODY_LINES ? [...lines.slice(0, BODY_LINES), '// …'].join('\n') : body;
}

// ---------------------------------------------------------------------------
// Styles

/**
 * The block name of `@css name` / `<@css name />` at the cursor.
 * @param {string} text
 * @param {import('../regions/model.js').RegionHit | null} hit
 * @param {number} offset
 * @returns {{ name: string, start: number, end: number } | null}
 */
export function styleBlockAt(text, hit, offset) {
  const element = hit?.inOpenTag ? hit.element : null;
  if (!element || hit.type !== 'template') {
    return null;
  }
  const tag = text.slice(element.start, element.openEnd);
  for (const match of tag.matchAll(/(?:^<|\s)@css\s+([\w-]+)/g)) {
    const start = element.start + match.index + match[0].length - match[1].length;
    if (start <= offset && offset <= start + match[1].length) {
      return { name: match[1], start, end: start + match[1].length };
    }
  }
  return null;
}

/**
 * @param {HoverContext} context
 * @param {string} name
 * @returns {Promise<string | null>}
 */
async function styleBlockHover(context, name) {
  const path = uriToPath(context.document.uri);
  const cssPath = path === null ? null : companionCssPath(path);
  const css = cssPath === null ? null : await context.readText(cssPath);
  if (css === null) {
    return sections(`\`@css ${name}\``, 'This component has no stylesheet.');
  }
  const file = `\`${basename(cssPath)}\``;
  const block = declaredBlocks(css).get(name);
  if (!block) {
    return sections(`\`@css ${name}\``, `No block \`${name}\` in ${file}.`);
  }
  return sections(`\`@css ${name}\` · ${file}`, fence('css', css.slice(block.start, block.end)));
}

// ---------------------------------------------------------------------------
// Diagnostics

/**
 * @param {HoverContext} context
 * @returns {import('vscode-languageserver/node').Diagnostic[]} Those whose range holds the cursor.
 */
function diagnosticsAt({ document, offset, diagnostics }) {
  return diagnostics.filter(
    (diagnostic) =>
      document.offsetAt(diagnostic.range.start) <= offset && offset <= document.offsetAt(diagnostic.range.end),
  );
}

/**
 * The `avenx explain` text of a code.
 * @param {import('../avenx/adapter.js').CatalogueEntry} entry
 * @returns {string}
 */
export function explanation(entry) {
  const title = [`**${entry.code}**`, entry.name, entry.severity && `(${entry.severity})`].filter(Boolean).join(' ');
  const list = (heading, items) => (items.length ? `${heading}\n\n${items.map((i) => `- ${i}`).join('\n')}` : null);
  return sections(
    title,
    entry.summary,
    list('**Common causes**', entry.causes),
    list('**How to fix**', entry.remedies),
    docsLink(entry.docsUrl),
  );
}

// ---------------------------------------------------------------------------
// Helpers

/**
 * The word of `chars` around `offset` (the character under or just before it).
 * @param {string} text
 * @param {number} offset
 * @param {RegExp} chars Matches one character.
 * @returns {{ word: string, start: number, end: number } | null}
 */
export function wordAt(text, offset, chars) {
  let start = offset;
  while (start > 0 && chars.test(text[start - 1])) start--;
  let end = offset;
  while (end < text.length && chars.test(text[end])) end++;
  return end > start ? { word: text.slice(start, end), start, end } : null;
}

/**
 * @param {string | undefined} path
 * @param {string | null} root
 * @returns {string}
 */
function displayPath(path, root) {
  const shown = root ? relative(root, path) : path;
  return shown.split(sep).join('/');
}

/**
 * @param {string | undefined} url
 * @returns {string | null}
 */
const docsLink = (url) => (url ? `[Documentation](${url})` : null);

/**
 * @param {string} language
 * @param {string} code
 * @returns {string}
 */
const fence = (language, code) => {
  const ticks = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${ticks}${language}\n${code}\n${ticks}`;
};

/**
 * @param {...(string | null | undefined)} parts
 * @returns {string}
 */
const sections = (...parts) => parts.filter(Boolean).join('\n\n');

/**
 * Markdown as plain text, for clients without Markdown hovers.
 * @param {string} markdown
 * @returns {string}
 */
export function toPlainText(markdown) {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\) ?/g, '')
    .replace(/^(`{3,})[\w-]*\n([\s\S]*?)\n\1$/gm, '$2')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1: $2')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^---$/gm, '');
}
