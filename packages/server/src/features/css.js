import { ColorPresentationRequest, DocumentColorRequest } from 'vscode-languageserver/node';
import { CssRegistry } from '../css/registry.js';
import { colorPresentations, documentColors } from '../css/features.js';

/**
 * The CSS language service in stylesheets and `style` attributes: provides
 * `context.css` for completion, hover and diagnostics, and answers the color
 * requests itself (swatches and the color picker). The service is loaded on
 * the first CSS request, never here.
 * @type {import('./index.js').Feature}
 */
export const cssFeature = {
  name: 'css',

  capabilities: () => ({ colorProvider: true }),

  register(context) {
    const { documents, regions, projects, onRequest } = context;
    const css = new CssRegistry({ projects });
    context.css = css;

    /**
     * @param {string} uri
     */
    const contextOf = async (uri) => {
      const document = documents.get(uri);
      if (!document) {
        return null;
      }
      const map = await regions.regionsOf(document);
      if (!css.virtualCss(document, map)?.ranges.length) {
        return null; // no CSS: nothing to load
      }
      const cssContext = await css.contextFor(document, map);
      if (!cssContext) {
        return null;
      }
      // Tokens only exist in stylesheets.
      const defs =
        document.kind === 'componentCss' || document.kind === 'pageCss'
          ? (await context.styleDefs.tableFor(projects.projectFor(document.uri), document)).defs
          : new Map();
      return { document, map, cssContext, defs };
    };

    onRequest(DocumentColorRequest.type, async ({ textDocument }) => {
      const found = await contextOf(textDocument.uri);
      return found ? documentColors(found.cssContext, found.document, found.map, found.defs) : [];
    });

    onRequest(ColorPresentationRequest.type, async ({ textDocument, color, range }) => {
      const found = await contextOf(textDocument.uri);
      return found ? colorPresentations(found.cssContext, found.document, found.map, found.defs, color, range) : [];
    });
  },
};
