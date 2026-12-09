import { basename, dirname } from 'node:path';
import {
  DocumentFormattingRequest,
  MessageType,
  NotificationType,
  ShowMessageNotification,
  ShowMessageRequest,
} from 'vscode-languageserver/node';
import { formatText, isSyntaxError, loadPrettier, minimalEdit } from '../formatting/prettier.js';
import { uriToPath } from '../project/paths.js';

const FORMATTED_KINDS = new Set(['component', 'page', 'componentCss', 'pageCss']);

const SHOW_OUTPUT = 'Show Output';

/**
 * `avenx/showOutput`: the user chose "Show Output" on a formatting error
 * message; the client reveals the server's log.
 * @type {NotificationType<void>}
 */
export const ShowOutputNotification = new NotificationType('avenx/showOutput');

/**
 * Document formatting, as `avenx format` does it (Prettier with avenx-core's
 * plugin), so format-on-save works. No range formatting: the plugin's parsers
 * do not support ranges. A file that cannot be formatted gets no edit. A
 * syntax error in it is only logged at debug level, since diagnostics show it
 * already. Any other failure (plugin, Prettier configuration) gets one error
 * message per project and reason, until a format of that project succeeds.
 * With `avenx.format.enable` off, no file is formatted.
 * @type {import('./index.js').Feature}
 */
export const formattingFeature = {
  name: 'formatting',

  capabilities: () => ({ documentFormattingProvider: true }),

  register({
    connection,
    logger,
    clientCapabilities,
    documents,
    projects,
    cores,
    settings,
    initializationOptions,
    onRequest,
  }) {
    const trusted = initializationOptions.useWorkspaceAvenxCore !== false;
    const actions = Boolean(clientCapabilities.window?.showMessage);
    /** The failure last shown per project root, so format on save does not repeat it. */
    const shown = new Map();

    /** @param {string} message */
    const showError = (message) => {
      if (!actions) {
        connection.sendNotification(ShowMessageNotification.type, { type: MessageType.Error, message });
        return;
      }
      // Not awaited: the formatting request is answered without waiting for the user.
      connection
        .sendRequest(ShowMessageRequest.type, { type: MessageType.Error, message, actions: [{ title: SHOW_OUTPUT }] })
        .then((action) => {
          if (action?.title === SHOW_OUTPUT) {
            connection.sendNotification(ShowOutputNotification);
          }
        })
        .catch((error) => logger.debug(`Formatting error message not shown: ${error?.message ?? error}`));
    };

    onRequest(DocumentFormattingRequest.type, async ({ textDocument }) => {
      const document = documents.get(textDocument.uri);
      if (!document || !FORMATTED_KINDS.has(document.kind) || !(await settings.get(document.uri)).format.enable) {
        return null;
      }
      const filePath = uriToPath(document.uri);
      if (!filePath) {
        return null;
      }
      const project = projects.projectFor(document.uri);
      const root = project?.root ?? dirname(filePath);
      const text = document.getText();
      const version = document.version;

      let formatted;
      try {
        const core = project?.core ?? (await cores.bundled());
        const plugin = (await core.prettierPlugin()) ?? (await (await cores.bundled()).prettierPlugin());
        if (!plugin) {
          throw new Error('avenx-core/tooling/prettierPlugin could not be loaded.');
        }
        const { prettier, source, version: prettierVersion } = await loadPrettier(root, { trusted });
        logger.debug(`Formatting ${basename(filePath)} with ${source} Prettier ${prettierVersion}`);
        formatted = await formatText(text, { filePath, root, prettier, plugin, trusted });
      } catch (error) {
        const reason = String(error?.message ?? error).split('\n')[0];
        if (isSyntaxError(error)) {
          // Half-typed code on format on save: the diagnostics show where.
          logger.debug(`Not formatting ${filePath}, it does not parse: ${reason}`);
          return null;
        }
        logger.warn(`Could not format ${filePath}: ${error?.stack ?? reason}`);
        if (shown.get(root) !== reason) {
          shown.set(root, reason);
          showError(`Avenx: could not format ${basename(filePath)}: ${reason}`);
        }
        return null;
      }

      if (formatted !== null) {
        shown.delete(root);
      }
      // The document changed while Prettier ran: an edit would be stale.
      if (formatted === null || documents.get(textDocument.uri)?.version !== version) {
        return null;
      }
      const edit = minimalEdit(text, formatted);
      return edit ? [{ range: document.rangeAt(edit.start, edit.end), newText: edit.newText }] : [];
    });
  },
};
