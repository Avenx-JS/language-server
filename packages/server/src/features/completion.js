import { CompletionRequest, DocumentOnTypeFormattingRequest } from 'vscode-languageserver/node';
import { closingTagFor, complete } from '../completion/tags.js';

/** File kinds with declarations and a template. */
const SOURCE_KINDS = new Set(['component', 'page']);

/**
 * Completion of Avenx tags, their attributes and the component's own symbols
 * in expressions, and closing tags added when an open tag is finished with
 * `>` (on-type formatting).
 *
 * `<`, `@`, a space (next attribute), `"` (attribute value), `.` (member) and
 * `$` (helper) trigger it.
 * @type {import('./index.js').Feature}
 */
export const completionFeature = {
  name: 'completion',

  capabilities: () => ({
    completionProvider: { triggerCharacters: ['<', '@', ' ', '"', '.', '$'] },
    documentOnTypeFormattingProvider: { firstTriggerCharacter: '>' },
  }),

  register({ documents, regions, projects, cores, clientCapabilities, onRequest }) {
    const snippets = Boolean(clientCapabilities.textDocument?.completion?.completionItem?.snippetSupport);

    /** @param {string} uri */
    const sourceDocument = (uri) => {
      const document = documents.get(uri);
      return document && SOURCE_KINDS.has(document.kind) ? document : null;
    };

    onRequest(CompletionRequest.type, async ({ textDocument, position }) => {
      const document = sourceDocument(textDocument.uri);
      if (!document) {
        return null;
      }
      const core = projects.projectFor(document.uri)?.core ?? (await cores.bundled());
      const [map, parser, metadata] = await Promise.all([
        regions.regionsOf(document),
        regions.parserFor(document.uri),
        core.languageMetadata(),
      ]);
      if (!parser) {
        return null;
      }
      const items = complete({
        document,
        offset: document.offsetAt(position),
        regionAt: (offset) => map.at(offset),
        regions: map.regions,
        map,
        metadata,
        snippets,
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
