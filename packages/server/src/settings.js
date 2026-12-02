import { formatError } from './logger.js';
import { isInside, uriToPath } from './project/paths.js';

/**
 * The `avenx.*` editor settings the server reads, with their defaults. The
 * full list is #23; the client answers `workspace/configuration` for the
 * section `avenx`.
 */
export const DEFAULT_SETTINGS = Object.freeze({
  diagnostics: Object.freeze({
    /** Accessibility checks of `findAccessibilityIssues` (#9). */
    accessibility: true,
    /** Component tag casing checks of `findInvalidComponentTags` (#9). */
    componentTagNaming: true,
  }),
});

/**
 * @typedef {{ diagnostics: { accessibility: boolean, componentTagNaming: boolean } }} Settings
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
    }
    return settings;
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
  const diagnostics = isObject(raw) && isObject(raw.diagnostics) ? raw.diagnostics : {};
  const flag = (name) =>
    typeof diagnostics[name] === 'boolean' ? diagnostics[name] : DEFAULT_SETTINGS.diagnostics[name];
  return {
    diagnostics: {
      accessibility: flag('accessibility'),
      componentTagNaming: flag('componentTagNaming'),
    },
  };
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
