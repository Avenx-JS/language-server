/**
 * Renaming, built on the references of the navigator: a name and every use
 * of it, a style block in the stylesheet and the template, a component's
 * files and every tag of it in the project; and, for files and folders
 * renamed in the explorer, the imports that point into and out of them.
 */
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { LSPErrorCodes, ResponseError } from 'vscode-languageserver/node';
import { companionCssPath } from '../completion/components.js';
import { collectSymbols } from '../completion/symbols.js';
import { declaredBlocks } from '../diagnostics/place.js';
import { unitSuffix } from '../documents/fileKind.js';
import { isInside, pathKey, pathToUri, uriToPath } from '../project/paths.js';
import { walk } from '../project/project.js';
import { expandMoves, importEdits, importsModules } from './moves.js';
import { DEF_NAME, declaredDefs, isStandardAtRule } from '../styles/defs.js';

/** Words a JavaScript name cannot be, plus what Avenx puts in scope. */
const RESERVED = new Set([
  ...'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof let new null return static super switch this throw true try typeof var void while with yield await async of'.split(
    ' ',
  ),
  ...'state props styles event args arguments undefined NaN Infinity'.split(' '),
]);

/** `<Component is="…">` is the dynamic component. */
const RESERVED_COMPONENTS = new Set(['Component']);

/** The suffix a new component name is checked against: `.avx` derives the same name. */
const COMPONENT_SUFFIX = '.component.js';
const TEST_SUFFIX = '.component.test.js';

/**
 * `.component.js` or `.component.avx`, when `path` is a component file.
 * @param {string} path
 * @returns {string | null}
 */
function componentSuffix(path) {
  const suffix = unitSuffix(path);
  return suffix?.startsWith('.component.') ? suffix : null;
}

/**
 * `UserCard` → `user-card`, the file name `avenx generate component` gives.
 * @param {string} name
 * @returns {string}
 */
export function kebabCase(name) {
  return name.replace(/[A-Z]/g, (char, index) => (index ? '-' : '') + char.toLowerCase());
}

/** Answers prepareRename, rename and willRenameFiles. */
export class Renamer {
  /**
   * @param {object} options
   * @param {import('./navigator.js').Navigator} options.navigator
   * @param {import('../regions/index.js').RegionIndex} options.regions
   * @param {import('../project/model.js').ProjectModel} options.projects
   * @param {import('../documents/store.js').DocumentStore} options.documents
   * @param {import('vscode-languageserver/node').ClientCapabilities} options.clientCapabilities
   */
  constructor({ navigator, regions, projects, documents, clientCapabilities }) {
    this._navigator = navigator;
    this._documents = documents;
    this._regions = regions;
    this._projects = projects;
    const workspaceEdit = clientCapabilities.workspace?.workspaceEdit;
    /** The client takes `documentChanges` (versioned edits, file operations). */
    this._documentChanges = Boolean(workspaceEdit?.documentChanges);
    /** The client can rename files as part of an edit. */
    this._renamesFiles = this._documentChanges && Boolean(workspaceEdit?.resourceOperations?.includes('rename'));
  }

  /**
   * The name to rename at the cursor, or an error saying why there is none.
   * @param {string} uri
   * @param {import('vscode-languageserver/node').Position} position
   * @returns {Promise<{ range: import('vscode-languageserver/node').Range, placeholder: string }>}
   */
  async prepare(uri, position) {
    const context = await this._renameable(uri, position);
    const { document, symbol } = context;
    return { range: document.rangeAt(symbol.start, symbol.end), placeholder: symbol.name };
  }

  /**
   * @param {string} uri
   * @param {import('vscode-languageserver/node').Position} position
   * @param {string} newName
   * @returns {Promise<import('vscode-languageserver/node').WorkspaceEdit>}
   */
  async rename(uri, position, newName) {
    const context = await this._renameable(uri, position);
    const { symbol } = context;
    if (symbol.kind === 'def') {
      newName = newName.replace(/^@/, ''); // `@brand` typed for `brand`
    }
    if (newName === symbol.name) {
      return this._edit(new Map());
    }
    const problem = await this._validate(context, newName);
    if (problem) {
      throw failed(problem);
    }
    if (symbol.kind === 'component') {
      return this._renameComponent(context, newName);
    }
    const edits = new Map();
    for (const { document, occurrence } of await this._navigator.occurrences(context)) {
      addEdit(edits, document, { range: document.rangeAt(occurrence.start, occurrence.end), newText: newName });
    }
    return this._edit(edits);
  }

