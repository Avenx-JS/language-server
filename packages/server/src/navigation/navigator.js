/**
 * Definition, references, highlights and implementation across files: a
 * component and its companion stylesheet, every template of the project that
 * uses a component, and the modules a file imports (bridges, guards,
 * components; see `modules.js`).
 */
import { DocumentHighlightKind } from 'vscode-languageserver/node';
import { companionCssPath, componentTags } from '../completion/components.js';
import { Project } from '../project/project.js';
import { pathKey, pathToUri, uriToPath } from '../project/paths.js';
import { exportLocation, resolveImportAt } from './modules.js';
import { LOCAL_KINDS, occurrencesIn, symbolAt } from './symbols.js';

const SOURCE_KINDS = new Set(['component', 'page']);
/** Files whose imports lead somewhere. */
const MODULE_KINDS = new Set(['component', 'page', 'app', 'bridge', 'guard']);
const STYLESHEET_KINDS = new Set(['componentCss', 'pageCss']);

/** The start of a file, where a location for a whole file points. */
const FILE_START = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

/**
 * @typedef {object} SymbolContext
 * @property {import('../documents/document.js').AvenxDocument} document Where the cursor is.
 * @property {import('./symbols.js').NavSymbol} symbol What is at the cursor.
 * @property {import('../project/project.js').Project | undefined} project The project of the document.
 * @property {import('../avenx/adapter.js').AvenxCore} core Its avenx-core.
 * @property {ReadonlyArray<string>} hooks Lifecycle action names.
 */

/** Answers the navigation requests of one server. */
export class Navigator {
  /**
   * @param {object} options
   * @param {import('../documents/store.js').DocumentStore} options.documents
   * @param {import('../project/model.js').ProjectModel} options.projects
   * @param {import('../regions/index.js').RegionIndex} options.regions
   * @param {import('../avenx/adapter.js').AvenxCoreResolver} options.cores
   * @param {import('../styles/defs.js').StyleDefIndex} [options.styleDefs] Without it, a token is only found in its own file.
   */
  constructor({ documents, projects, regions, cores, styleDefs }) {
    this._styleDefs = styleDefs;
    this._documents = documents;
    this._projects = projects;
    this._regions = regions;
    this._cores = cores;
  }

  /**
   * Where the symbol at the cursor is declared: its declaration in this file,
   * the block in the companion stylesheet, the component's file.
   * @param {string} uri
   * @param {import('vscode-languageserver/node').Position} position
   * @returns {Promise<import('vscode-languageserver/node').Location[] | null>}
   */
  async definition(uri, position) {
    const context = await this.symbolContext(uri, position);
    if (!context) {
      return this.moduleDefinition(uri, position);
    }
    const { symbol } = context;
    if (symbol.kind === 'component') {
      const path = await this.componentPath(context);
      return path ? [{ uri: await this.uriOf(path), range: FILE_START }] : null;
    }
    const locations = (await this.occurrences(context)).filter((found) => found.occurrence.declaration).map(toLocation);
    return locations.length ? locations : null;
  }

  /**
   * Every use of the symbol at the cursor, and its declaration when asked.
   * @param {string} uri
   * @param {import('vscode-languageserver/node').Position} position
   * @param {boolean} includeDeclaration
   * @returns {Promise<import('vscode-languageserver/node').Location[] | null>}
   */
  async references(uri, position, includeDeclaration) {
    const context = await this.symbolContext(uri, position);
    if (!context) {
      return null;
    }
    const locations = (await this.occurrences(context))
      .filter((found) => includeDeclaration || !found.occurrence.declaration)
      .map(toLocation);
    if (includeDeclaration && context.symbol.kind === 'component') {
      const path = await this.componentPath(context);
      if (path) {
        locations.unshift({ uri: await this.uriOf(path), range: FILE_START });
      }
    }
    return locations;
  }

