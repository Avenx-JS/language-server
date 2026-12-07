/**
 * The TypeScript language service of one Avenx project (#36, follow-up 3 of
 * the JavaScript spike #20).
 *
 * TypeScript sees each component or page as its generated JavaScript file
 * (`virtualFile.js`, #35) under a synthetic name next to the real one:
 * `src/components/counter/counter.component.js.__ax.js`. Its `import` lines
 * therefore resolve relative to the real component, so bridges and helpers
 * are found on disk. Everything else (imported modules, the TypeScript
 * libraries) is read from disk.
 *
 * Only `lib.es2023` is loaded, no DOM and no Node, plus the ambient file of
 * `ambient.js`. The features that use the service (completion, hover,
 * signature help: #37–#39) call it through {@link JavaScriptService#request}.
 */
import { LSPErrorCodes, ResponseError } from 'vscode-languageserver/node';
import { detectFileKind } from '../documents/fileKind.js';
import { pathToUri, uriToPath } from '../project/paths.js';
import { getVirtualFile } from './virtualFile.js';

/** Appended to a component's path to name its generated file. */
export const VIRTUAL_SUFFIX = '.__ax.js';

/** The kinds of file that have a generated file. */
const COMPONENT_KINDS = new Set(['component', 'page']);

/**
 * @typedef {object} RequestContext What a request runs with.
 * @property {typeof import('typescript')} ts The loaded TypeScript.
 * @property {import('typescript').LanguageService} languageService The project's language service.
 * @property {string} fileName The generated file's name, for the language service.
 * @property {import('./virtualFile.js').VirtualFile} file The generated file, with its offset map.
 * @property {import('../documents/document.js').AvenxDocument} document The component text it was generated from.
 */

/**
 * @param {typeof import('typescript')} ts
 * @returns {import('typescript').CompilerOptions} What the virtual files are compiled with.
 */
export function compilerOptions(ts) {
  return {
    allowJs: true,
    checkJs: true,
    // Explicit: TypeScript 6 turns `strict` on by default. Avenx state is loosely typed
    // (`null` until loaded, `[]` filled later), and implicit `any` is the rule here.
    strict: false,
    noImplicitAny: false,
    noEmit: true,
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2023.d.ts'],
    types: [],
  };
}

/** One project's TypeScript language service over its components' generated files. */
export class JavaScriptService {
  /**
   * @param {object} options
   * @param {typeof import('typescript')} options.ts
   * @param {import('typescript').DocumentRegistry} options.documentRegistry Shared by all services of this TypeScript.
   * @param {import('../project/project.js').Project} options.project
   * @param {import('../documents/store.js').DocumentStore} options.documents
   * @param {import('../avenx/adapter.js').MarkupParser | null} options.markupParser For the region model.
   * @param {string} options.ambient The ambient declarations, see `ambient.js`.
   * @param {import('../logger.js').Logger} [options.logger]
   */
  constructor({ ts, documentRegistry, project, documents, markupParser, ambient, logger }) {
    this.ts = ts;
    this.project = project;
    this._documents = documents;
    this._markupParser = markupParser;
    this._logger = logger;
    this._options = compilerOptions(ts);
    this._ambientName = `${project.root}/__ax_ambient.d.ts`.replace(/\\/g, '/');
    this._ambient = ambient;
    /** @type {Map<string, import('../documents/document.js').AvenxDocument>} Generated file name → closed component read from disk. */
    this._disk = new Map();
    /** @type {Set<string>} Generated files of the program: those of open components and those asked about. */
    this._roots = new Set();
    /** @type {Map<string, string>} Generated file name → the component's URI, as the client spells it. */
    this._uris = new Map();
    /** @type {WeakMap<object, number>} Snapshot → version number, for components read from disk. */
    this._snapshotVersions = new WeakMap();
    this._nextVersion = 1;
    /** @type {{ isCancellationRequested(): boolean } | null} The token of the running request. */
    this._token = null;
    /** Set when TypeScript threw something unexpected; the registry then makes a new service. */
    this.broken = false;
    this.disposed = false;
    this.languageService = ts.createLanguageService(this._host(), documentRegistry);
  }

  /** The ambient declaration file's name in the program; not a file on disk. */
  get ambientFileName() {
    return this._ambientName;
  }

  /**
   * The generated file's name for a component path.
   * @param {string} path
   * @returns {string}
   */
  static fileNameOf(path) {
    return `${path.replace(/\\/g, '/')}${VIRTUAL_SUFFIX}`;
  }