  /**
   * `workspace/willRenameFiles`, for Avenx files and folders moved or renamed
   * in the explorer:
   * - the relative imports of the project's Avenx modules follow (see `moves.js`);
   * - a `.component.js` that registers another name gets its tags (and its
   *   colocated test) updated;
   * - a component or page renamed alone takes its stylesheet along, when the
   *   client can rename files: the compiler pairs them by name.
   * @param {ReadonlyArray<{ oldUri: string, newUri: string }>} files
   * @returns {Promise<import('vscode-languageserver/node').WorkspaceEdit | null>}
   */
  async willRenameFiles(files) {
    const edits = new Map();
    const operations = [];
    await this._componentNames(files, edits);
    await this._followImports(files, edits);
    if (this._renamesFiles) {
      operations.push(...(await this._companionStylesheets(files)));
    }
    return edits.size || operations.length ? this._edit(edits, operations) : null;
  }

  // ---- internals ----

  /**
   * Tags and colocated tests of components whose file name now registers another name.
   * @param {ReadonlyArray<{ oldUri: string, newUri: string }>} files
   * @param {Map<string, { document: object, edits: object[] }>} edits
   */
  async _componentNames(files, edits) {
    for (const { oldUri, newUri } of files) {
      const oldPath = uriToPath(oldUri);
      const newPath = uriToPath(newUri);
      if (oldPath === null || newPath === null || !componentSuffix(oldPath)) {
        continue;
      }
      const project = this._projects.projectFor(oldUri);
      const entry = project?.registry.entryForPath(oldPath);
      if (!project || entry?.kind !== 'component') {
        continue;
      }
      const newSuffix = componentSuffix(newPath);
      const newName = newSuffix ? project.core.componentNameFromFile(basename(newPath)) : null;
      if (!newName) {
        continue;
      }
      const newBase = basename(newPath).slice(0, -newSuffix.length);
      if (newName === entry.name) {
        // Same name, another file (`.js` ↔ `.avx`): only the test's import changes.
        if (basename(newPath) !== basename(oldPath)) {
          await this._editTest(edits, oldPath, entry.name, newName, newBase, newSuffix);
        }
        continue;
      }
      const document = await this._navigator.open(oldPath);
      if (!document) {
        continue;
      }
      const context = await this._componentContext(document, project, entry.name);
      for (const { document: target, occurrence } of await this._navigator.occurrences(context)) {
        addEdit(edits, target, { range: target.rangeAt(occurrence.start, occurrence.end), newText: newName });
      }
      await this._editTest(edits, oldPath, entry.name, newName, newBase, newSuffix);
    }
  }

  /**
   * The relative imports into and out of the moved files, in every Avenx
   * module of their projects.
   * @param {ReadonlyArray<{ oldUri: string, newUri: string }>} files
   * @param {Map<string, { document: object, edits: object[] }>} edits
   */
  async _followImports(files, edits) {
    const renames = [];
    const projects = new Set();
    for (const { oldUri, newUri } of files) {
      const from = uriToPath(oldUri);
      const to = uriToPath(newUri);
      const project = this._projects.projectFor(oldUri);
      if (from !== null && to !== null && project && !project.isIgnored(from)) {
        renames.push({ from, to });
        projects.add(project);
      }
    }
    if (!renames.length) {
      return;
    }
    const stat = (path) => this._documents.stat(path);
    const moves = await expandMoves(renames, stat);
    const importers = [];
    for (const project of projects) {
      importers.push(...(await this._modulesOf(project)));
    }
    const found = await importEdits({
      moves,
      importers,
      open: (path) => this._navigator.open(path),
      regionsOf: (document) => this._regions.regionsOf(document),
      stat,
    });
    for (const { document, start, end, newText } of found) {
      addEdit(edits, document, { range: document.rangeAt(start, end), newText });
    }
  }

