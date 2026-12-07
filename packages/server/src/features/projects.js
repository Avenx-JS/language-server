import {
  DiagnosticSeverity,
  DidChangeWatchedFilesNotification,
  DidChangeWorkspaceFoldersNotification,
  WatchKind,
} from 'vscode-languageserver/node';
import { AVENX_SUFFIXES, CONFIG_FILE_NAME } from '../documents/fileKind.js';

/**
 * A glob for every Avenx file kind of `fileKind.js` (any name ending in
 * `.component.js`, `.page.js`, …), built from its suffixes, so the watchers
 * and the file kinds cannot drift apart.
 */
export const AVENX_FILES_GLOB = `**/*{${AVENX_SUFFIXES.join(',')}}`;

/**
 * File watchers registered with the client.
 *
 * - The project model needs files and folders appearing and disappearing. A
 *   renamed or deleted folder arrives as one event for the folder (VS Code
 *   reports no events for what was inside), and LSP has no pattern that
 *   matches folders only, so this pattern stays "everything": narrowing it
 *   to `.js` and `.css` files would lose renamed folders. What lies below `node_modules`,
 *   `.git` or a project's `distDir` is dropped by the model before any work,
 *   also for clients that send events their patterns do not match.
 * - Content changes of every Avenx file kind go to diagnostics: a component's
 *   stylesheet (#9), and bridges, guards and app files, which the check of
 *   the whole application reads.
 */
export const WATCHERS = [
  { globPattern: `**/${CONFIG_FILE_NAME}` },
  { globPattern: '**/*', kind: WatchKind.Create | WatchKind.Delete },
  { globPattern: AVENX_FILES_GLOB, kind: WatchKind.Change },
];

/**
 * The project model: discovers projects in the workspace folders, keeps their
 * registries current and publishes avenx.config.json problems.
 * @type {import('./index.js').Feature}
 */
export const projectsFeature = {
  name: 'projects',

  capabilities: () => ({
    workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
  }),

  register({ connection, documents, projects, onNotification }) {
    onNotification(DidChangeWatchedFilesNotification.type, ({ changes }) => projects.handleWatchedFiles(changes));
    onNotification(DidChangeWorkspaceFoldersNotification.type, async ({ event }) => {
      await projects.removeFolders(event.removed);
      await projects.addFolders(event.added);
    });

    // The open text of avenx.config.json wins over the file on disk.
    const configEdited = (document) => {
      if (document.kind === 'config') {
        projects.configDocumentChanged(document.uri);
      }
    };
    documents.onDidOpen(configEdited);
    documents.onDidChange(configEdited);
    documents.onDidClose(configEdited);

    projects.onDidChangeProject(({ project, reason }) => {
      if (reason === 'removed') {
        connection.sendDiagnostics({ uri: project.configUri, diagnostics: [] });
      } else if (reason === 'added' || reason === 'config') {
        connection.sendDiagnostics(configDiagnostics(project));
      }
    });
  },

  async initialized({ connection, clientCapabilities, logger, projects, workspaceFolders }) {
    if (clientCapabilities.workspace?.didChangeWatchedFiles?.dynamicRegistration) {
      await connection.client.register(DidChangeWatchedFilesNotification.type, { watchers: WATCHERS });
    } else {
      logger.info(
        'The client cannot register file watchers; new or deleted components are seen only if it sends file events itself.',
      );
    }
    await projects.addFolders(workspaceFolders);
    logger.info(`Found ${projects.all().length} Avenx project(s).`);
  },
};

/**
 * @param {import('../project/project.js').Project} project
 * @returns {import('vscode-languageserver/node').PublishDiagnosticsParams}
 */
export function configDiagnostics(project) {
  const document = project.configDocument;
  return {
    uri: project.configUri,
    ...(document?.version != null ? { version: document.version } : {}),
    diagnostics: project.problems.map((problem) => ({
      range: document.rangeAt(problem.start, problem.end),
      severity: problem.severity === 'warning' ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
      source: 'avenx',
      code: problem.code,
      message: problem.message,
    })),
  };
}
