import {
  DefinitionRequest,
  DocumentHighlightRequest,
  ImplementationRequest,
  ReferencesRequest,
  TypeDefinitionRequest,
} from 'vscode-languageserver/node';
import { awaitJavaScriptContext, definitionAt } from '../javascript/features.js';
import { Navigator } from '../navigation/navigator.js';

/** File kinds with action bodies and expressions. */
const SOURCE_KINDS = new Set(['component', 'page']);

/**
 * Go to definition, find references and document highlights for the names of
 * a component (state keys, computed values, actions, resources, refs, loop
 * variables), its style blocks and child components; go to implementation
 * from a component tag to the component's stylesheet.
 *
 * In action and resource bodies and expressions, where the Avenx navigator
 * finds nothing, go to definition and go to type definition ask TypeScript
 * (`context.javascript`, #38): names from plain modules and packages
 * (`formatDate`, `utils.formatDate`), opened at their `.js` or `.d.ts`. The
 * Avenx navigator keeps priority, so bridges, components and stylesheets
 * behave as before.
 * @type {import('./index.js').Feature}
 */
export const navigationFeature = {
  name: 'navigation',

  capabilities: () => ({
    definitionProvider: true,
    typeDefinitionProvider: true,
    referencesProvider: true,
    documentHighlightProvider: true,
    implementationProvider: true,
  }),

  register(context) {
    const { documents, projects, regions, cores, styleDefs, positionEncoding, onRequest } = context;
    const navigator = new Navigator({ documents, projects, regions, cores, styleDefs });

    /**
     * TypeScript's answer at the cursor, if it is in JavaScript.
     * @param {'definition' | 'typeDefinition'} kind
     * @param {{ textDocument: { uri: string }, position: import('vscode-languageserver/node').Position }} params
     * @param {{ isCancellationRequested: boolean }} [token]
     */
    const fromTypeScript = async (kind, { textDocument, position }, token) => {
      const document = documents.get(textDocument.uri);
      if (!document || !SOURCE_KINDS.has(document.kind)) {
        return null;
      }
      const map = await regions.regionsOf(document);
      const javascript = await awaitJavaScriptContext(
        context.javascript,
        document,
        document.offsetAt(position),
        map,
        token,
      );
      return javascript ? definitionAt(javascript, { kind, encoding: positionEncoding }) : null;
    };

    onRequest(DefinitionRequest.type, async (params, token) => {
      const avenx = await navigator.definition(params.textDocument.uri, params.position);
      return avenx?.length ? avenx : ((await fromTypeScript('definition', params, token)) ?? avenx);
    });
    onRequest(TypeDefinitionRequest.type, (params, token) => fromTypeScript('typeDefinition', params, token));
    onRequest(ReferencesRequest.type, ({ textDocument, position, context: options }) =>
      navigator.references(textDocument.uri, position, Boolean(options?.includeDeclaration)),
    );
    onRequest(DocumentHighlightRequest.type, ({ textDocument, position }) =>
      navigator.highlights(textDocument.uri, position),
    );
    onRequest(ImplementationRequest.type, ({ textDocument, position }) =>
      navigator.implementation(textDocument.uri, position),
    );
  },
};
