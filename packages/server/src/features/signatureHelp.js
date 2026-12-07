import { SignatureHelpRequest } from 'vscode-languageserver/node';
import { javascriptContext, signatureHelpAt } from '../javascript/features.js';

/**
 * Signature help in action and resource bodies and template expressions: the
 * parameters of the function being called (`Math.max(`, an action, a bridge
 * function), from TypeScript (`context.javascript`, #37). `(` and `,` open or
 * update it, `)` closes or moves it to an outer call. While TypeScript loads,
 * there is none.
 * @type {import('./index.js').Feature}
 */
export const signatureHelpFeature = {
  name: 'signatureHelp',

  capabilities: () => ({
    signatureHelpProvider: { triggerCharacters: ['(', ','], retriggerCharacters: [')'] },
  }),

  register(context) {
    const { documents, regions, onRequest } = context;

    onRequest(SignatureHelpRequest.type, async ({ textDocument, position, context: trigger }, token) => {
      const document = documents.get(textDocument.uri);
      if (!document || (document.kind !== 'component' && document.kind !== 'page')) {
        return null;
      }
      const map = await regions.regionsOf(document);
      const javascript = javascriptContext(context.javascript, document, document.offsetAt(position), map, token);
      if (!javascript) {
        return null;
      }
      return signatureHelpAt(javascript, {
        triggerCharacter: trigger?.triggerCharacter,
        isRetrigger: trigger?.isRetrigger ?? false,
      });
    });
  },
};
