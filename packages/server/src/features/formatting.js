import { basename, dirname } from 'node:path';
import { DocumentFormattingRequest, MessageType, ShowMessageNotification } from 'vscode-languageserver/node';
import { formatText, loadPrettier, minimalEdit } from '../formatting/prettier.js';
import { uriToPath } from '../project/paths.js';

const FORMATTED_KINDS = new Set(['component', 'page', 'componentCss', 'pageCss']);

/**
 * Document formatting, as `avenx format` does it (Prettier with avenx-core's
 * plugin), so format-on-save works. No range formatting: the plugin's parsers
 * do not support ranges. A file that cannot be formatted gets a window
 * message and no edit. With `avenx.format.enable` off, no file is formatted.
 * @type {import('./index.js').Feature}
 */
export const formattingFeature = {
  name: 'formatting',

  capabilities: () => ({ documentFormattingProvider: true }),

  register({ connection, logger, documents, projects, cores, settings, initializationOptions, onRequest }) {
    const trusted = initializationOptions.useWorkspaceAvenxCore !== false;

    /** @param {string} message */
    const showError = (message) =>
      connection.sendNotification(ShowMessageNotification.type, { type: MessageType.Error, message });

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
        logger.warn(`Could not format ${filePath}: ${error?.stack ?? reason}`);
        showError(`Avenx: could not format ${basename(filePath)}: ${reason}`);
        return null;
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
