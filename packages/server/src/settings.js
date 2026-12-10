import { formatError } from './logger.js';
import { isInside, uriToPath } from './project/paths.js';

/**
 * The `avenx.*` editor settings the server reads, with their defaults (#23).
 * The client answers `workspace/configuration` for the section `avenx`; a
 * missing value or one of the wrong type takes the default.
 *
 * Only the current names are read. Clients resolve renamed settings
 * (`avenx.enableDiagnostics`, `avenx.diagnosticDelay`) themselves.
 * `avenx.coreResolution` is not read here: it decides which avenx-core loads
 * projects, so it comes as `initializationOptions.useWorkspaceAvenxCore` and
 * the client restarts the server when it changes.
 */
export const DEFAULT_SETTINGS = Object.freeze({
  diagnostics: Object.freeze({
    /** All diagnostics of the server. */
    enable: true,
    /** Delay between the last edit and the check, in ms. */
    debounceMs: 150,
    /** Accessibility checks of `findAccessibilityIssues` (#8). */
    accessibility: true,
    /** Component tag casing checks of `findInvalidComponentTags` (#8). */
    componentTagNaming: true,
    /** TypeScript type errors in action bodies and expressions (#39): `off`, `warning` or `error`. */
    typeCheck: 'off',
    /** CSS validation of stylesheet sections and `style` attributes. */
    css: true,
  }),
  completion: Object.freeze({
    /** Completions with tab stops; plain text without. */
    snippets: true,
  }),
  format: Object.freeze({
    /** `textDocument/formatting`. */
    enable: true,
  }),
});

/** Values of `avenx.diagnostics.typeCheck`. */
export const TYPE_CHECK_LEVELS = Object.freeze(['off', 'warning', 'error']);

/** @typedef {'off' | 'warning' | 'error'} TypeCheck */

/**
 * @typedef {object} Settings
 * @property {{ enable: boolean, debounceMs: number, accessibility: boolean, componentTagNaming: boolean, typeCheck: TypeCheck, css: boolean }} diagnostics
 *   `avenx.diagnostics.*`
 * @property {{ snippets: boolean }} completion `avenx.completion.*`
 * @property {{ enable: boolean }} format `avenx.format.*`
 */

/**
 * The editor settings per workspace folder.
 *
 * Read with `workspace/configuration` when the client supports it, else taken
 * from the `settings` of `workspace/didChangeConfiguration`. Values of the
 * wrong type fall back to the default.
 */
export class SettingsStore {
  /**
   * @param {object} options
   * @param {import('vscode-languageserver/node').Connection} [options.connection]
   * @param {import('vscode-languageserver/node').ClientCapabilities} [options.clientCapabilities]
   * @param {import('vscode-languageserver/node').WorkspaceFolder[]} [options.workspaceFolders]
   * @param {import('./logger.js').Logger} [options.logger]
   */
  constructor({ connection, clientCapabilities = {}, workspaceFolders = [], logger } = {}) {
    this._connection = connection;
    this._pull = Boolean(connection && clientCapabilities.workspace?.configuration);
    this._folders = workspaceFolders;
    this._logger = logger;
    /** @type {Map<string, Promise<Settings>>} folder URI (or '') → settings */
    this._cache = new Map();
    /** @type {Map<string, Settings>} folder URI (or '') → the settings last read */
    this._resolved = new Map();
    /** @type {unknown} Settings pushed with didChangeConfiguration. */
    this._pushed = undefined;
    this._listeners = new Set();
  }

  /**
   * The settings that apply to a document.
   * @param {string} [uri]
   * @returns {Promise<Settings>}
   */
  async get(uri) {
    const folder = uri ? this._folderOf(uri) : undefined;
    const key = folder ?? '';
    let settings = this._cache.get(key);
    if (!settings) {
      settings = this._read(folder);
      this._cache.set(key, settings);
      settings.then((resolved) => {
        if (this._cache.get(key) === settings) {
          this._resolved.set(key, resolved);
        }
      });
    }
    return settings;
  }

  /**
   * The settings last read for a document, without waiting: for what must be
   * decided at once (a timer's delay). Starts a read when there is none, and
   * gives the defaults until the first one has finished. After a change the
   * previous values are given until the new ones are read.
   * @param {string} [uri]
   * @returns {Settings}
   */
  peek(uri) {
    const folder = uri ? this._folderOf(uri) : undefined;
    void this.get(uri);
    return this._resolved.get(folder ?? '') ?? DEFAULT_SETTINGS;
  }

  /**
   * Handles `workspace/didChangeConfiguration`: forgets what was read and
   * tells the listeners.
   * @param {unknown} settings The `settings` of the notification.
   */
  changed(settings) {
    this._pushed = isObject(settings) ? settings.avenx : undefined;
    this._cache.clear();
    for (const listener of this._listeners) {
      try {
        listener();
      } catch (error) {
        this._logger?.error(`A settings listener failed: ${formatError(error)}`);
      }
    }
  }

  /** @param {import('vscode-languageserver/node').WorkspaceFolder[]} folders */
  setWorkspaceFolders(folders) {
    this._folders = folders;
    this._cache.clear();
    this._resolved.clear();
  }

  /**
   * @param {() => void} listener
   * @returns {{ dispose: () => void }}
   */
  onDidChange(listener) {
    this._listeners.add(listener);
    return { dispose: () => this._listeners.delete(listener) };
  }

  /**
   * @param {string | undefined} folder
   * @returns {Promise<Settings>}
   */
  async _read(folder) {
    let raw = this._pushed;
    if (this._pull) {
      try {
        raw = await this._connection.workspace.getConfiguration({
          section: 'avenx',
          ...(folder ? { scopeUri: folder } : {}),
        });
      } catch (error) {
        this._logger?.warn(`Could not read the avenx settings: ${formatError(error)}`);
      }
    }
    return resolveSettings(raw);
  }

  /**
   * The deepest workspace folder containing `uri`.
   * @param {string} uri
   * @returns {string | undefined}
   */
  _folderOf(uri) {
    const path = uriToPath(uri);
    if (path === null) {
      return undefined;
    }
    let best;
    let bestLength = -1;
    for (const folder of this._folders) {
      const folderPath = uriToPath(folder.uri);
      if (folderPath !== null && isInside(folderPath, path) && folderPath.length > bestLength) {
        best = folder.uri;
        bestLength = folderPath.length;
      }
    }
    return best;
  }
}

/**
 * Fills in the defaults.
 * @param {unknown} raw The `avenx` section.
 * @returns {Settings}
 */
export function resolveSettings(raw) {
  /**
   * @param {'diagnostics' | 'completion' | 'format'} group
   * @param {string} name
   * @param {(value: unknown) => boolean} valid
   */
  const read = (group, name, valid) => {
    const section = isObject(raw) && isObject(raw[group]) ? raw[group] : {};
    return valid(section[name]) ? section[name] : DEFAULT_SETTINGS[group][name];
  };
  const boolean = (value) => typeof value === 'boolean';
  const delay = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  return {
    diagnostics: {
      enable: read('diagnostics', 'enable', boolean),
      debounceMs: read('diagnostics', 'debounceMs', delay),
      accessibility: read('diagnostics', 'accessibility', boolean),
      componentTagNaming: read('diagnostics', 'componentTagNaming', boolean),
      typeCheck: read('diagnostics', 'typeCheck', (value) => TYPE_CHECK_LEVELS.includes(value)),
      css: read('diagnostics', 'css', boolean),
    },
    completion: { snippets: read('completion', 'snippets', boolean) },
    format: { enable: read('format', 'enable', boolean) },
  };
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