  /**
   * The Avenx modules of a project (components, pages, app files, bridges,
   * guards), outside `node_modules`, its `distDir` and nested projects.
   * @param {import('../project/project.js').Project} project
   * @returns {Promise<string[]>}
   */
  async _modulesOf(project) {
    const nested = this._projects
      .all()
      .filter((other) => other !== project && isInside(project.root, other.root))
      .map((other) => other.root);
    const found = [];
    await walk(
      project.root,
      (dir) => project.isIgnored(dir) || nested.some((root) => isInside(root, dir)),
      (file) => importsModules(file) && found.push(file),
    );
    return found;
  }

  /**
   * A `.component.css` / `.page.css` next to a component or page renamed
   * without it, renamed along.
   * @param {ReadonlyArray<{ oldUri: string, newUri: string }>} files
   * @returns {Promise<object[]>} Rename file operations.
   */
  async _companionStylesheets(files) {
    const renamed = new Set(
      files
        .map(({ oldUri }) => uriToPath(oldUri))
        .filter(Boolean)
        .map(pathKey),
    );
    const operations = [];
    for (const { oldUri, newUri } of files) {
      const from = uriToPath(oldUri);
      const to = uriToPath(newUri);
      const oldCss = from && companionCssPath(from);
      const newCss = to && companionCssPath(to);
      if (!oldCss || !newCss || renamed.has(pathKey(oldCss)) || pathKey(oldCss) === pathKey(newCss)) {
        continue;
      }
      if ((await this._documents.stat(oldCss)) !== 'file' || (await this._documents.stat(newCss)) !== null) {
        continue;
      }
      operations.push({
        kind: 'rename',
        oldUri: await this._navigator.uriOf(oldCss),
        newUri: pathToUri(newCss),
        options: { overwrite: false, ignoreIfExists: false },
      });
    }
    return operations;
  }

  /**
   * The symbol at the cursor, if it can be renamed.
   * @param {string} uri
   * @param {import('vscode-languageserver/node').Position} position
   * @returns {Promise<import('./navigator.js').SymbolContext>}
   */
  async _renameable(uri, position) {
    const context = await this._navigator.symbolContext(uri, position);
    const symbol = context?.symbol;
    if (!symbol) {
      throw failed(
        'Only state keys, computed values, actions, resources, refs, loop variables, style blocks, @def tokens and components can be renamed.',
      );
    }
    if (symbol.kind === 'loop' && symbol.name === 'index') {
      throw failed('`index` is bound by every <@for> and cannot be renamed.');
    }
    if (symbol.kind === 'component') {
      if (!(await this._navigator.componentPath(context))) {
        throw failed(
          `<${symbol.name}> is not a component of this project (built-in or unknown) and cannot be renamed.`,
        );
      }
      if (!this._renamesFiles) {
        throw failed('Renaming a component renames its files, which this editor does not support.');
      }
      return context;
    }
    const occurrences = await this._navigator.occurrences(context);
    if (!occurrences.some(({ occurrence }) => occurrence.declaration)) {
      throw failed(
        symbol.kind === 'styleBlock'
          ? `The stylesheet does not declare a block "${symbol.name}".`
          : symbol.kind === 'def'
            ? `@${symbol.name} is not declared with @def in any stylesheet of this project.`
            : `"${symbol.name}" is not declared in this component.`,
      );
    }
    return context;
  }

  /**
   * Why `newName` cannot replace the symbol's name, or null.
   * @param {import('./navigator.js').SymbolContext} context
   * @param {string} newName
   * @returns {Promise<string | null>}
   */
  async _validate(context, newName) {
    const { symbol, document } = context;
    if (symbol.kind === 'styleBlock') {
      if (!/^[A-Za-z_][\w-]*$/.test(newName)) {
        return `"${newName}" is not a valid style block name: use letters, digits, "-" and "_", starting with a letter or "_".`;
      }
      const cssPath = this._cssPathOf(document);
      const css = cssPath && (await this._navigator.open(cssPath));
      return css && declaredBlocks(css.text).has(newName)
        ? `The stylesheet already declares a block "${newName}".`
        : null;
    }
    if (symbol.kind === 'component') {
      return this._validateComponent(context, newName);
    }
    if (symbol.kind === 'def') {
      return this._validateDef(context, newName);
    }
    if (!/^[A-Za-z_$][\w$]*$/.test(newName) || RESERVED.has(newName)) {
      return `"${newName}" is not a valid name: it must be a JavaScript identifier and not a reserved word.`;
    }
    const map = await this._regions.regionsOf(document);
    const symbols = collectSymbols(map, context.hooks);
    if (symbol.kind === 'ref') {
      return symbols.refs.some((ref) => ref.name === newName) ? `A ref "${newName}" already exists.` : null;
    }
    if (symbol.kind === 'action' && context.hooks.includes(newName)) {
      return `"${newName}" is a lifecycle action: the runtime would call it.`;
    }
    if (symbol.kind !== 'loop') {
      const taken = [...symbols.state, ...symbols.computed, ...symbols.actions, ...symbols.resources].find(
        (other) => other.name === newName,
      );
      if (taken) {
        return `"${newName}" is already declared in this component (${taken.kind}).`;
      }
    }
    return null;
  }

