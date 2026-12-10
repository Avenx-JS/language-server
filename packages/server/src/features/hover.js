import { HoverRequest, MarkupKind } from 'vscode-languageserver/node';
import { componentTags, readText } from '../completion/components.js';
import { cssHover } from '../css/features.js';
import { computeHover, toPlainText } from '../hover/hover.js';
import { javascriptContext, quickInfoAt, quickInfoMarkdown } from '../javascript/features.js';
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
 *
 * In action and resource bodies and template expressions, TypeScript's quick
 * info (`context.javascript`, #37): a name the Avenx hover knows nothing about
 * gets its type and JSDoc; a state key, computed value or action keeps the
 * Avenx hover, with its inferred type appended.
 *
 * In stylesheet sections and static `style` attributes, the CSS language
 * service's documentation of properties, values and at-rules (`context.css`)
 * where there is no Avenx hover.
 * @type {import('./index.js').Feature}
 */
export const hoverFeature = {
  name: 'hover',

  capabilities: () => ({ hoverProvider: true }),

  register(context) {
    const { documents, regions, projects, cores, clientCapabilities, onRequest } = context;
    const markdown = prefersMarkdown(clientCapabilities);

    onRequest(HoverRequest.type, async ({ textDocument, position }, token) => {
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
        defs: () => context.styleDefs.tableFor(project, document),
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
      // In stylesheet sections and `style` attributes, the CSS service's documentation where Avenx has none.
      const css = result ? null : await context.css?.contextAt(document, map, offset);
      const hover = css
        ? cssHover(css, document, offset)
        : await withJavaScript(result, javascriptContext(context.javascript, document, offset, map, token));
      if (!hover) {
        return null;
      }
      return {
        contents: markdown
          ? { kind: MarkupKind.Markdown, value: hover.markdown }
          : { kind: MarkupKind.PlainText, value: toPlainText(hover.markdown) },
        range: document.rangeAt(hover.start, hover.end),
      };
    });
  },
};

/**
 * The Avenx hover with TypeScript's quick info: the quick info alone where
 * there is no Avenx hover; the Avenx hover plus the type where both describe
 * the same name.
 * @param {{ markdown: string, start: number, end: number } | null} avenx
 * @param {import('../javascript/features.js').JavaScriptContext | null} javascript
 * @returns {Promise<{ markdown: string, start: number, end: number } | null>}
 */
async function withJavaScript(avenx, javascript) {
  const info = javascript ? await quickInfoAt(javascript) : null;
  if (!info) {
    return avenx;
  }
  if (!avenx) {
    return { markdown: quickInfoMarkdown(info), start: info.start, end: info.end };
  }
  if (info.start < avenx.start || info.end > avenx.end) {
    return avenx; // about something else, e.g. the tag around the name
  }
  // `let count: number` → `count: number`; nothing when the Avenx hover says that already.
  const type = info.signature.replace(/^(?:\([\w ]+\)|let|const|var|function)\s+/, '');
  // TypeScript writes `{ id: number; name: string; }` over lines, avenx-core `{ id: number; name: string }`.
  const normal = (text) => text.replace(/\s+/g, ' ').replace(/;\s*}/g, ' }');
  return normal(avenx.markdown).includes(normal(type))
    ? avenx
    : { ...avenx, markdown: `${avenx.markdown}\n\n${quickInfoMarkdown({ signature: type })}` };
}
