import { stat } from 'node:fs/promises';
import { basename, dirname, relative, sep } from 'node:path';
import { FileChangeType } from 'vscode-languageserver/node';
import { AvenxCoreResolver, CONFIG_FILE_NAME } from '../avenx/adapter.js';
import { detectFileKind } from '../documents/fileKind.js';
import { formatError } from '../logger.js';
import { isInside, pathKey, uriToPath } from './paths.js';
import { IGNORED_DIR_NAMES, Project, walk } from './project.js';

/**
 * @typedef {object} ProjectChange
 * @property {Project} project The project that changed.
 * @property {'added' | 'config' | 'registry' | 'removed'} reason
 *   `config`: avenx.config.json changed (on disk or in the editor).
 * @property {import('../documents/document.js').AvenxDocument[]} openDocuments
 *   The open documents of the project. On `added` and `config` every one of
 *   them has to be validated again.
 */

/**
 * How long watcher events are collected before they are applied together. A
 * branch switch or `npm install` arrives as many notifications in some
 * clients (one per file); each project then changes once per batch.
 */
export const WATCH_BATCH_MS = 50;

/**
 * File kinds the registry does not track, whose appearing or vanishing still
 * matters to the checks of the whole application.
 */
const UNTRACKED_KINDS = new Set(['app', 'bridge', 'guard']);

/**
 * The projects of all workspace folders.
 *
 * A project is a directory that contains an avenx.config.json; a workspace
 * folder may contain several (monorepo), also nested. A file belongs to the
 * deepest project root above it.
 *
 * All changes go through one queue, so a watcher event never interleaves
 * with a scan. `ready()` resolves once everything queued so far is applied.
 */
export class ProjectModel {
  /**
   * @param {object} options
   * @param {import('../documents/store.js').DocumentStore} options.documents
   * @param {import('../logger.js').Logger} [options.logger]
   * @param {AvenxCoreResolver} [options.cores] Picks the avenx-core of each project.
   * @param {number} [options.watchBatchMs] See {@link WATCH_BATCH_MS}.
   */
  constructor({ documents, logger, cores = new AvenxCoreResolver({ logger }), watchBatchMs = WATCH_BATCH_MS }) {
    this._documents = documents;
    this._logger = logger;
    this._cores = cores;
    this._watchBatchMs = watchBatchMs;
    /** @type {import('vscode-languageserver/node').FileEvent[]} Collected for the next batch. */
    this._pendingEvents = [];
    /** @type {Promise<void> | null} */
    this._pendingBatch = null;
    /** @type {Set<Project> | null} Projects whose registry changed in the batch being applied. */
    this._batchRegistry = null;
    /** @type {Map<string, string>} pathKey → folder path */
    this._folders = new Map();
    /** @type {Map<string, Project>} pathKey(root) → project */
    this._projects = new Map();
    this._queue = Promise.resolve();
    this._listeners = new Set();
    this._deleteListeners = new Set();
    this._createListeners = new Set();
    this._changeListeners = new Set();
  }

  /** @returns {Promise<void>} Resolves when all queued work is done. */
  ready() {
    return this._queue;
  }

  /** @returns {Project[]} Sorted by root. */
  all() {
    return [...this._projects.values()].sort((a, b) => a.root.localeCompare(b.root));
  }

  /**
   * The project a file belongs to: the deepest root above it.
   * @param {string} uri
   * @returns {Project | undefined}
   */
  projectFor(uri) {
    const path = uriToPath(uri);
    return path === null ? undefined : this._projectForPath(path);
  }

  /**
   * @param {(change: ProjectChange) => void} listener
   * @returns {{ dispose: () => void }}
   */
  onDidChangeProject(listener) {
    this._listeners.add(listener);
    return { dispose: () => this._listeners.delete(listener) };
  }

  /**
   * Called with the path of every file or folder deleted inside a workspace
   * folder (watched-file events), before the projects are updated.
   * @param {(path: string) => void} listener
   * @returns {{ dispose: () => void }}
   */
  onDidDeletePath(listener) {
    this._deleteListeners.add(listener);
    return { dispose: () => this._deleteListeners.delete(listener) };
  }

  /**
   * Called with the path of every file or folder created inside a workspace
   * folder (watched-file events), before the projects are updated.
   * @param {(path: string) => void} listener
   * @returns {{ dispose: () => void }}
   */
  onDidCreatePath(listener) {
    this._createListeners.add(listener);
    return { dispose: () => this._createListeners.delete(listener) };
  }