  /**
   * The symbol's occurrences in the document at the cursor; declarations are
   * marked as writes.
   * @param {string} uri
   * @param {import('vscode-languageserver/node').Position} position
   * @returns {Promise<import('vscode-languageserver/node').DocumentHighlight[] | null>}
   */
  async highlights(uri, position) {
    const context = await this.symbolContext(uri, position);
    if (!context) {
      return null;
    }
    const { document, symbol, hooks } = context;
    const map = await this._regions.regionsOf(document);
    const local = symbol.kind === 'component' || symbol.kind === 'styleBlock' ? null : DocumentHighlightKind.Read;
    return occurrencesIn(map, document.kind, symbol, hooks).map((occurrence) => ({
      range: document.rangeAt(occurrence.start, occurrence.end),
      kind: occurrence.declaration ? DocumentHighlightKind.Write : (local ?? DocumentHighlightKind.Text),
    }));
  }

  /**
   * From a component tag to the component's stylesheet.
   * @param {string} uri
   * @param {import('vscode-languageserver/node').Position} position
   * @returns {Promise<import('vscode-languageserver/node').Location[] | null>}
   */
  async implementation(uri, position) {
    const context = await this.symbolContext(uri, position);
    if (context?.symbol.kind !== 'component') {
      return null;
    }
    const path = await this.componentPath(context);
    const cssPath = path && companionCssPath(path);
    const css = cssPath && (await this.open(cssPath));
    return css ? [{ uri: css.uri, range: FILE_START }] : null;
  }

  /**
   * Go to definition through an import, in components, pages, `*.app.js`,
   * bridges and guards: from the specifier to the module, from a binding or a
   * use of it to what the module exports, from a bridge member
   * (`session.signedIn`) to its declaration in the bridge.
   * @param {string} uri
   * @param {import('vscode-languageserver/node').Position} position
   * @returns {Promise<import('vscode-languageserver/node').Location[] | null>}
   */
  async moduleDefinition(uri, position) {
    const document = this._documents.get(uri);
    if (!document || !MODULE_KINDS.has(document.kind)) {
      return null;
    }
    const map = SOURCE_KINDS.has(document.kind) ? await this._regions.regionsOf(document) : null;
    const resolved = await resolveImportAt({
      document,
      map,
      offset: document.offsetAt(position),
      open: (path) => this.open(path),
      bridgeParser: () => this.bridgeParser(uri),
    });
    if (!resolved?.target) {
      return null;
    }
    const { reference, target, member } = resolved;
    if (reference.member) {
      return member ? [{ uri: target.uri, range: target.rangeAt(member.start, member.end) }] : null;
    }
    const at = reference.binding ? exportLocation(target.text, reference.binding.imported) : null;
    return [{ uri: target.uri, range: at ? target.rangeAt(at.start, at.end) : FILE_START }];
  }

  /**
   * @param {string} uri
   * @returns {Promise<import('../avenx/adapter.js').BridgeParser | null>} Of the file's project's avenx-core.
   */
  async bridgeParser(uri) {
    const core = this._projects.projectFor(uri)?.core ?? (await this._cores.bundled());
    return (await core.bridgeParser?.()) ?? null;
  }

  // ---- shared with rename ----

  /**
   * The `@def` tokens visible in the context's stylesheet.
   * @param {Pick<SymbolContext, 'project' | 'document'>} context
   * @returns {Promise<import('../styles/defs.js').DefTable | null>} Null without the index.
   */
  async defTable({ project, document }) {
    return this._styleDefs ? this._styleDefs.tableFor(project, document) : null;
  }

  /**
   * @param {string} uri
   * @param {import('vscode-languageserver/node').Position} position
   * @returns {Promise<SymbolContext | null>}
   */
  async symbolContext(uri, position) {
    const document = this._documents.get(uri);
    if (!document || (!SOURCE_KINDS.has(document.kind) && !STYLESHEET_KINDS.has(document.kind))) {
      return null;
    }
    const project = this._projects.projectFor(uri);
    const core = project?.core ?? (await this._cores.bundled());
    const [map, metadata] = await Promise.all([this._regions.regionsOf(document), core.languageMetadata()]);
    const hooks = metadata.lifecycleHooks;
    const symbol = symbolAt(map, document.kind, document.offsetAt(position), hooks);
    return symbol ? { document, symbol, project, core, hooks } : null;
  }