  /**
   * @param {import('./navigator.js').SymbolContext} context
   * @param {string} newName Without `@`.
   * @returns {Promise<string | null>}
   */
  async _validateDef(context, newName) {
    if (!DEF_NAME.test(newName) || newName === 'def') {
      return `"${newName}" is not a valid @def name: use letters, digits, "-" and "_".`;
    }
    if (isStandardAtRule(newName)) {
      return `@${newName} is a standard CSS at-rule, never a token.`;
    }
    const table = await this._navigator.defTable(context);
    const taken = table ? table.defs.has(newName) : declaredDefs(context.document.text).some((d) => d.name === newName);
    return taken ? `@${newName} is already declared in this project.` : null;
  }

  /**
   * @param {import('./navigator.js').SymbolContext} context
   * @param {string} newName
   * @returns {Promise<string | null>}
   */
  async _validateComponent(context, newName) {
    const kebab = kebabCase(newName);
    if (
      !/^(?:[A-Z][a-z0-9]+)+$/.test(newName) ||
      context.core.componentNameFromFile(`${kebab}${COMPONENT_SUFFIX}`) !== newName
    ) {
      return `"${newName}" is not a component name: use PascalCase with one capital per word (e.g. UserCard), so the file name ${kebab}${COMPONENT_SUFFIX} registers it.`;
    }
    if (RESERVED_COMPONENTS.has(newName) || (await context.core.builtinComponents()).includes(newName)) {
      return `<${newName}> is provided by Avenx.`;
    }
    if (context.project?.registry.get(newName)) {
      return `A component or page "${newName}" already exists.`;
    }
    const plan = this._filePlan(await this._navigator.componentPath(context), kebab);
    const clash = plan.renames.find(({ to }) => existsSync(to));
    return clash ? `${clash.to} already exists.` : null;
  }

  /**
   * Renames the component's files (and its folder, when the folder is named
   * after it, as `avenx generate component` creates it) and every tag.
   * @param {import('./navigator.js').SymbolContext} context
   * @param {string} newName
   * @returns {Promise<import('vscode-languageserver/node').WorkspaceEdit>}
   */
  async _renameComponent(context, newName) {
    const jsPath = await this._navigator.componentPath(context);
    const edits = new Map();
    for (const { document, occurrence } of await this._navigator.occurrences(context)) {
      addEdit(edits, document, { range: document.rangeAt(occurrence.start, occurrence.end), newText: newName });
    }
    const kebab = kebabCase(newName);
    await this._editTest(edits, jsPath, context.symbol.name, newName, kebab);
    const operations = [];
    for (const { from, to } of this._filePlan(jsPath, kebab).renames) {
      operations.push({
        kind: 'rename',
        oldUri: await this._navigator.uriOf(from),
        newUri: pathToUri(to),
        options: { overwrite: false, ignoreIfExists: false },
      });
    }
    return this._edit(edits, operations);
  }

  /**
   * The files a component rename moves: its `.js`, `.css` and colocated test,
   * then its folder when that is named after it.
   * @param {string} jsPath
   * @param {string} kebab The new base name.
   * @returns {{ renames: Array<{ from: string, to: string }> }}
   */
  _filePlan(jsPath, kebab) {
    const dir = dirname(jsPath);
    const oldBase = basename(jsPath).slice(0, -(componentSuffix(jsPath) ?? COMPONENT_SUFFIX).length);
    const files = [jsPath, companionCssPath(jsPath), join(dir, `${oldBase}${TEST_SUFFIX}`)];
    const renames = files
      .filter((path, index) => index === 0 || existsSync(path))
      .map((from) => ({ from, to: join(dir, kebab + basename(from).slice(oldBase.length)) }));
    if (basename(dir) === oldBase) {
      renames.push({ from: dir, to: join(dirname(dir), kebab) });
    }
    return { renames };
  }

