import {
  CompletionRequest,
  CompletionResolveRequest,
  DocumentOnTypeFormattingRequest,
} from 'vscode-languageserver/node';
import { gatherCrossFile } from '../completion/components.js';
import { closingTagFor, complete, completeStylesheet } from '../completion/tags.js';
import { cssCompletion } from '../css/features.js';
import { completionAt, javascriptContext, JAVASCRIPT_ITEM, resolveCompletion } from '../javascript/features.js';
import { globalRulesOf } from '../javascript/globals.js';

/** File kinds with declarations and a template. */
const SOURCE_KINDS = new Set(['component', 'page']);

/** Companion stylesheets, made of `<@css>` / `<@global>` sections. */
const STYLESHEET_KINDS = new Set(['componentCss', 'pageCss']);

/**
 * Completion of Avenx tags, their attributes, the component's own symbols in
 * expressions, child components and their props, and the companion
 * stylesheet's blocks after `@css`; in stylesheets, its sections and, after
 * `@` inside a section, the `@def` tokens of the whole project. Closing
 * tags are added when an open tag is finished with `>` (on-type formatting).
 *
 * `<`, `@`, a space (next attribute, block name), `"` (attribute value), `.`
 * (member) and `$` (helper) trigger it. Items have tab stops when the client
 * supports snippets and `avenx.completion.snippets` is on, else plain text.
 *
 * In action and resource bodies and template expressions, TypeScript's
 * completions (`context.javascript`, #37) are merged in: members after `.`,
 * globals and the component's names. An Avenx item wins over TypeScript's of
 * the same name. While TypeScript loads, the Avenx items come alone.
 * `completionItem/resolve` adds TypeScript's type and JSDoc to its items.
 *
 * In stylesheet sections and static `style` attributes, the CSS language
 * service's properties, values and at-rules (`context.css`) follow the Avenx
 * items.
 * @type {import('./index.js').Feature}
 */
export const completionFeature = {
  name: 'completion',

  capabilities: () => ({
    completionProvider: { triggerCharacters: ['<', '@', ' ', '"', '.', '$'], resolveProvider: true },
    documentOnTypeFormattingProvider: { firstTriggerCharacter: '>' },
  }),

  register(context) {
    const { documents, regions, projects, cores, settings, clientCapabilities, onRequest } = context;
    const snippetSupport = Boolean(clientCapabilities.textDocument?.completion?.completionItem?.snippetSupport);

    /**
     * @param {string} uri
     * @returns {Promise<boolean>}
     */
    const snippetsFor = async (uri) => snippetSupport && (await settings.get(uri)).completion.snippets;

    /**
     * The CSS service's completion when `offset` is in CSS, else null.
     * @param {import('../documents/document.js').AvenxDocument} document
     * @param {import('../regions/model.js').RegionMap} map
     * @param {number} offset
     * @param {boolean} snippets
     */
    const cssCompletionAt = async (document, map, offset, snippets) => {
      const css = await context.css?.contextAt(document, map, offset);
      return css ? cssCompletion(css, document, offset, { snippets }) : null;
    };

    /** @param {string} uri */
    const sourceDocument = (uri) => {
      const document = documents.get(uri);
      return document && SOURCE_KINDS.has(document.kind) ? document : null;
    };

    onRequest(CompletionRequest.type, async ({ textDocument, position, context: trigger }, token) => {
      const document = documents.get(textDocument.uri);
      if (document && STYLESHEET_KINDS.has(document.kind)) {
        const project = projects.projectFor(document.uri);
        const [map, snippets, table] = await Promise.all([
          regions.regionsOf(document),
          snippetsFor(document.uri),
          context.styleDefs.tableFor(project, document),
        ]);
        const offset = document.offsetAt(position);
        const items = completeStylesheet({
          document,
          offset,
          regionAt: (at) => map.at(at),
          snippets,
          defs: table.defs,
          root: project?.root ?? null,
        });
        return withCss(items, await cssCompletionAt(document, map, offset, snippets));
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
      const css = await cssCompletionAt(document, map, offset, snippets);
      if (css) {
        return withCss(items, css); // a `style` attribute
      }
      const javascript = javascriptContext(context.javascript, document, offset, map, token);
      if (!javascript) {
        return { isIncomplete: false, items };
      }
      const answer = await completionAt(javascript, {
        rules: await globalRulesOf(core),
        bareHelpers: metadata.bareHelpers,
        snippets,
        triggerCharacter: trigger?.triggerCharacter,
      });
      // TypeScript's member lists are complete, and so is the rest: no re-query per keystroke.
      return { isIncomplete: false, items: mergeItems(items, answer?.items ?? []) };
    });

    onRequest(CompletionResolveRequest.type, async (item, token) => {
      const entry = item.data?.[JAVASCRIPT_ITEM];
      const document = entry && sourceDocument(entry.uri);
      const service = document && context.javascript?.readyServiceFor(document.uri);
      return service ? resolveCompletion(service, document, item, token) : item;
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

/**
 * The Avenx items, then the CSS service's that name something else.
 * @param {import('vscode-languageserver/node').CompletionItem[]} items
 * @param {{ items: import('vscode-languageserver/node').CompletionItem[], isIncomplete: boolean } | null} css
 * @returns {import('vscode-languageserver/node').CompletionList}
 */
function withCss(items, css) {
  return css ? { isIncomplete: css.isIncomplete, items: mergeItems(items, css.items) } : { isIncomplete: false, items };
}

/**
 * The Avenx items, then TypeScript's that name something else: an Avenx item
 * carries the Avenx documentation.
 * @param {import('vscode-languageserver/node').CompletionItem[]} avenx
 * @param {import('vscode-languageserver/node').CompletionItem[]} javascript
 * @returns {import('vscode-languageserver/node').CompletionItem[]}
 */
export function mergeItems(avenx, javascript) {
  const names = new Set(avenx.flatMap((item) => [item.label, item.filterText ?? item.label]));
  return [...avenx, ...javascript.filter((item) => !names.has(item.label))];
}
