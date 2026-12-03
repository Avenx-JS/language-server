import {
  DefinitionRequest,
  DocumentHighlightRequest,
  ImplementationRequest,
  ReferencesRequest,
} from 'vscode-languageserver/node';
import { Navigator } from '../navigation/navigator.js';

/**
 * Go to definition, find references and document highlights for the names of
 * a component (state keys, computed values, actions, resources, refs, loop
 * variables), its style blocks and child components; go to implementation
 * from a component tag to the component's stylesheet.
 * @type {import('./index.js').Feature}
 */
export const navigationFeature = {
  name: 'navigation',

  capabilities: () => ({
    definitionProvider: true,
    referencesProvider: true,
    documentHighlightProvider: true,
    implementationProvider: true,
  }),

  register({ documents, projects, regions, cores, onRequest }) {
    const navigator = new Navigator({ documents, projects, regions, cores });
    onRequest(DefinitionRequest.type, ({ textDocument, position }) => navigator.definition(textDocument.uri, position));
    onRequest(ReferencesRequest.type, ({ textDocument, position, context }) =>
      navigator.references(textDocument.uri, position, Boolean(context?.includeDeclaration)),
    );
    onRequest(DocumentHighlightRequest.type, ({ textDocument, position }) =>
      navigator.highlights(textDocument.uri, position),
    );
    onRequest(ImplementationRequest.type, ({ textDocument, position }) =>
      navigator.implementation(textDocument.uri, position),
    );
  },
};
