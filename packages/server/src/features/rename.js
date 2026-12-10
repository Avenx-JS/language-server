import { PrepareRenameRequest, RenameRequest, WillRenameFilesRequest } from 'vscode-languageserver/node';
import { AVENX_SUFFIXES } from '../documents/fileKind.js';
import { Navigator } from '../navigation/navigator.js';
import { Renamer } from '../navigation/rename.js';

/**
 * `.component` of `.component.js`, per extension: the globs of the Avenx file
 * kinds, from the suffixes the server detects them by.
 * @param {string} extension
 * @returns {string}
 */
const kindsWith = (extension) =>
  AVENX_SUFFIXES.filter((suffix) => suffix.endsWith(extension))
    .map((suffix) => suffix.slice(1, -extension.length))
    .join(',');

/** Avenx files and folders, whose rename in the explorer the server follows. */
export const RENAMED_FILES = {
  filters: [
    { scheme: 'file', pattern: { glob: `**/*.{${kindsWith('.js')}}.js`, matches: 'file' } },
    { scheme: 'file', pattern: { glob: `**/*.{${kindsWith('.avx')}}.avx`, matches: 'file' } },
    { scheme: 'file', pattern: { glob: `**/*.{${kindsWith('.css')}}.css`, matches: 'file' } },
    { scheme: 'file', pattern: { glob: '**/', matches: 'folder' } },
  ],
};

/**
 * Rename for state keys, computed values, actions, resources, refs, loop
 * variables, style blocks, `@def` tokens and components (with their files).
 * When Avenx files or folders are renamed or moved in the explorer
 * (`workspace/willRenameFiles`): the relative imports into and out of them,
 * the tags of a component that registers another name, and the stylesheet of
 * a component or page renamed alone.
 * @type {import('./index.js').Feature}
 */
export const renameFeature = {
  name: 'rename',

  capabilities: ({ clientCapabilities }) => ({
    renameProvider: clientCapabilities.textDocument?.rename?.prepareSupport ? { prepareProvider: true } : true,
    workspace: { fileOperations: { willRename: RENAMED_FILES } },
  }),

  register({ documents, projects, regions, cores, styleDefs, clientCapabilities, onRequest }) {
    const navigator = new Navigator({ documents, projects, regions, cores, styleDefs });
    const renamer = new Renamer({ navigator, regions, projects, documents, clientCapabilities });
    onRequest(PrepareRenameRequest.type, ({ textDocument, position }) => renamer.prepare(textDocument.uri, position));
    onRequest(RenameRequest.type, ({ textDocument, position, newName }) =>
      renamer.rename(textDocument.uri, position, newName),
    );
    onRequest(WillRenameFilesRequest.type, ({ files }) => renamer.willRenameFiles(files));
  },
};