  /**
   * Every occurrence of the symbol: in this file for file-local ones, in the
   * component and its stylesheet for a style block, in every stylesheet of the
   * project for an `@def` token, in every template of the project for a component.
   * @param {SymbolContext} context
   * @returns {Promise<Array<{ document: import('../documents/document.js').AvenxDocument, occurrence: import('./symbols.js').Occurrence }>>}
   */
  async occurrences(context) {
    const { document, symbol, hooks } = context;
    let documents;
    if (LOCAL_KINDS.has(symbol.kind)) {
      documents = [document];
    } else if (symbol.kind === 'def') {
      documents = this._styleDefs
        ? (await this._styleDefs.tableFor(context.project, document)).stylesheets
        : [document];
    } else if (symbol.kind === 'styleBlock') {
      const path = uriToPath(document.uri);
      const jsPath = path === null ? null : STYLESHEET_KINDS.has(document.kind) ? Project.jsPathForCss(path) : path;
      const paths = jsPath ? [jsPath, companionCssPath(jsPath)] : [];
      documents = paths.length ? await Promise.all(paths.map((p) => this.open(p))) : [document];
    } else {
      documents = await this._templates(context);
    }
    const found = [];
    for (const target of documents.filter(Boolean)) {
      const map = await this._regions.regionsOf(target);
      for (const occurrence of occurrencesIn(map, target.kind, symbol, hooks)) {
        found.push({ document: target, occurrence });
      }
    }
    return found;
  }

  /**
   * The component and page files of the project the context belongs to: the
   * registry's, open ones not registered yet, and the current document.
   * @param {SymbolContext} context
   * @returns {Promise<import('../documents/document.js').AvenxDocument[]>}
   */
  async _templates({ document, project }) {
    const own = uriToPath(document.uri);
    if (own === null) {
      return [document]; // untitled: no project to search
    }
    const paths = new Map();
    const add = (path) => path && !paths.has(pathKey(path)) && paths.set(pathKey(path), path);
    add(own);
    if (project) {
      for (const entry of project.registry.all()) {
        add(entry.jsPath);
      }
      for (const open of this._documents.all()) {
        if (SOURCE_KINDS.has(open.kind) && this._projects.projectFor(open.uri) === project) {
          add(uriToPath(open.uri));
        }
      }
    }
    // _open prefers the open document, so the current one is used as edited.
    const documents = await Promise.all([...paths.values()].map((path) => this.open(path)));
    return documents.filter(Boolean);
  }

  /**
   * @param {SymbolContext} context With a component symbol.
   * @returns {Promise<string | null>} The component's file; null for built-ins and unknown tags.
   */
  async componentPath({ project, core, symbol }) {
    const tag = (await componentTags(project, core, this._documents)).find((t) => t.name === symbol.name);
    return tag?.path ?? null;
  }

  /**
   * The open document for a path (whatever URI spelling the client used),
   * else the file on disk.
   * @param {string} path
   * @returns {Promise<import('../documents/document.js').AvenxDocument | null>}
   */
  async open(path) {
    const key = pathKey(path);
    const open = this._documents.all().find((document) => {
      const documentPath = uriToPath(document.uri);
      return documentPath !== null && pathKey(documentPath) === key;
    });
    return open ?? (await this._documents.read(pathToUri(path)));
  }

  /**
   * @param {string} path
   * @returns {Promise<string>} The URI the client knows the file under.
   */
  async uriOf(path) {
    return (await this.open(path))?.uri ?? pathToUri(path);
  }
}

/**
 * @param {{ document: import('../documents/document.js').AvenxDocument, occurrence: import('./symbols.js').Occurrence }} found
 * @returns {import('vscode-languageserver/node').Location}
 */
const toLocation = ({ document, occurrence }) => ({
  uri: document.uri,
  range: document.rangeAt(occurrence.start, occurrence.end),
});