  /**
   * Keeps a colocated `<name>.component.test.js` working: its import of the
   * component file and the component's name.
   * @param {Map<string, { document: object, edits: object[] }>} edits
   * @param {string} jsPath The component file, before the rename.
   * @param {string} oldName
   * @param {string} newName
   * @param {string} newBase The component file's new base name.
   * @param {string} [newSuffix] The component file's new suffix, when it changes (`.js` ↔ `.avx`).
   */
  async _editTest(edits, jsPath, oldName, newName, newBase, newSuffix) {
    const oldSuffix = componentSuffix(jsPath) ?? COMPONENT_SUFFIX;
    const oldBase = basename(jsPath).slice(0, -oldSuffix.length);
    const test = await this._navigator.open(join(dirname(jsPath), `${oldBase}${TEST_SUFFIX}`));
    if (!test) {
      return;
    }
    const specifier = `./${oldBase}${oldSuffix}`;
    const escaped = oldName.replace(/[$]/g, '\\$');
    const names = oldName === newName ? [] : test.text.matchAll(new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, 'g'));
    for (const match of names) {
      addEdit(edits, test, { range: test.rangeAt(match.index, match.index + oldName.length), newText: newName });
    }
    for (let at = test.text.indexOf(specifier); at !== -1; at = test.text.indexOf(specifier, at + 1)) {
      addEdit(edits, test, {
        range: test.rangeAt(at, at + specifier.length),
        newText: `./${newBase}${newSuffix ?? oldSuffix}`,
      });
    }
  }

  /**
   * A component-symbol context for a component file.
   * @param {import('../documents/document.js').AvenxDocument} document
   * @param {import('../project/project.js').Project} project
   * @param {string} name
   * @returns {Promise<import('./navigator.js').SymbolContext>}
   */
  async _componentContext(document, project, name) {
    const hooks = (await project.core.languageMetadata()).lifecycleHooks;
    return { document, project, core: project.core, hooks, symbol: { kind: 'component', name, start: 0, end: 0 } };
  }

  /**
   * @param {import('../documents/document.js').AvenxDocument} document A component, page or stylesheet.
   * @returns {string | null} The stylesheet of its unit.
   */
  _cssPathOf(document) {
    const path = uriToPath(document.uri);
    if (path === null) {
      return null;
    }
    return document.kind === 'componentCss' || document.kind === 'pageCss' ? path : companionCssPath(path);
  }

  /**
   * @param {Map<string, { document: import('../documents/document.js').AvenxDocument, edits: import('vscode-languageserver/node').TextEdit[] }>} edits
   * @param {object[]} [operations] File operations, applied after the text edits.
   * @returns {import('vscode-languageserver/node').WorkspaceEdit}
   */
  _edit(edits, operations = []) {
    if (!this._documentChanges) {
      return { changes: Object.fromEntries([...edits].map(([uri, { edits: list }]) => [uri, list])) };
    }
    return {
      documentChanges: [
        ...[...edits].map(([uri, { document, edits: list }]) => ({
          textDocument: { uri, version: document.version ?? null },
          edits: list,
        })),
        ...operations,
      ],
    };
  }
}

/**
 * @param {Map<string, { document: object, edits: object[] }>} edits
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {import('vscode-languageserver/node').TextEdit} edit
 */
function addEdit(edits, document, edit) {
  if (!edits.has(document.uri)) {
    edits.set(document.uri, { document, edits: [] });
  }
  const list = edits.get(document.uri).edits;
  const same = (other) =>
    other.range.start.line === edit.range.start.line && other.range.start.character === edit.range.start.character;
  if (!list.some(same)) {
    list.push(edit);
  }
}

/**
 * @param {string} message
 * @returns {ResponseError<void>}
 */
const failed = (message) => new ResponseError(LSPErrorCodes.RequestFailed, message);
