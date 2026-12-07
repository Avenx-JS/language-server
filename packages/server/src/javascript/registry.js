/**
 * The JavaScript services of the workspace: one {@link JavaScriptService} per
 * Avenx project, created on the first JavaScript request for one of its files.
 *
 * TypeScript is imported then, not before: a server that never sees such a
 * request never loads it. Each TypeScript installation is loaded once and
 * has one `DocumentRegistry`, shared by the services of all projects that use
 * it, so library files are parsed once.
 *
 * A service holds tens of MB (the libraries' syntax trees and type
 * information), so one whose project has no open document for
 * {@link DEFAULT_IDLE_MS} is disposed; the next request makes a new one. A
 * project that is removed, or whose configuration changes, loses its service
 * at once.
 */
import { formatError } from '../logger.js';
import { pathKey } from '../project/paths.js';
import { ambientDeclarations } from './ambient.js';
import { globalRulesOf } from './globals.js';
import { JavaScriptService } from './service.js';
import { loadTypeScript, locateTypeScript } from './typescript.js';

/** How long a project without open documents keeps its service: 5 minutes. */
export const DEFAULT_IDLE_MS = 5 * 60_000;

/** How long {@link JavaScriptRegistry#readyServiceFor} waits after a service could not be made: 30 seconds. */
export const RETRY_MS = 30_000;

/**
 * What `avenx/status` reports about a project's TypeScript.
 * @typedef {object} TypeScriptStatus
 * @property {string} version From its `package.json`.
 * @property {'workspace' | 'bundled'} source The project's own, or the server's.
 * @property {boolean} loaded Whether it has been loaded (only after a JavaScript request).
 */

/** Hands out the JavaScript service of each project and disposes idle ones. */
export class JavaScriptRegistry {
  /**
   * @param {object} options
   * @param {import('../documents/store.js').DocumentStore} options.documents
   * @param {import('../project/model.js').ProjectModel} options.projects
   * @param {import('../avenx/adapter.js').AvenxCoreResolver} options.cores For the bundled markup parser.
   * @param {import('../logger.js').Logger} [options.logger]
   * @param {boolean} [options.trusted] False (`useWorkspaceAvenxCore: false`): never load the workspace's TypeScript.
   * @param {number} [options.idleMs] See {@link DEFAULT_IDLE_MS}.
   * @param {(location: import('./typescript.js').LocatedTypeScript) => typeof import('typescript')} [options.load]
   *   Loads a TypeScript; replaceable in tests.
   * @param {(location: import('./typescript.js').LocatedTypeScript) => void} [options.onLoad] Called once per TypeScript loaded.
   */
  constructor({
    documents,
    projects,
    cores,
    logger,
    trusted = true,
    idleMs = DEFAULT_IDLE_MS,
    load = loadTypeScript,
    onLoad,
  }) {
    this._documents = documents;
    this._projects = projects;
    this._cores = cores;
    this._logger = logger;
    this._trusted = trusted;
    this._idleMs = idleMs;
    this._load = load;
    this._onLoad = onLoad;
    /** @type {Map<string, { project: object, service: Promise<JavaScriptService>, ready: JavaScriptService | null }>} pathKey(root) → service */
    this._services = new Map();
    /** @type {Map<string, Promise<{ ts: typeof import('typescript'), documentRegistry: object }>>} pathKey(TypeScript dir) → loaded */
    this._typescripts = new Map();
    /** @type {Map<string, ReturnType<typeof setTimeout>>} pathKey(root) → idle timer */
    this._idle = new Map();
    /** @type {WeakMap<object, Promise<string>>} core → ambient declarations */
    this._ambients = new WeakMap();
    /** @type {Map<string, number>} pathKey(root) → when making its service last failed */
    this._failed = new Map();
    this._disposed = false;

    this._subscriptions = [
      documents.onDidOpen((document) => this._cancelIdle(projects.projectFor(document.uri))),
      documents.onDidClose((document) => this._closed(document.uri)),
    ];
    projects.onDidChangeProject(({ project, reason }) => {
      if (reason === 'removed' || reason === 'config') {
        this._drop(project, `project ${reason === 'removed' ? 'removed' : 'configuration changed'}`);
      }
    });
  }

