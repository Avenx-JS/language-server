/**
 * Completion of names that live in other files: child component tags (the
 * project's registry and the framework's built-ins), the props a child reads,
 * and the style blocks of the companion stylesheet after `@css`.
 *
 * Everything is read per request (registry, open documents, files on disk),
 * so a new component or block shows up as soon as it exists.
 */
import { basename } from 'node:path';
import { CompletionItemKind, InsertTextFormat, MarkupKind } from 'vscode-languageserver/node';
import { declaredBlocks } from '../diagnostics/place.js';
import { pathKey, pathToUri, uriToPath } from '../project/paths.js';

/**
 * @typedef {object} ComponentTag
 * @property {string} name As the template writes it: the registered name.
 * @property {'component' | 'builtin'} source A project file or one the framework provides.
 * @property {string} [path] The `.component.js` file; not for built-ins.
 */

/**
 * What completion needs from other files, gathered before completing.
 * @typedef {object} CrossFile
 * @property {ComponentTag[]} components Child component tags, by name.
 * @property {string[] | null} props Props the child read at the cursor's open
 *   tag uses; null when the cursor is not in a component's open tag or the
 *   child cannot be read.
 * @property {{ names: string[], file: string } | null} cssBlocks Blocks of the
 *   companion stylesheet, when the cursor is after `@css`; null otherwise or
 *   when there is no stylesheet.
 */

/**
 * A component tag starts with an upper-case letter, as the compiler reads it.
 * `<Component is="…">` is the dynamic component, not a registered one.
 * @param {string} name
 * @returns {boolean}
 */
export const isComponentTag = (name) => /^[A-Z]/.test(name);

/**
 * Where the block name after `@css` starts when the cursor is on it: in
 * `<div @css |` and `<@css |`.
 * @param {string} text
 * @param {import('../regions/model.js').RegionHit | null} hit At the cursor.
 * @param {number} offset The cursor.
 * @returns {number | null} The start of the name being typed, or null.
 */
export function styleBlockNameStart(text, hit, offset) {
  if (!hit || hit.type !== 'template' || !hit.inOpenTag || !hit.element) {
    return null;
  }
  const match = /(?:^<|\s)@css\s+([\w-]*)$/.exec(text.slice(hit.element.start, offset));
  return match ? offset - match[1].length : null;
}

/**
 * The prop names a component reads: `props.x` and `this.props.x` in its
 * template, computed values and actions. Avenx has no prop declarations;
 * what a child reads is what it takes.
 * @param {string} text The child's `.component.js`.
 * @returns {string[]} In order of first use.
 */
export function propsReadBy(text) {
  const names = new Set();
  for (const match of text.matchAll(/(?:\bthis\s*\.\s*|(?<![\w$.]))props\s*\??\.\s*([A-Za-z_$][\w$]*)/g)) {
    names.add(match[1]);
  }
  return [...names];
}

/**
 * The companion stylesheet of a component or page file.
 * @param {string} path
 * @returns {string | null}
 */
export function companionCssPath(path) {
  const match = /\.(component|page)\.js$/.exec(path);
  return match && basename(path).length > match[0].length ? `${path.slice(0, -3)}.css` : null;
}

/**
 * Reads what completing at `offset` needs from other files.
 * @param {object} options
 * @param {import('../documents/document.js').AvenxDocument} options.document
 * @param {number} options.offset
 * @param {import('../regions/model.js').RegionMap} options.map
 * @param {import('../project/project.js').Project | undefined} options.project
 * @param {import('../avenx/adapter.js').AvenxCore} options.core
 * @param {import('../documents/store.js').DocumentStore} options.documents
 * @returns {Promise<CrossFile>}
 */
export async function gatherCrossFile({ document, offset, map, project, core, documents }) {
  const components = await componentTags(project, core, documents);
  const hit = map.at(offset);

  let props = null;
  if (hit?.inOpenTag && hit.element && !hit.element.directive && isComponentTag(hit.element.name)) {
    const child = components.find((tag) => tag.name === hit.element.name);
    const text = child?.path ? await readText(documents, child.path) : null;
    props = text === null ? null : propsReadBy(text);
  }

  let cssBlocks = null;
  const path = uriToPath(document.uri);
  const cssPath = path === null ? null : companionCssPath(path);
  if (cssPath && styleBlockNameStart(document.text, hit, offset) !== null) {
    const css = await readText(documents, cssPath);
    cssBlocks = css === null ? null : { names: [...declaredBlocks(css).keys()], file: basename(cssPath) };
  }
  return { components, props, cssBlocks };
}