  /**
   * Called with the path of every file whose content changed on disk
   * (watched-file events), whether it is open in the editor or not.
   * @param {(path: string) => void} listener
   * @returns {{ dispose: () => void }}
   */
  onDidChangeFile(listener) {
    this._changeListeners.add(listener);
    return { dispose: () => this._changeListeners.delete(listener) };
  }

  /**
   * Adds workspace folders and discovers their projects.
   * @param {Array<{ uri: string }>} folders
   * @returns {Promise<void>}
   */
  addFolders(folders) {
    return this._enqueue(async () => {
      const added = [];
      for (const { uri } of folders) {
        const path = uriToPath(uri);
        if (path !== null && !this._folders.has(pathKey(path))) {
          this._folders.set(pathKey(path), path);
          added.push(path);
        }
      }
      const configs = [];
      for (const folder of added) {
        await walk(
          folder,
          () => false,
          (path) => basename(path) === CONFIG_FILE_NAME && configs.push(path),
        );
      }
      await this._addProjects(configs);
    });
  }

  /**
   * Removes workspace folders and their projects.
   * @param {Array<{ uri: string }>} folders
   * @returns {Promise<void>}
   */
  removeFolders(folders) {
    return this._enqueue(async () => {
      for (const { uri } of folders) {
        const path = uriToPath(uri);
        if (path === null || !this._folders.delete(pathKey(path))) {
          continue;
        }
        for (const project of this.all()) {
          if (isInside(path, project.root) && !this._inFolder(project.root)) {
            this._removeProject(project);
          }
        }
      }
    });
  }

  /**
   * Applies `workspace/didChangeWatchedFiles` events. A rename arrives as a
   * delete followed by a create. Events are collected for
   * {@link WATCH_BATCH_MS} and applied together; the promise resolves once
   * the batch these events are in is applied.
   * @param {ReadonlyArray<import('vscode-languageserver/node').FileEvent>} changes
   * @returns {Promise<void>}
   */
  handleWatchedFiles(changes) {
    this._pendingEvents.push(...changes);
    // setTimeout(0) waits for the next timer tick, up to ~15 ms on Windows.
    const wait = (resolve) =>
      this._watchBatchMs > 0 ? setTimeout(resolve, this._watchBatchMs) : setImmediate(resolve);
    this._pendingBatch ??= new Promise(wait).then(() => {
      const batch = this._pendingEvents;
      this._pendingEvents = [];
      this._pendingBatch = null;
      return this._enqueue(() => this._applyWatchedFiles(batch));
    });
    return this._pendingBatch;
  }

  /**
   * Re-reads a project's config after its avenx.config.json was edited,
   * opened or closed in the editor (the open text wins over the file).
   * @param {string} uri
   * @returns {Promise<void>}
   */
  configDocumentChanged(uri) {
    const path = uriToPath(uri);
    if (path === null || basename(path) !== CONFIG_FILE_NAME) {
      return this._queue;
    }
    return this._enqueue(async () => {
      const project = this._projects.get(pathKey(dirname(path)));
      if (project) {
        await this._reloadConfig(project);
      }
    });
  }

  // ---- internals: only called from inside the queue ----

  /**
   * One batch of watcher events. Each project's registry change is announced
   * once, after the whole batch; each changed file is passed on once.
   * @param {ReadonlyArray<import('vscode-languageserver/node').FileEvent>} events
   */
  async _applyWatchedFiles(events) {
    /** @type {Map<string, string>} pathKey → path, for the change listeners */
    const changed = new Map();
    this._batchRegistry = new Set();
    try {
      for (const { uri, type } of events) {
        const path = uriToPath(uri);
        // npm install, a build or a branch switch send thousands of events,
        // and not every client applies the watchers' glob patterns: drop what
        // no project looks at before any stat.
        if (path === null || this._ignoredEvent(path)) {
          continue;
        }
        if (basename(path) === CONFIG_FILE_NAME) {
          await this._configEvent(path, type);
          continue;
        }
        const kind = detectFileKind(uri);
        if (type === FileChangeType.Deleted) {
          this._deleted(path);
        } else if (type === FileChangeType.Created) {
          this._notify(this._createListeners, path, 'file creation');
          await this._created(path);
        }
        // Content changes of Avenx files; bridges, guards and app files that
        // appear or vanish (the registry does not track them) as well.
        const relevant = type === FileChangeType.Changed ? kind !== 'other' : UNTRACKED_KINDS.has(kind);
        if (relevant) {
          changed.set(pathKey(path), path);
        } else if (type === FileChangeType.Deleted) {
          changed.delete(pathKey(path));
        }
      }
    } finally {
      const projects = this._batchRegistry;
      this._batchRegistry = null;
      for (const project of projects) {
        if (this._projects.get(pathKey(project.root)) === project) {
          this._emit(project, 'registry');
        }
      }
    }
    for (const path of changed.values()) {
      this._notify(this._changeListeners, path, 'file change');
    }
  }