  /**
   * Runs a request against the language service, on the current text of the
   * component at `uri`. The LSP cancellation token reaches TypeScript, which
   * stops at its next check; that and every other error reach the request's
   * guard (`guard.js`), which answers with an LSP error. An unexpected error
   * marks the service broken, so the next request gets a new one.
   * @template T
   * @param {string} uri A component or page of this project.
   * @param {string} name What is asked, for the log.
   * @param {{ isCancellationRequested: boolean } | null | undefined} token The LSP cancellation token.
   * @param {(context: RequestContext) => T} run
   * @returns {Promise<T | null>} Null for a file that has no generated file.
   */
  async request(uri, name, token, run) {
    if (this.disposed) {
      throw new Error('The JavaScript service was disposed.');
    }
    const path = uriToPath(uri);
    if (path === null || !COMPONENT_KINDS.has(detectFileKind(uri))) {
      return null;
    }
    const fileName = JavaScriptService.fileNameOf(path);
    if (!this._documents.get(uri)) {
      const document = await this._documents.read(uri);
      if (!document) {
        return null;
      }
      this._disk.set(fileName, document);
    }
    this._roots.add(fileName);
    this._uris.set(fileName, uri);
    const document = this._componentDocument(fileName);
    const file = getVirtualFile(document, this._markupParser);
    const started = performance.now();
    this._token = { isCancellationRequested: () => Boolean(token?.isCancellationRequested) };
    try {
      return run({ ts: this.ts, languageService: this.languageService, fileName, file, document });
    } catch (error) {
      if (error instanceof this.ts.OperationCanceledException) {
        throw new ResponseError(LSPErrorCodes.RequestCancelled, `"${name}" was cancelled.`);
      }
      this.broken = true;
      throw error;
    } finally {
      this._token = null;
      this._logger?.debug(`TypeScript ${name} for ${path} in ${(performance.now() - started).toFixed(1)} ms.`);
    }
  }

  /**
   * A component was closed: its generated file leaves the program.
   * @param {string} uri
   */
  forget(uri) {
    const path = uriToPath(uri);
    if (path !== null) {
      const fileName = JavaScriptService.fileNameOf(path);
      this._roots.delete(fileName);
      this._disk.delete(fileName);
      this._uris.delete(fileName);
    }
  }

  /** Releases the language service and what it holds in the shared registry. */
  dispose() {
    if (!this.disposed) {
      this.disposed = true;
      this.languageService.dispose();
      this._roots.clear();
      this._disk.clear();
      this._uris.clear();
    }
  }

  /**
   * @param {string} fileName A generated file's name.
   * @returns {import('../documents/document.js').AvenxDocument | null} The open component, else the one read from disk.
   */
  _componentDocument(fileName) {
    const uri = this._uris.get(fileName) ?? pathToUri(fileName.slice(0, -VIRTUAL_SUFFIX.length));
    return this._documents.get(uri) ?? this._disk.get(fileName) ?? null;
  }

  /** @returns {import('typescript').LanguageServiceHost} */
  _host() {
    const { ts } = this;
    const sys = ts.sys;
    const isVirtual = (name) => name.endsWith(VIRTUAL_SUFFIX);
    const virtualText = (name) => {
      const document = this._componentDocument(name);
      return document ? getVirtualFile(document, this._markupParser).text : undefined;
    };
    return {
      getCompilationSettings: () => this._options,
      getScriptFileNames: () => [this._ambientName, ...this._roots],
      getScriptVersion: (name) => {
        if (name === this._ambientName) return '1';
        if (isVirtual(name)) {
          const document = this._componentDocument(name);
          if (!document) return '0';
          if (document.version !== null) return `open:${document.version}`;
          if (!this._snapshotVersions.has(document)) this._snapshotVersions.set(document, this._nextVersion++);
          return `disk:${this._snapshotVersions.get(document)}`;
        }
        // Files TypeScript reads itself: imported modules, the libraries.
        return String(sys.getModifiedTime?.(name)?.getTime() ?? 0);
      },
      getScriptSnapshot: (name) => {
        const text =
          name === this._ambientName ? this._ambient : isVirtual(name) ? virtualText(name) : sys.readFile(name);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => this.project.root,
      getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
      fileExists: (name) =>
        name === this._ambientName || (isVirtual(name) ? this._componentDocument(name) !== null : sys.fileExists(name)),
      readFile: (name) =>
        name === this._ambientName ? this._ambient : isVirtual(name) ? virtualText(name) : sys.readFile(name),
      readDirectory: sys.readDirectory,
      directoryExists: sys.directoryExists,
      getDirectories: sys.getDirectories,
      realpath: sys.realpath,
      useCaseSensitiveFileNames: () => sys.useCaseSensitiveFileNames,
      getCancellationToken: () => ({ isCancellationRequested: () => this._token?.isCancellationRequested() ?? false }),
    };
  }
}
