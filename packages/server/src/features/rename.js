import { PrepareRenameRequest, RenameRequest, WillRenameFilesRequest } from 'vscode-languageserver/node';
import { Navigator } from '../navigation/navigator.js';
import { Renamer } from '../navigation/rename.js';

/** Component files whose rename in the explorer changes a registered name. */
const COMPONENT_FILES = { filters: [{ scheme: 'file', pattern: { glob: '**/*.component.js', matches: 'file' } }] };

/**
 * Rename for state keys, computed values, actions, resources, refs, loop
 * variables, style blocks and components (with their files), and tag updates
 * when a component file is renamed in the explorer (`workspace/willRenameFiles`).
 * @type {import('./index.js').Feature}
 */
export const renameFeature = {
  name: 'rename',

  capabilities: ({ clientCapabilities }) => ({
    renameProvider: clientCapabilities.textDocument?.rename?.prepareSupport ? { prepareProvider: true } : true,
    workspace: { fileOperations: { willRename: COMPONENT_FILES } },
  }),

  register({ documents, projects, regions, cores, styleDefs, clientCapabilities, onRequest }) {
    const navigator = new Navigator({ documents, projects, regions, cores, styleDefs });
    const renamer = new Renamer({ navigator, regions, projects, clientCapabilities });
    onRequest(PrepareRenameRequest.type, ({ textDocument, position }) => renamer.prepare(textDocument.uri, position));
    onRequest(RenameRequest.type, ({ textDocument, position, newName }) =>
      renamer.rename(textDocument.uri, position, newName),
    );
    onRequest(WillRenameFilesRequest.type, ({ files }) => renamer.willRenameFiles(files));
  },
};
