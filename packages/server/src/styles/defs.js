/**
 * Design tokens of stylesheets: `@def name value;` in a `<@global>` section,
 * used as `@name` in any rule of any stylesheet of the project.
 *
 * Read as avenx-core reads them (`extractGlobalStyleDefs` and
 * `applyVariables` upstream; neither is part of its public API, and neither
 * gives positions, so the rules are repeated here):
 * - a declaration is `/@def\s+([\w-]+)\s+([^;]+);/` inside the first
 *   `<@global>…</@global>` (or `</ @global>`) of a stylesheet; the value is trimmed;
 * - a reference is `@name` not followed by `[\w-]`; the standard at-rules
 *   (`@media`, `@keyframes`, …) are never tokens;
 * - the tokens are project-wide: every stylesheet of the build adds its
 *   declarations to one table, and a name declared twice takes the value
 *   processed last. The compiler walks `srcDir` depth-first in directory
 *   order, components before pages; {@link StyleDefIndex} uses path order,
 *   which is that order on file systems that list directories sorted.
 */
import { relative, sep } from 'node:path';
import { companionCssPath } from '../completion/components.js';
import { pathKey, pathToUri, uriToPath } from '../project/paths.js';

/** avenx-core's `STANDARD_AT_RULES`, without the `@`: never tokens. */
export const STANDARD_AT_RULES = new Set([
  'media',
  'supports',
  'keyframes',
  '-webkit-keyframes',
  'font-face',
  'layer',
  'container',
  'import',
  'charset',
  'namespace',
  'property',
  'page',
  'scope',
  'starting-style',
  'counter-style',
  'document',
]);

/** A token name, as the declaration regex accepts it. */
export const DEF_NAME = /^[\w-]+$/;

const STYLESHEET_KINDS = new Set(['componentCss', 'pageCss']);
const GLOBAL_SECTION = /<@global>([\s\S]*?)<\/ ?@global>/i;
const DECLARATION = /@def\s+([\w-]+)\s+([^;]+);/dg;

/**
 * @typedef {object} DefDeclaration
 * @property {string} name Without `@`.
 * @property {string} value Trimmed.
 * @property {number} start Offset of the name.
 * @property {number} end Past the name.
 * @property {number} at Offset of `@def`.
 * @property {number} stop Past the `;`.
 * @property {number} valueStart Offset of the value.
 * @property {number} valueEnd Past the value (trimmed).
 */

/**
 * @typedef {object} DefUse
 * @property {string} name Without `@`.
 * @property {number} at Offset of the `@`.
 * @property {number} start Offset of the name.
 * @property {number} end Past the name.
 */

/**
 * @typedef {DefDeclaration & { document: import('../documents/document.js').AvenxDocument }} LocatedDef
 */

/**
 * @typedef {object} DefTable
 * @property {import('../documents/document.js').AvenxDocument[]} stylesheets The project's, in build order.
 * @property {Map<string, LocatedDef[]>} defs Name → declarations in build order: the last one wins.
 */

/**
 * @param {string} name Without `@`.
 * @returns {boolean} Whether `@name` is a standard at-rule.
 */
export const isStandardAtRule = (name) => STANDARD_AT_RULES.has(name.toLowerCase());

/**
 * The `@def` declarations of a stylesheet: those of its first `<@global>`.
 * @param {string} css
 * @returns {DefDeclaration[]}
 */
export function declaredDefs(css) {
  const section = GLOBAL_SECTION.exec(css);
  if (!section) {
    return [];
  }
  const innerStart = section.index + '<@global>'.length;
  return [...section[1].matchAll(DECLARATION)].map((match) => {
    const valueStart = innerStart + match.indices[2][0];
    return {
      name: match[1],
      value: match[2].trim(),
      start: innerStart + match.indices[1][0],
      end: innerStart + match.indices[1][1],
      at: innerStart + match.index,
      stop: innerStart + match.indices[0][1],
      valueStart,
      valueEnd: valueStart + match[2].trimEnd().length,
    };
  });
}

/**
 * The bodies of the `<@css>` and `<@global>` sections of a stylesheet.
 * @param {import('../regions/model.js').RegionMap} map
 * @returns {Array<{ start: number, end: number }>}
 */
export function styleBodies(map) {
  return map.regions
    .filter((region) => (region.type === 'cssBlock' || region.type === 'globalBlock') && region.body)
    .map((region) => region.body);
}