  /**
   * True for an event no project looks at: outside the workspace folders,
   * below `node_modules` or `.git`, or in a project's output directory
   * (`distDir`). Called for every event, so it compares keys as strings
   * instead of resolving paths again (`_inFolder`, `_belowIgnoredDir`).
   * @param {string} path
   * @returns {boolean}
   */
  _ignoredEvent(path) {
    const key = pathKey(path);
    const below = (dir) => key === dir || key.startsWith(dir.endsWith(sep) ? dir : dir + sep);
    let inFolder = false;
    for (const folder of this._folders.keys()) {
      if (below(folder)) {
        inFolder = true;
        if (
          key
            .slice(folder.length)
            .split(sep)
            .some((segment) => IGNORED_DIR_NAMES.has(segment))
        ) {
          return true;
        }
      }
    }
    if (!inFolder) {
      return true;
    }
    for (const project of this._projects.values()) {
      const dist = pathKey(project.distPath);
      if (dist !== pathKey(project.root) && below(dist)) {
        return true;
      }
    }
    return false;
  }

  /**
   * @param {() => Promise<void>} task
   * @returns {Promise<void>}
   */
  _enqueue(task) {
    this._queue = this._queue.then(task).catch((error) => {
      this._logger?.error(`Updating the project model failed: ${formatError(error)}`);
    });
    return this._queue;
  }

  /**
   * @param {string} path
   * @param {number} type
   */
  async _configEvent(path, type) {
    const project = this._projects.get(pathKey(dirname(path)));
    if (type === FileChangeType.Deleted) {
      if (project) {
        this._removeProject(project);
        await this._rescanAround(project.root);
      }
    } else if (project) {
      await this._reloadConfig(project);
    } else if (!this._ignoredForDiscovery(path)) {
      await this._addProjects([path]);
    }
  }

  /**
   * @param {string[]} configPaths
   */
  async _addProjects(configPaths) {
    const created = [];
    for (const configPath of configPaths) {
      if (this._ignoredForDiscovery(configPath)) {
        continue;
      }
      const project = new Project(configPath, await this._cores.forRoot(dirname(configPath)));
      const document = await this._readConfig(project);
      if (!document) {
        continue;
      }
      this._logger?.info(
        `Avenx project ${project.root} uses avenx-core ${project.core.version} (${project.core.source}).`,
      );
      project.applyConfig(document);
      this._projects.set(pathKey(project.root), project);
      created.push(project);
    }
    if (created.length === 0) {
      return;
    }
    // A new root can take files over from a project above it; rescan those too.
    const affected = new Set(created);
    for (const project of created) {
      for (const other of this._projects.values()) {
        if (isInside(other.root, project.root)) {
          affected.add(other);
        }
      }
    }
    for (const project of affected) {
      await this._scan(project);
    }
    for (const project of affected) {
      this._emit(project, created.includes(project) ? 'added' : 'registry');
    }
  }

  /**
   * @param {Project} project
   */
  _removeProject(project) {
    this._projects.delete(pathKey(project.root));
    project.registry.clear();
    this._emit(project, 'removed');
  }

  /**
   * Rescans the projects above `root`, which may own its files now.
   * @param {string} root
   */
  async _rescanAround(root) {
    for (const project of this._projects.values()) {
      if (isInside(project.root, root)) {
        await this._scan(project);
        this._emit(project, 'registry');
      }
    }
  }

  /**
   * @param {Project} project
   */
  async _reloadConfig(project) {
    const document = await this._readConfig(project);
    if (!document) {
      this._removeProject(project);
      await this._rescanAround(project.root);
      return;
    }
    if (project.applyConfig(document)) {
      await this._scan(project);
    }
    this._emit(project, 'config');
  }

  /**
   * Full rescan of a project, leaving out nested project roots.
   * @param {Project} project
   */
  async _scan(project) {
    const nested = this.all().filter((other) => other !== project && isInside(project.root, other.root));
    await project.scan({ skip: (dir) => nested.some((other) => isInside(other.root, dir)) });
  }

