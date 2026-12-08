import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { DocumentLinkRequest } from 'vscode-languageserver/node';
import { importsOf, moduleCandidates } from '../navigation/modules.js';
import { configLinks, importLinks, isRelativeUrl, markupLinks, stylesheetLinks, urlPath } from '../navigation/links.js';
import { pathToUri, uriToPath } from '../project/paths.js';

/** Kinds whose whole text is a JavaScript module. */
const MODULE_KINDS = new Set(['app', 'bridge', 'guard']);

/**
 * The file references of a document, found in its text.
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {import('../regions/index.js').RegionIndex} regions
 * @returns {Promise<import('../navigation/links.js').LinkCandidate[]>}
 */
async function candidatesOf(document, regions) {
  switch (document.kind) {
    case 'component':
    case 'page': {
      const map = await regions.regionsOf(document);
      return [...importLinks(importsOf(document, map)), ...markupLinks(document.text, map)];
    }
    case 'componentCss':
    case 'pageCss':
      return stylesheetLinks(document.text, await regions.regionsOf(document));
    case 'config':
      return configLinks(document.text);
    default:
      return MODULE_KINDS.has(document.kind) ? importLinks(importsOf(document, null)) : [];
  }
}

/**
 * The paths a reference may name, in the order they are tried, with what each must be.
 * @param {import('../navigation/links.js').LinkCandidate} candidate
 * @param {string} fromPath The document's file.
 * @returns {{ path: string, kind: 'file' | 'directory' }[]}
 */
function targetsOf(candidate, fromPath) {
  const { kind, reference } = candidate;
  if (kind === 'module') {
    return moduleCandidates(fromPath, reference).map((path) => ({ path, kind: 'file' }));
  }
  if (kind === 'asset') {
    const path = isRelativeUrl(reference) ? urlPath(reference) : null;
    return path ? [{ path: resolve(dirname(fromPath), path), kind: 'file' }] : [];
  }
  // A config path: relative to the project root (the config's folder), or absolute.
  return [{ path: isAbsolute(reference) ? reference : resolve(dirname(fromPath), reference), kind }];
}

/**
 * The document links of a document: every reference whose target exists.
 * @param {object} options
 * @param {import('../documents/document.js').AvenxDocument} options.document
 * @param {import('../regions/index.js').RegionIndex} options.regions
 * @param {import('../documents/store.js').DocumentStore} options.documents
 * @param {string | null} options.root Paths in tooltips are relative to it; the document's folder when null.
 * @param {boolean} options.tooltips Whether the client shows `tooltip`.
 * @returns {Promise<import('vscode-languageserver/node').DocumentLink[]>}
 */
export async function computeDocumentLinks({ document, regions, documents, root, tooltips }) {
  const fromPath = uriToPath(document.uri);
  if (fromPath === null) {
    return [];
  }
  const stats = new Map();
  const stat = (path) => {
    if (!stats.has(path)) stats.set(path, documents.stat(path));
    return stats.get(path);
  };

  const links = [];
  for (const candidate of await candidatesOf(document, regions)) {
    for (const target of targetsOf(candidate, fromPath)) {
      if ((await stat(target.path)) !== target.kind) {
        continue;
      }
      const link = {
        range: document.rangeAt(candidate.start, candidate.end),
        target: documents.openUriOf(target.path) ?? pathToUri(target.path),
      };
      if (tooltips) {
        const shown = relative(root ?? dirname(fromPath), target.path)
          .split(sep)
          .join('/');
        link.tooltip = `Open ${shown || '.'}`;
      }
      links.push(link);
      break;
    }
  }
  return links;
}

/**
 * Clickable file references (`textDocument/documentLink`): relative imports,
 * asset URLs in templates and stylesheets (`src`, `href`, `srcset`,
 * `url(…)`) and the path settings of `avenx.config.json`. A reference is
 * linked only when its target exists.
 *
 * Links are cached per document version until something changes which
 * targets exist or how they are shown: a file or folder created or deleted
 * (watched-file events), a document opened or closed (an open document counts
 * as existing), or a project added, removed or reconfigured (tooltip root,
 * markup parser). LSP has no refresh request for document links, so the
 * editor sees the new links the next time it asks (an edit, switching back to
 * the file).
 * @type {import('./index.js').Feature}
 */
export const documentLinksFeature = {
  name: 'documentLinks',

  capabilities: () => ({ documentLinkProvider: { resolveProvider: false } }),

  register({ documents, regions, projects, clientCapabilities, onRequest }) {
    const tooltips = Boolean(clientCapabilities?.textDocument?.documentLink?.tooltipSupport);
    /** @type {WeakMap<import('../documents/document.js').AvenxDocument, { generation: number, links: Promise<import('vscode-languageserver/node').DocumentLink[]> }>} */
    const cache = new WeakMap();
    let generation = 0;
    const invalidate = () => {
      generation++;
    };
    documents.onDidOpen(invalidate);
    documents.onDidClose(invalidate);
    projects?.onDidCreatePath?.(invalidate);
    projects?.onDidDeletePath?.(invalidate);
    projects?.onDidChangeProject?.(invalidate);

    onRequest(DocumentLinkRequest.type, async ({ textDocument }) => {
      const document = documents.get(textDocument.uri);
      if (!document) {
        return null;
      }
      const cached = cache.get(document);
      if (cached?.generation === generation) {
        return cached.links;
      }
      const root = projects?.projectFor(document.uri)?.root ?? null;
      const entry = { generation, links: computeDocumentLinks({ document, regions, documents, root, tooltips }) };
      // A failed computation is not kept: the next request tries again.
      entry.links.catch(() => cache.get(document) === entry && cache.delete(document));
      cache.set(document, entry);
      return entry.links;
    });
  },
};
