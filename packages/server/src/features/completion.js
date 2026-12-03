import { CompletionRequest, DocumentOnTypeFormattingRequest } from 'vscode-languageserver/node';
import { gatherCrossFile } from '../completion/components.js';
import { closingTagFor, complete, completeStylesheet } from '../completion/tags.js';

/** File kinds with declarations and a template. */
const SOURCE_KINDS = new Set(['component', 'page']);

/** Companion stylesheets, made of `<@css>` / `<@global>` sections. */
const STYLESHEET_KINDS = new Set(['componentCss', 'pageCss']);

/**
 * Completion of Avenx tags, their attributes, the component's own symbols in
 * expressions, child components and their props, and the companion
 * stylesheet's blocks after `@css`; in stylesheets, its sections. Closing
 * tags are added when an open tag is finished with `>` (on-type formatting).
 *
 * `<`, `@`, a space (next attribute, block name), `"` (attribute value), `.`
 * (member) and `$` (helper) trigger it. Items have tab stops when the client
 * supports snippets and `avenx.completion.snippets` is on, else plain text.
 * @type {import('./index.js').Feature}
 */
export const completionFeature = {
  name: 'completion',

  capabilities: () => ({
    completionProvider: { triggerCharacters: ['<', '@', ' ', '"', '.', '$'] },
    documentOnTypeFormattingProvider: { firstTriggerCharacter: '>' },
  }),

  register({ documents, regions, projects, cores, settings, clientCapabilities, onRequest }) {
    const snippetSupport = Boolean(clientCapabilities.textDocument?.completion?.completionItem?.snippetSupport);

    /**
     * @param {string} uri
     * @returns {Promise<boolean>}
     */
    const snippetsFor = async (uri) => snippetSupport && (await settings.get(uri)).completion.snippets;

    /** @param {string} uri */
    const sourceDocument = (uri) => {
      const document = documents.get(uri);
      return document && SOURCE_KINDS.has(document.kind) ? document : null;
    };

    onRequest(CompletionRequest.type, async ({ textDocument, position }) => {
      const document = documents.get(textDocument.uri);
      if (document && STYLESHEET_KINDS.has(document.kind)) {
        const [map, snippets] = await Promise.all([regions.regionsOf(document), snippetsFor(document.uri)]);
        const items = completeStylesheet({
          document,
          offset: document.offsetAt(position),
          regionAt: (offset) => map.at(offset),
          snippets,
        });
        return { isIncomplete: false, items };
      }
      if (!document || !SOURCE_KINDS.has(document.kind)) {
        return null;
      }
      const project = projects.projectFor(document.uri);
      const core = project?.core ?? (await cores.bundled());
      const [map, parser, metadata, snippets] = await Promise.all([
        regions.regionsOf(document),
        regions.parserFor(document.uri),
        core.languageMetadata(),
        snippetsFor(document.uri),
      ]);
      if (!parser) {
        return null;
      }
      const offset = document.offsetAt(position);
      const crossFile = await gatherCrossFile({ document, offset, map, project, core, documents });
      const items = complete({
        document,
        offset,
        regionAt: (at) => map.at(at),
        regions: map.regions,
        map,
        metadata,
        snippets,
        crossFile,
      });
      return { isIncomplete: false, items };
    });

    onRequest(DocumentOnTypeFormattingRequest.type, async ({ textDocument, position, ch }) => {
      const document = sourceDocument(textDocument.uri);
      if (!document || ch !== '>') {
        return null;
      }
      const map = await regions.regionsOf(document);
      const offset = document.offsetAt(position);
      const closing = closingTagFor(document.text, offset, (at) => map.at(at));
      return closing ? [{ range: document.rangeAt(offset, offset), newText: closing }] : null;
    });
  },
};
