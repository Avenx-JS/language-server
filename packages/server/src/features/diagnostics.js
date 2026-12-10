import {
  DiagnosticRefreshRequest,
  DidSaveTextDocumentNotification,
  DocumentDiagnosticReportKind,
  DocumentDiagnosticRequest,
} from 'vscode-languageserver/node';
import { DiagnosticsService } from '../diagnostics/service.js';

/**
 * @param {import('vscode-languageserver/node').ClientCapabilities} clientCapabilities
 * @returns {boolean} Whether the client pulls diagnostics (`textDocument/diagnostic`).
 */
export function supportsPull(clientCapabilities) {
  return Boolean(clientCapabilities.textDocument?.diagnostic);
}

/** @type {WeakMap<import('./index.js').FeatureContext, DiagnosticsService>} */
const services = new WeakMap();

/**
 * The warnings and errors of `avenx check`, while typing, and the CSS
 * service's validation of stylesheets and `style` attributes. Pushed with
 * `textDocument/publishDiagnostics`, or pulled when the client supports it.
 * @type {import('./index.js').Feature}
 */
export const diagnosticsFeature = {
  name: 'diagnostics',

  capabilities: ({ clientCapabilities }) => ({
    textDocumentSync: { save: { includeText: false } },
    ...(supportsPull(clientCapabilities)
      ? { diagnosticProvider: { identifier: 'avenx', interFileDependencies: true, workspaceDiagnostics: false } }
      : {}),
  }),

  register(context) {
    const { connection, clientCapabilities, documents, projects, settings, logger, onNotification, onRequest } =
      context;
    const pull = supportsPull(clientCapabilities);
    const service = new DiagnosticsService({
      documents,
      projects,
      settings,
      logger,
      // Looked up per check: the javascript feature registers after this one.
      javascript: () => context.javascript,
      // Likewise the css feature.
      css: () => context.css,
      publish: pull ? null : (params) => connection.sendDiagnostics(params),
      refresh:
        pull && clientCapabilities.workspace?.diagnostics?.refreshSupport
          ? () => connection.sendRequest(DiagnosticRefreshRequest.type).catch(() => {})
          : null,
      relatedInformation: Boolean(
        clientCapabilities.textDocument?.publishDiagnostics?.relatedInformation ??
        clientCapabilities.textDocument?.diagnostic?.relatedInformation,
      ),
    });
    services.set(context, service);
    context.diagnostics = service;

    documents.onDidOpen((document) => service.documentOpened(document));
    documents.onDidChange((document) => service.documentChanged(document));
    documents.onDidClose((document) => service.documentClosed(document));
    onNotification(DidSaveTextDocumentNotification.type, ({ textDocument }) => service.documentSaved(textDocument.uri));
    projects.onDidChangeProject((change) => service.projectChanged(change));
    projects.onDidDeletePath((path) => service.pathDeleted(path));
    projects.onDidChangeFile((path) => service.fileChanged(path));

    if (pull) {
      onRequest(DocumentDiagnosticRequest.type, async ({ textDocument }) => ({
        kind: DocumentDiagnosticReportKind.Full,
        items: await service.pull(textDocument.uri),
      }));
    }
  },

  dispose(context) {
    services.get(context)?.dispose();
  },
};
