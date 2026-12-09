import {
  DocumentSymbolRequest,
  FoldingRangeRequest,
  SelectionRangeRequest,
  SymbolKind,
  WorkspaceSymbolRequest,
} from 'vscode-languageserver/node';
import { Navigator } from '../navigation/navigator.js';
import { documentSymbols, flattenSymbols, foldingRanges, selectionRange } from '../outline/outline.js';
import { displayFile } from '../styles/defs.js';

/** Most workspace symbols returned for one query. */
const WORKSPACE_SYMBOL_LIMIT = 500;

const OUTLINED_KINDS = new Set(['component', 'page', 'componentCss', 'pageCss']);

/**
 * True when `query` matches `name` as a case-insensitive subsequence, as
 * editors filter symbol lists (`uc` matches `UserCard`).
 * @param {string} name
 * @param {string} query
 * @returns {boolean}
 */
export function matchesQuery(name, query) {
  let at = 0;
  const lower = name.toLowerCase();
  for (const char of query.toLowerCase()) {
    at = lower.indexOf(char, at) + 1;
    if (at === 0) {
      return false;
    }
  }
  return true;
}

/**
 * The outline of components, pages and stylesheets, workspace symbols
 * (components, pages, actions, `@def` tokens), folding ranges and expand-selection.
 * @type {import('./index.js').Feature}
 */
export const outlineFeature = {
  name: 'outline',

  capabilities: () => ({
    documentSymbolProvider: true,
    workspaceSymbolProvider: true,
    foldingRangeProvider: true,
    selectionRangeProvider: true,
  }),

  register({ documents, projects, regions, cores, styleDefs, clientCapabilities, onRequest }) {
    const hierarchical = Boolean(clientCapabilities.textDocument?.documentSymbol?.hierarchicalDocumentSymbolSupport);
    const foldingLimit = clientCapabilities.textDocument?.foldingRange?.rangeLimit;
    const navigator = new Navigator({ documents, projects, regions, cores, styleDefs });

    /** @param {string} uri */
    const outlined = (uri) => {
      const document = documents.get(uri);
      return document && OUTLINED_KINDS.has(document.kind) ? document : null;
    };

    onRequest(DocumentSymbolRequest.type, async ({ textDocument }) => {
      const document = outlined(textDocument.uri);
      if (!document) {
        return null;
      }
      const core = projects.projectFor(document.uri)?.core ?? (await cores.bundled());
      const [map, metadata] = await Promise.all([regions.regionsOf(document), core.languageMetadata()]);
      const symbols = documentSymbols(document, map, metadata.lifecycleHooks);
      return hierarchical ? symbols : flattenSymbols(document.uri, symbols);
    });

    onRequest(FoldingRangeRequest.type, async ({ textDocument }) => {
      const document = outlined(textDocument.uri);
      if (!document) {
        return null;
      }
      const ranges = foldingRanges(document, await regions.regionsOf(document));
      return typeof foldingLimit === 'number' ? ranges.slice(0, foldingLimit) : ranges;
    });

    onRequest(SelectionRangeRequest.type, async ({ textDocument, positions }) => {
      const document = documents.get(textDocument.uri);
      if (!document) {
        return null;
      }
      const map = await regions.regionsOf(document);
      return positions.map((position) => selectionRange(document, map, document.offsetAt(position)));
    });

    onRequest(WorkspaceSymbolRequest.type, async ({ query }) => {
      const symbols = [];
      const start = { line: 0, character: 0 };
      for (const project of projects.all()) {
        const hooks = (await project.core.languageMetadata()).lifecycleHooks;
        for (const entry of project.registry.all()) {
          if (symbols.length >= WORKSPACE_SYMBOL_LIMIT) {
            return symbols;
          }
          const document = await navigator.open(entry.jsPath);
          const uri = document?.uri ?? entry.jsUri;
          if (matchesQuery(entry.name, query)) {
            symbols.push({
              name: entry.name,
              kind: entry.kind === 'page' ? SymbolKind.Module : SymbolKind.Class,
              containerName: entry.kind,
              location: { uri, range: { start, end: start } },
            });
          }
          if (!document) {
            continue;
          }
          for (const symbol of documentSymbols(document, await regions.regionsOf(document), hooks)) {
            if (
              (symbol.kind === SymbolKind.Method || symbol.kind === SymbolKind.Event) &&
              matchesQuery(symbol.name, query)
            ) {
              symbols.push({
                name: symbol.name,
                kind: SymbolKind.Method,
                containerName: entry.name,
                location: { uri, range: symbol.selectionRange },
              });
            }
          }
        }
        for (const [name, declarations] of (await styleDefs.table(project)).defs) {
          if (!matchesQuery(`@${name}`, query)) {
            continue;
          }
          for (const def of declarations) {
            symbols.push({
              name: `@${name}`,
              kind: SymbolKind.Constant,
              containerName: displayFile(def.document, project.root),
              location: { uri: def.document.uri, range: def.document.rangeAt(def.start, def.end) },
            });
          }
        }
      }
      return symbols.slice(0, WORKSPACE_SYMBOL_LIMIT);
    });
  },
};