  /**
   * The TypeScript a project uses, without loading it.
   * @param {import('../project/project.js').Project} project
   * @returns {TypeScriptStatus | null} Null when there is none (a broken installation).
   */
  status(project) {
    const location = locateTypeScript(project.root, { trusted: this._trusted });
    if (!location) {
      return null;
    }
    return { version: location.version, source: location.source, loaded: this._typescripts.has(pathKey(location.dir)) };
  }

  /**
   * The service of the project a file belongs to; loads TypeScript on first use.
   * @param {string} uri
   * @returns {Promise<JavaScriptService | null>} Null outside a project.
   */
  async serviceFor(uri) {
    const project = this._projects.projectFor(uri);
    return project ? this.serviceOf(project) : null;
  }

  /**
   * @param {import('../project/project.js').Project} project
   * @returns {Promise<JavaScriptService>}
   */
  async serviceOf(project) {
    if (this._disposed) {
      throw new Error('The JavaScript services were disposed.');
    }
    const key = pathKey(project.root);
    let entry = this._services.get(key);
    if (entry && entry.project !== project) {
      this._drop(entry.project, 'project replaced');
      entry = undefined;
    }
    if (entry) {
      const service = await entry.service.catch(() => null);
      if (service && !service.broken && !service.disposed) {
        return service;
      }
      this._drop(project, service?.broken ? 'TypeScript failed' : 'it could not be created');
    }
    const service = this._create(project);
    const created = { project, service, ready: null };
    this._services.set(key, created);
    service.then(
      (ready) => {
        created.ready = ready;
        this._failed.delete(key);
      },
      () => {
        this._failed.set(key, Date.now());
        if (this._services.get(key) === created) {
          this._services.delete(key);
        }
      },
    );
    this._scheduleIdle(project);
    return service;
  }

  /**
   * The service of a file's project if it is ready, without waiting: while
   * TypeScript loads (or the service is made) this answers null and starts
   * that in the background, so a request can answer without TypeScript
   * instead of stalling. After a failure it waits {@link RETRY_MS} before
   * trying again, instead of on every keystroke.
   * @param {string} uri
   * @returns {JavaScriptService | null}
   */
  readyServiceFor(uri) {
    const project = this._projects.projectFor(uri);
    if (!project || this._disposed) {
      return null;
    }
    const key = pathKey(project.root);
    const entry = this._services.get(key);
    const ready = entry?.project === project ? entry.ready : null;
    if (ready && !ready.broken && !ready.disposed) {
      return ready;
    }
    const failed = this._failed.get(key);
    if (failed === undefined || Date.now() - failed >= RETRY_MS) {
      this.serviceOf(project).catch(() => {});
    }
    return null;
  }

  /** Number of live services, for tests and logs. */
  get size() {
    return this._services.size;
  }

  /** Disposes every service and stops the idle timers. */
  dispose() {
    this._disposed = true;
    for (const subscription of this._subscriptions) {
      subscription.dispose();
    }
    for (const timer of this._idle.values()) {
      clearTimeout(timer);
    }
    this._idle.clear();
    for (const { project } of [...this._services.values()]) {
      this._drop(project, 'server shut down');
    }
  }

  /**
   * @param {import('../project/project.js').Project} project
   * @returns {Promise<JavaScriptService>}
   */
  async _create(project) {
    const { ts, documentRegistry } = await this._typescript(project);
    const [ambient, markupParser] = await Promise.all([
      this._ambient(project.core),
      project.core.markupParser ?? this._cores.bundled().then((core) => core.markupParser),
    ]);
    const service = new JavaScriptService({
      ts,
      documentRegistry,
      project,
      documents: this._documents,
      markupParser,
      ambient,
      logger: this._logger,
    });
    this._logger?.debug(`JavaScript service created for ${project.root}.`);
    return service;
  }