/**
 * The token references of a stylesheet: every `@name` in its sections that is
 * neither the `@def` keyword nor a standard at-rule, declared or not.
 * @param {string} text
 * @param {Array<{ start: number, end: number }>} bodies See {@link styleBodies}.
 * @returns {DefUse[]}
 */
export function defUses(text, bodies) {
  const uses = [];
  for (const body of bodies) {
    for (const match of text.slice(body.start, body.end).matchAll(/@([\w-]+)/g)) {
      const name = match[1];
      if (name === 'def' || isStandardAtRule(name)) {
        continue;
      }
      const at = body.start + match.index;
      uses.push({ name, at, start: at + 1, end: at + 1 + name.length });
    }
  }
  return uses;
}

/**
 * The token at `offset` of a stylesheet: a declared name (`@def primary`) or
 * a reference (`@primary`, the `@` included).
 * @param {import('../regions/model.js').RegionMap} map
 * @param {number} offset
 * @returns {{ name: string, start: number, end: number, declaration: boolean } | null} The range of the name.
 */
export function defAt(map, offset) {
  for (const def of declaredDefs(map.text)) {
    if (def.start <= offset && offset <= def.end) {
      return { name: def.name, start: def.start, end: def.end, declaration: true };
    }
  }
  for (const use of defUses(map.text, styleBodies(map))) {
    if (use.at <= offset && offset <= use.end) {
      return { name: use.name, start: use.start, end: use.end, declaration: false };
    }
  }
  return null;
}

/**
 * Where a stylesheet declares and uses the token `name`, in source order.
 * @param {import('../regions/model.js').RegionMap} map
 * @param {string} name
 * @returns {Array<{ start: number, end: number, declaration: boolean }>}
 */
export function defOccurrences(map, name) {
  const declarations = declaredDefs(map.text)
    .filter((def) => def.name === name)
    .map((def) => ({ start: def.start, end: def.end, declaration: true }));
  const uses = defUses(map.text, styleBodies(map))
    .filter((use) => use.name === name)
    .map((use) => ({ start: use.start, end: use.end, declaration: false }));
  return [...declarations, ...uses].sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------------------
// The project index

/**
 * The tokens of each project, from the stylesheets of its components and
 * pages (open text first, else the file on disk). Built on demand and
 * dropped when a stylesheet is opened, edited or closed, a watched file
 * changes, or the project's registry or configuration changes.
 */
export class StyleDefIndex {
  /**
   * @param {object} options
   * @param {import('../documents/store.js').DocumentStore} options.documents
   * @param {import('../project/model.js').ProjectModel} options.projects
   */
  constructor({ documents, projects }) {
    this._documents = documents;
    /** @type {Map<import('../project/project.js').Project, Promise<DefTable>>} */
    this._tables = new Map();
    const reset = () => this._tables.clear();
    const onStylesheet = (document) => STYLESHEET_KINDS.has(document.kind) && reset();
    documents.onDidOpen(onStylesheet);
    documents.onDidChange(onStylesheet);
    documents.onDidClose(onStylesheet);
    projects.onDidChangeFile(reset);
    projects.onDidCreatePath(reset);
    projects.onDidDeletePath(reset);
    projects.onDidChangeProject(reset);
  }

  /**
   * @param {import('../project/project.js').Project | undefined} project
   * @returns {Promise<DefTable>} Empty without a project.
   */
  table(project) {
    if (!project) {
      return Promise.resolve({ stylesheets: [], defs: new Map() });
    }
    let table = this._tables.get(project);
    if (!table) {
      table = this._build(project);
      this._tables.set(project, table);
      table.catch(() => this._tables.delete(project));
    }
    return table;
  }

  /**
   * The project's tokens plus those of `document`, a stylesheet that may not
   * be part of the build (yet): what the editor should offer in it.
   * @param {import('../project/project.js').Project | undefined} project
   * @param {import('../documents/document.js').AvenxDocument} document
   * @returns {Promise<DefTable>}
   */
  async tableFor(project, document) {
    const table = await this.table(project);
    if (table.stylesheets.some((stylesheet) => stylesheet.uri === document.uri)) {
      return table;
    }
    const defs = new Map([...table.defs].map(([name, list]) => [name, [...list]]));
    addDeclarations(defs, document);
    return { stylesheets: [...table.stylesheets, document], defs };
  }

  /**
   * @param {import('../project/project.js').Project} project
   * @returns {Promise<DefTable>}
   */
  async _build(project) {
    const entries = project.registry
      .all()
      .map((entry) => ({ kind: entry.kind, path: entry.cssPath ?? companionCssPath(entry.jsPath) }))
      .filter((entry) => entry.path)
      .sort((a, b) => (a.kind === b.kind ? comparePaths(a.path, b.path) : a.kind === 'component' ? -1 : 1));
    const seen = new Set();
    const stylesheets = [];
    for (const { path } of entries) {
      if (seen.has(pathKey(path))) {
        continue;
      }
      seen.add(pathKey(path));
      const document = await this._documents.read(this._documents.openUriOf(path) ?? pathToUri(path));
      if (document) {
        stylesheets.push(document);
      }
    }
    const defs = new Map();
    for (const document of stylesheets) {
      addDeclarations(defs, document);
    }
    return { stylesheets, defs };
  }
}

/**
 * @param {Map<string, LocatedDef[]>} defs
 * @param {import('../documents/document.js').AvenxDocument} document
 */
function addDeclarations(defs, document) {
  for (const def of declaredDefs(document.text)) {
    if (!defs.has(def.name)) {
      defs.set(def.name, []);
    }
    defs.get(def.name).push({ ...def, document });
  }
}

/**
 * Directory order of a depth-first walk: segment by segment.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function comparePaths(a, b) {
  const left = a.split(/[\\/]/);
  const right = b.split(/[\\/]/);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) {
      return left[i] < right[i] ? -1 : 1;
    }
  }
  return left.length - right.length;
}

// ---------------------------------------------------------------------------
// Presentation

const COLOR = /^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|(?:rgba?|hsla?)\([\d\s.,%/+-]+\))$/i;

/**
 * @param {string} value
 * @returns {boolean} Whether the value is a color literal (hex, `rgb()`, `hsl()`).
 */
export const isColor = (value) => COLOR.test(value.trim());

/**
 * A file as the user knows it: relative to the project root.
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {string | null | undefined} root
 * @returns {string}
 */
export function displayFile(document, root) {
  const path = uriToPath(document.uri) ?? document.uri;
  return (root ? relative(root, path) : path).split(sep).join('/');
}

/**
 * A small swatch of a color, as a Markdown image.
 * @param {string} color A value {@link isColor} accepts.
 * @returns {string}
 */
function swatch(color) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12">` +
    `<rect width="12" height="12" fill="${color}" stroke="#888"/></svg>`;
  return `![${color}](data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')})`;
}