/**
 * The project's components (registry, plus open component files the file
 * watcher has not reported yet) and the built-ins. Pages are not used as tags.
 * @param {import('../project/project.js').Project | undefined} project
 * @param {import('../avenx/adapter.js').AvenxCore} core
 * @param {import('../documents/store.js').DocumentStore} documents
 * @returns {Promise<ComponentTag[]>}
 */
export async function componentTags(project, core, documents) {
  /** @type {Map<string, ComponentTag>} */
  const byName = new Map();
  if (project) {
    for (const entry of project.registry.all()) {
      if (entry.kind === 'component' && !byName.has(entry.name)) {
        byName.set(entry.name, { name: entry.name, source: 'component', path: entry.jsPath });
      }
    }
    for (const open of documents.all()) {
      const path = open.kind === 'component' ? uriToPath(open.uri) : null;
      const found = path === null ? null : project.classify(path);
      if (found?.kind === 'component' && !byName.has(found.name)) {
        byName.set(found.name, { name: found.name, source: 'component', path });
      }
    }
  }
  for (const name of await core.builtinComponents()) {
    if (!byName.has(name)) {
      byName.set(name, { name, source: 'builtin' });
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The open text of a file (whatever URI spelling the client used), else the
 * file on disk.
 * @param {import('../documents/store.js').DocumentStore} documents
 * @param {string} path
 * @returns {Promise<string | null>} Null when neither exists.
 */
export async function readText(documents, path) {
  const key = pathKey(path);
  const open = documents.all().find((candidate) => {
    const candidatePath = uriToPath(candidate.uri);
    return candidatePath !== null && pathKey(candidatePath) === key;
  });
  return (open ?? (await documents.read(pathToUri(path))))?.text ?? null;
}

// ---------------------------------------------------------------------------
// Items

/**
 * Child component tags, inserted self-closing.
 * @param {ReadonlyArray<ComponentTag>} components
 * @param {{ range: import('vscode-languageserver/node').Range, withBracket: boolean, snippets: boolean }} options
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
export function componentTagItems(components, { range, withBracket, snippets }) {
  return components.map((tag) => ({
    label: tag.name,
    kind: CompletionItemKind.Class,
    detail: tag.source === 'builtin' ? 'Avenx built-in component' : 'Avenx component',
    ...(tag.path ? { documentation: markdown(`Defined in \`${basename(tag.path)}\`.`) } : {}),
    filterText: withBracket ? `<${tag.name}` : tag.name,
    sortText: `2${tag.name}`,
    textEdit: { range, newText: snippets ? `<${tag.name}$1 />` : `<${tag.name} />` },
    insertTextFormat: snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
  }));
}

/**
 * Props of a child component that its open tag does not pass yet. `label`,
 * `:label` and `data-props-label` all pass `label`.
 * @param {ReadonlyArray<string>} props
 * @param {object} options
 * @param {string} options.component The child's name.
 * @param {ReadonlyArray<import('../regions/model.js').Attribute>} options.present The tag's other attributes.
 * @param {import('vscode-languageserver/node').Range} options.range
 * @param {boolean} options.snippets
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
export function propItems(props, { component, present, range, snippets }) {
  const passed = new Set(present.map((attribute) => attribute.name.replace(/^(?::|data-props-)/, '')));
  return props
    .filter((name) => !passed.has(name))
    .map((name) => ({
      label: name,
      kind: CompletionItemKind.Field,
      detail: `prop of <${component}>`,
      documentation: markdown(
        `\`<${component}>\` reads \`props.${name}\`. A plain value is passed as text, \`{{ … }}\` or \`:${name}\` as an expression.`,
      ),
      sortText: `0${name}`,
      textEdit: { range, newText: snippets ? `${name}="$1"` : `${name}=""` },
      insertTextFormat: snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
    }));
}

/**
 * Block names of the companion stylesheet.
 * @param {{ names: ReadonlyArray<string>, file: string }} blocks
 * @param {import('vscode-languageserver/node').Range} range
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
export function styleBlockItems(blocks, range) {
  return blocks.names.map((name) => ({
    label: name,
    kind: CompletionItemKind.Class,
    detail: `style block in ${blocks.file}`,
    textEdit: { range, newText: name },
  }));
}

/**
 * @param {string} value
 * @returns {import('vscode-languageserver/node').MarkupContent}
 */
const markdown = (value) => ({ kind: MarkupKind.Markdown, value });
