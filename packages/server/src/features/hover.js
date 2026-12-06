import { HoverRequest, MarkupKind } from 'vscode-languageserver/node';
import { componentTags, readText } from '../completion/components.js';
import { computeHover, toPlainText } from '../hover/hover.js';
import { resolveImportAt } from '../navigation/modules.js';

/**
 * @param {import('vscode-languageserver/node').ClientCapabilities} clientCapabilities
 * @returns {boolean} Whether hovers are sent as Markdown: the client's first
 *   known `contentFormat`, Markdown when it names none.
 */
export function prefersMarkdown(clientCapabilities) {
  const formats = clientCapabilities.textDocument?.hover?.contentFormat;
  const known = Array.isArray(formats)
    ? formats.find((format) => format === MarkupKind.Markdown || format === MarkupKind.PlainText)
    : undefined;
  return known !== MarkupKind.PlainText;
}

/**
 * Hover information: tags, blocks, events and directives with their
 * documentation; what declares a name in an expression; child components;
 * `@css` blocks; and the `avenx explain` entry of diagnostic codes.
 * @type {import('./index.js').Feature}
 */
export const hoverFeature = {
  name: 'hover',

  capabilities: () => ({ hoverProvider: true }),

  register(context) {
    const { documents, regions, projects, cores, clientCapabilities, onRequest } = context;
    const markdown = prefersMarkdown(clientCapabilities);

    onRequest(HoverRequest.type, async ({ textDocument, position }) => {
      const document = documents.get(textDocument.uri);
      if (!document) {
        return null;
      }
      const project = projects.projectFor(document.uri);
      const core = project?.core ?? (await cores.bundled());
      const [map, parser, metadata] = await Promise.all([
        regions.regionsOf(document),
        regions.parserFor(document.uri),
        core.languageMetadata(),
      ]);
      const offset = document.offsetAt(position);
      const result = await computeHover({
        document,
        offset,
        map,
        parser,
        metadata,
        root: project?.root ?? null,
        components: () => componentTags(project, core, documents),
        readText: (path) => readText(documents, path),
        explain: (code) => core.explain(code),
        diagnostics: context.diagnostics?.current(document) ?? [],
        resolveImport: () =>
          resolveImportAt({
            document,
            map: document.kind === 'component' || document.kind === 'page' ? map : null,
            offset,
            open: async (path) => {
              const text = await readText(documents, path);
              return text === null ? null : { text };
            },
            bridgeParser: async () => (await core.bridgeParser?.()) ?? null,
          }),
      });
      if (!result) {
        return null;
      }
      return {
        contents: markdown
          ? { kind: MarkupKind.Markdown, value: result.markdown }
          : { kind: MarkupKind.PlainText, value: toPlainText(result.markdown) },
        range: document.rangeAt(result.start, result.end),
      };
    });
  },
};