  /**
   * The loaded TypeScript of a project, loading it once per installation.
   * @param {import('../project/project.js').Project} project
   * @returns {Promise<{ ts: typeof import('typescript'), documentRegistry: object }>}
   */
  _typescript(project) {
    const location = locateTypeScript(project.root, { trusted: this._trusted });
    if (!location) {
      return Promise.reject(new Error('No TypeScript found; reinstall avenx-language-server.'));
    }
    const key = pathKey(location.dir);
    let loading = this._typescripts.get(key);
    if (!loading) {
      loading = (async () => {
        const started = performance.now();
        const ts = this._load(location);
        this._logger?.info(
          `Loaded TypeScript ${ts.version ?? location.version} (${location.source}, ${location.dir}) ` +
            `in ${Math.round(performance.now() - started)} ms.`,
        );
        this._onLoad?.(location);
        return { ts, documentRegistry: ts.createDocumentRegistry(ts.sys.useCaseSensitiveFileNames) };
      })();
      loading.catch((error) => {
        this._logger?.error(`Could not load TypeScript from ${location.dir}: ${formatError(error)}`);
        this._typescripts.delete(key);
      });
      this._typescripts.set(key, loading);
    }
    return loading;
  }

  /**
   * The ambient declarations for an avenx-core, generated once per core.
   * @param {import('../avenx/adapter.js').AvenxCore} core
   * @returns {Promise<string>}
   */
  _ambient(core) {
    let ambient = this._ambients.get(core);
    if (!ambient) {
      ambient = Promise.all([
        globalRulesOf(core),
        typeof core.languageMetadata === 'function' ? core.languageMetadata().catch(() => null) : null,
      ]).then(([rules, metadata]) =>
        ambientDeclarations({ allowedGlobals: rules.allowed, bareHelpers: metadata?.bareHelpers ?? [] }),
      );
      this._ambients.set(core, ambient);
    }
    return ambient;
  }

  /**
   * A document closed: its generated file leaves its project's program, and a
   * project without open documents starts its idle timer.
   * @param {string} uri
   */
  _closed(uri) {
    const project = this._projects.projectFor(uri);
    const entry = project && this._services.get(pathKey(project.root));
    entry?.service.then((service) => service.forget(uri)).catch(() => {});
    if (project) {
      this._scheduleIdle(project);
    }
  }

  /**
   * Starts the idle timer of a project that has a service and no open document.
   * @param {import('../project/project.js').Project} project
   */
  _scheduleIdle(project) {
    const key = pathKey(project.root);
    if (this._disposed || !this._services.has(key) || this._hasOpenDocuments(project) || this._idle.has(key)) {
      return;
    }
    const timer = setTimeout(() => {
      this._idle.delete(key);
      if (!this._hasOpenDocuments(project)) {
        this._drop(project, `no open document for ${Math.round(this._idleMs / 1000)} s`);
      }
    }, this._idleMs);
    timer.unref?.();
    this._idle.set(key, timer);
  }

  /** @param {import('../project/project.js').Project | null | undefined} project */
  _cancelIdle(project) {
    const key = project && pathKey(project.root);
    const timer = key && this._idle.get(key);
    if (timer) {
      clearTimeout(timer);
      this._idle.delete(key);
    }
  }

  /**
   * @param {import('../project/project.js').Project} project
   * @returns {boolean}
   */
  _hasOpenDocuments(project) {
    return this._documents.all().some((document) => this._projects.projectFor(document.uri) === project);
  }

  /**
   * Disposes a project's service, if it has one.
   * @param {import('../project/project.js').Project} project
   * @param {string} why For the log.
   */
  _drop(project, why) {
    const key = pathKey(project.root);
    this._cancelIdle(project);
    const entry = this._services.get(key);
    if (!entry) {
      return;
    }
    this._services.delete(key);
    entry.service.then(
      (service) => {
        service.dispose();
        this._logger?.debug(`JavaScript service of ${project.root} disposed: ${why}.`);
      },
      () => {},
    );
  }
}
