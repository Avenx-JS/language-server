import {
  SemanticTokensBuilder,
  SemanticTokensDeltaRequest,
  SemanticTokensRangeRequest,
  SemanticTokensRequest,
} from 'vscode-languageserver/node';
import { computeTokens, LEGEND, pushTokens } from '../highlighting/tokens.js';

const TOKENIZED_KINDS = new Set(['component', 'page', 'componentCss', 'pageCss']);

/**
 * Semantic tokens: state keys, computed values, actions, resources, loop
 * variables, component tags, control-flow blocks, style blocks, directives
 * and the `@def` tokens of stylesheets, on top of the TextMate grammar. Full, delta and range requests.
 * @type {import('./index.js').Feature}
 */
export const semanticTokensFeature = {
  name: 'semanticTokens',

  capabilities: () => ({
    semanticTokensProvider: { legend: LEGEND, full: { delta: true }, range: true },
  }),

  register({ documents, projects, regions, cores, styleDefs, onRequest }) {
    /** @type {Map<string, SemanticTokensBuilder>} The last full result per document, for deltas. */
    const builders = new Map();
    documents.onDidClose((document) => builders.delete(document.uri));

    /**
     * @param {string} uri
     * @returns {Promise<{ document: import('../documents/document.js').AvenxDocument, tokens: import('../highlighting/tokens.js').Token[] } | null>}
     */
    const tokensOf = async (uri) => {
      const document = documents.get(uri);
      if (!document || !TOKENIZED_KINDS.has(document.kind)) {
        return null;
      }
      const project = projects.projectFor(uri);
      const core = project?.core ?? (await cores.bundled());
      const stylesheet = document.kind === 'componentCss' || document.kind === 'pageCss';
      const [map, metadata, builtins, table] = await Promise.all([
        regions.regionsOf(document),
        core.languageMetadata(),
        core.builtinComponents(),
        stylesheet ? styleDefs.tableFor(project, document) : null,
      ]);
      const tokens = computeTokens(map, document.kind, {
        lifecycleHooks: metadata.lifecycleHooks,
        builtins: new Set(builtins),
        ...(table ? { defNames: new Set(table.defs.keys()) } : {}),
      });
      return { document, tokens };
    };

    onRequest(SemanticTokensRequest.type, async ({ textDocument }) => {
      const result = await tokensOf(textDocument.uri);
      if (!result) {
        return { data: [] };
      }
      const builder = new SemanticTokensBuilder();
      pushTokens(result.document, result.tokens, builder);
      builders.set(textDocument.uri, builder);
      return builder.build();
    });

    onRequest(SemanticTokensDeltaRequest.type, async ({ textDocument, previousResultId }) => {
      const result = await tokensOf(textDocument.uri);
      if (!result) {
        return { data: [] };
      }
      let builder = builders.get(textDocument.uri);
      if (builder && builder.id === previousResultId) {
        builder.previousResult(previousResultId);
      } else {
        builder = new SemanticTokensBuilder();
        builders.set(textDocument.uri, builder);
      }
      pushTokens(result.document, result.tokens, builder);
      return builder.buildEdits();
    });

    onRequest(SemanticTokensRangeRequest.type, async ({ textDocument, range }) => {
      const result = await tokensOf(textDocument.uri);
      if (!result) {
        return { data: [] };
      }
      const builder = new SemanticTokensBuilder();
      pushTokens(result.document, result.tokens, builder, range);
      return builder.build();
    });
  },
};
