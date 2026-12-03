import { NotificationType, RequestType } from 'vscode-languageserver/node';
import { pathToUri } from '../project/paths.js';
import { SERVER_NAME } from '../server.js';
import { version } from '../version.js';

/**
 * @typedef {object} ProjectStatus
 * @property {string} rootUri The folder of the project's avenx.config.json.
 * @property {{ version: string, source: 'workspace' | 'bundled', supported: boolean, uri: string }} avenxCore
 *   The avenx-core the project is analysed with; `uri` is its folder.
 */

/**
 * @typedef {object} ServerStatus
 * @property {{ name: string, version: string }} server This server.
 * @property {ProjectStatus[]} projects Every project of the workspace.
 * @property {ProjectStatus | null} [project] The project of the `uri` asked about, if any.
 */

/**
 * `avenx/status`: the server and the avenx-core each project uses, for a
 * client's status bar (instead of parsing log lines). With a `uri`, also the
 * project of that file.
 * @type {RequestType<{ uri?: string }, ServerStatus, void>}
 */
export const StatusRequest = new RequestType('avenx/status');

/**
 * `avenx/statusChanged`: sent when projects appear, disappear or change
 * their configuration; ask `avenx/status` again.
 * @type {NotificationType<void>}
 */
export const StatusChangedNotification = new NotificationType('avenx/statusChanged');

/**
 * @param {import('../project/project.js').Project} project
 * @returns {ProjectStatus}
 */
function projectStatus(project) {
  const { core } = project;
  return {
    rootUri: project.rootUri,
    avenxCore: { version: core.version, source: core.source, supported: core.supported, uri: pathToUri(core.dir) },
  };
}

/**
 * The server's status for clients: `avenx/status` and `avenx/statusChanged`.
 * @type {import('./index.js').Feature}
 */
export const statusFeature = {
  name: 'status',

  register({ connection, projects, onRequest }) {
    onRequest(StatusRequest, ({ uri } = {}) => {
      const project = uri ? projects.projectFor(uri) : undefined;
      return {
        server: { name: SERVER_NAME, version },
        projects: projects.all().map(projectStatus),
        ...(uri ? { project: project ? projectStatus(project) : null } : {}),
      };
    });

    projects.onDidChangeProject(({ reason }) => {
      if (reason !== 'registry') {
        connection.sendNotification(StatusChangedNotification);
      }
    });
  },
};