  /**
   * A file or folder was deleted: forget everything at or below it.
   * @param {string} path
   */
  _deleted(path) {
    this._notify(this._deleteListeners, path, 'file deletion');
    for (const project of this.all()) {
      if (isInside(path, project.root)) {
        this._removeProject(project);
      } else if (project.registry.deleteUnder(path)) {
        this._emit(project, 'registry');
      }
    }
  }

  /**
   * A file or folder was created.
   * @param {string} path
   */
  async _created(path) {
    let info;
    try {
      info = await stat(path);
    } catch {
      return; // Already gone again.
    }
    if (info.isDirectory()) {
      const configs = [];
      const sources = [];
      await walk(
        path,
        () => false,
        (file) => (basename(file) === CONFIG_FILE_NAME ? configs : sources).push(file),
      );
      await this._addProjects(configs);
      for (const file of sources) {
        await this._fileCreated(file);
      }
      return;
    }
    await this._fileCreated(path);
  }

  /**
   * @param {string} path
   */
  async _fileCreated(path) {
    const project = this._projectForPath(path);
    if (!project) {
      return;
    }
    const jsForCss = Project.jsPathForCss(path);
    if (jsForCss) {
      if (!project.isIgnored(path) && project.registry.setCss(jsForCss, path)) {
        this._emit(project, 'registry');
      }
      return;
    }
    const found = project.classify(path);
    if (!found || project.registry.entryForPath(path)) {
      return;
    }
    const css = (await isFile(found.cssPath)) ? found.cssPath : null;
    project.registry.set({ name: found.name, kind: found.kind, jsPath: path, cssPath: css });
    this._emit(project, 'registry');
  }

  /**
   * The open document for the config (whatever URI spelling the client
   * used), else the file on disk.
   * @param {Project} project
   * @returns {Promise<import('../documents/document.js').AvenxDocument | null>}
   */
  async _readConfig(project) {
    const key = pathKey(project.configPath);
    const open = this._documents.all().find((d) => {
      const path = uriToPath(d.uri);
      return path !== null && pathKey(path) === key;
    });
    return open ?? (await this._documents.read(project.configUri));
  }

  /**
   * @param {string} path
   * @returns {Project | undefined}
   */
  _projectForPath(path) {
    let best;
    for (const project of this._projects.values()) {
      if (isInside(project.root, path) && (!best || project.root.length > best.root.length)) {
        best = project;
      }
    }
    return best;
  }

  /**
   * @param {string} path
   * @returns {boolean}
   */
  _inFolder(path) {
    for (const folder of this._folders.values()) {
      if (isInside(folder, path)) {
        return true;
      }
    }
    return false;
  }

  /**
   * True when a segment of `path` below its workspace folder is
   * `node_modules` or `.git`.
   * @param {string} path
   * @returns {boolean}
   */
  _belowIgnoredDir(path) {
    for (const folder of this._folders.values()) {
      if (
        isInside(folder, path) &&
        relative(folder, path)
          .split(sep)
          .some((s) => IGNORED_DIR_NAMES.has(s))
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * A config below node_modules / .git, or in another project's output
   * directory, is not a project of its own.
   * @param {string} configPath
   * @returns {boolean}
   */
  _ignoredForDiscovery(configPath) {
    if (!this._inFolder(configPath) || this._belowIgnoredDir(configPath)) {
      return true;
    }
    return [...this._projects.values()].some(
      (project) => isInside(project.distPath, configPath) && pathKey(project.configPath) !== pathKey(configPath),
    );
  }

  /**
   * @param {Set<(path: string) => void>} listeners
   * @param {string} path
   * @param {string} what For the log.
   */
  _notify(listeners, path, what) {
    for (const listener of listeners) {
      try {
        listener(path);
      } catch (error) {
        this._logger?.error(`A ${what} listener failed: ${formatError(error)}`);
      }
    }
  }

  /**
   * @param {Project} project
   * @param {ProjectChange['reason']} reason
   */
  _emit(project, reason) {
    if (reason === 'registry' && this._batchRegistry) {
      this._batchRegistry.add(project); // announced once, after the batch
      return;
    }
    const openDocuments =
      reason === 'removed' ? [] : this._documents.all().filter((document) => this.projectFor(document.uri) === project);
    for (const listener of this._listeners) {
      try {
        listener({ project, reason, openDocuments });
      } catch (error) {
        this._logger?.error(`A project change listener failed: ${formatError(error)}`);
      }
    }
  }
}

/**
 * @param {string} path
 * @returns {Promise<boolean>}
 */
async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