/**
 * The hover of a token: its value (the one that wins), where it is declared,
 * and a swatch for a color.
 * @param {string} name
 * @param {LocatedDef[] | undefined} declarations In build order.
 * @param {string | null | undefined} root
 * @returns {string}
 */
export function defHover(name, declarations, root) {
  if (!declarations?.length) {
    return `\`@${name}\`\n\nNot declared: no stylesheet of this project has \`@def ${name}\` in its \`<@global>\`.`;
  }
  const last = declarations.at(-1);
  const value = isColor(last.value) ? `${swatch(last.value)} \`${last.value}\`` : `\`${last.value}\``;
  const files = [...new Set(declarations.map((def) => displayFile(def.document, root)))];
  const where =
    files.length === 1
      ? `Declared in \`${files[0]}\`.`
      : `Declared in ${files.length} stylesheets: ${files.map((file) => `\`${file}\``).join(', ')}. ` +
        `The build uses the last one, \`${displayFile(last.document, root)}\`.`;
  return [`\`@def ${name}\` ${value}`, where].join('\n\n');
}

/**
 * Completion items for the tokens of a project.
 * @param {Map<string, LocatedDef[]>} defs
 * @param {import('vscode-languageserver/node').Range} range Covers the typed `@name`.
 * @param {string | null | undefined} root
 * @param {typeof import('vscode-languageserver/node').CompletionItemKind} kinds
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
export function defCompletionItems(defs, range, root, kinds) {
  return [...defs]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, declarations]) => {
      const last = declarations.at(-1);
      const color = isColor(last.value);
      const file = displayFile(last.document, root);
      const more = declarations.length > 1 ? ` (+${declarations.length - 1})` : '';
      return {
        label: `@${name}`,
        kind: color ? kinds.Color : kinds.Variable,
        detail: last.value,
        labelDetails: { description: `${file}${more}` },
        // A string: VS Code draws the swatch of a Color item from it.
        documentation: color ? last.value : `Declared in ${file}${more}.`,
        filterText: `@${name}`,
        textEdit: { range, newText: `@${name}` },
      };
    });
}
