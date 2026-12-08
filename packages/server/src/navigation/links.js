/**
 * The file references of an Avenx file, for document links
 * (`textDocument/documentLink`): relative import specifiers, asset URLs in
 * templates and stylesheets, and the path settings of `avenx.config.json`.
 *
 * Everything here only finds references in the text; whether a reference
 * names a file that exists is decided by the caller.
 */
import { getNodeValue, parseTree } from 'jsonc-parser';

/**
 * @typedef {object} LinkCandidate
 * @property {number} start Offset of the reference's first character (inside quotes).
 * @property {number} end Past its last one.
 * @property {'module' | 'asset' | 'file' | 'directory'} kind module: an import specifier;
 *   asset: a URL in markup or CSS; file / directory: a path setting of `avenx.config.json`.
 * @property {string} reference As written; the decoded string for a JSON value.
 */

/** Template attributes whose value is a URL (`srcset`: a list of them). */
const URL_ATTRIBUTES = new Set(['src', 'href', 'srcset']);

/**
 * The path settings of `avenx.config.json` and what they name. The schema
 * (`avenx.config.schema.json`) is generated from avenx-core, so they are
 * listed here instead of being marked there.
 * @type {ReadonlyArray<{ path: string[], kind: 'file' | 'directory' }>}
 */
export const CONFIG_PATHS = Object.freeze([
  { path: ['srcDir'], kind: 'directory' },
  { path: ['distDir'], kind: 'directory' },
  { path: ['templatesDir'], kind: 'directory' },
  { path: ['server', 'cert'], kind: 'file' },
  { path: ['server', 'key'], kind: 'file' },
]);

/** `url(x)`, `url('x')`, `url("x")`; group 2 the quoted value, 3 the unquoted one. */
const CSS_URL = /\burl\(\s*(?:(['"])([^'"\n]*)\1|([^'"()\s]*))\s*\)/dgi;

/**
 * The relative specifiers of import statements (`'./x.js'`, `'../x'`).
 * Package specifiers (`'avenx-core/runtime'`) are left out.
 * @param {ReadonlyArray<import('./modules.js').ImportStatement>} statements
 * @returns {LinkCandidate[]}
 */
export function importLinks(statements) {
  return statements
    .filter((statement) => /^\.{1,2}(\/|$)/.test(statement.specifier))
    .map((statement) => ({
      start: statement.specifierStart,
      end: statement.specifierEnd,
      kind: 'module',
      reference: statement.specifier,
    }));
}

/**
 * URLs in a component's or page's template: the values of `src`, `href` and
 * `srcset`, and `url(…)` in `style` attributes. Values with an expression
 * (`{{ dynamicSrc }}`) are skipped.
 * @param {string} text
 * @param {import('../regions/model.js').RegionMap} map
 * @returns {LinkCandidate[]}
 */
export function markupLinks(text, map) {
  const dynamic = new Set(
    map
      .all()
      .filter((region) => region.type === 'expression' && region.attribute)
      .map((region) => region.attribute),
  );
  const links = [];
  for (const element of map.elements) {
    for (const attribute of element.attributes) {
      if (attribute.valueStart === -1 || dynamic.has(attribute)) {
        continue;
      }
      const name = attribute.name.toLowerCase();
      const value = text.slice(attribute.valueStart, attribute.valueEnd);
      if (value.includes('{{')) {
        continue;
      }
      if (name === 'srcset') {
        links.push(...srcsetLinks(value, attribute.valueStart));
      } else if (URL_ATTRIBUTES.has(name)) {
        const trimmed = value.trim();
        if (trimmed) {
          const start = attribute.valueStart + value.indexOf(trimmed);
          links.push({ start, end: start + trimmed.length, kind: 'asset', reference: trimmed });
        }
      } else if (name === 'style') {
        links.push(...cssUrlLinks(text, attribute.valueStart, attribute.valueEnd));
      }
    }
  }
  return links.sort((a, b) => a.start - b.start);
}

/**
 * The image URLs of a `srcset` value (`a.png 1x, b.png 2x`).
 * @param {string} value
 * @param {number} offset Of the value in the text.
 * @returns {LinkCandidate[]}
 */
function srcsetLinks(value, offset) {
  const links = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /[\s,]/.test(value[i])) i++;
    const start = i;
    while (i < value.length && !/\s/.test(value[i])) i++;
    let end = i;
    const trailingComma = value[end - 1] === ',';
    while (end > start && value[end - 1] === ',') end--;
    if (end > start) {
      links.push({ start: offset + start, end: offset + end, kind: 'asset', reference: value.slice(start, end) });
    }
    if (!trailingComma) {
      // Skip the descriptors (`2x`, `480w`) up to the next candidate.
      while (i < value.length && value[i] !== ',') i++;
    }
  }
  return links;
}

/**
 * `url(…)` references in the CSS of a stylesheet's `<@css>` / `<@global>`
 * blocks.
 * @param {string} text
 * @param {import('../regions/model.js').RegionMap} map Of a `.component.css` / `.page.css`.
 * @returns {LinkCandidate[]}
 */
export function stylesheetLinks(text, map) {
  return map.regions
    .filter((region) => region.body)
    .flatMap((region) => cssUrlLinks(text, region.body.start, region.body.end));
}

/**
 * `url(…)` references in a range of CSS, comments skipped.
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @returns {LinkCandidate[]}
 */
export function cssUrlLinks(text, from, to) {
  const css = text.slice(from, to).replace(/\/\*[\s\S]*?(?:\*\/|$)/g, (comment) => ' '.repeat(comment.length));
  const links = [];
  for (const match of css.matchAll(CSS_URL)) {
    const group = match[2] !== undefined ? 2 : 3;
    const [start, end] = match.indices[group];
    if (end > start) {
      links.push({ start: from + start, end: from + end, kind: 'asset', reference: match[group] });
    }
  }
  return links;
}

/**
 * The path settings of an `avenx.config.json` ({@link CONFIG_PATHS}) that are
 * non-empty strings.
 * @param {string} text
 * @returns {LinkCandidate[]}
 */
export function configLinks(text) {
  const root = parseTree(text, [], { allowTrailingComma: true, disallowComments: false });
  if (root?.type !== 'object') {
    return [];
  }
  const links = [];
  for (const { path, kind } of CONFIG_PATHS) {
    const node = propertyValue(root, path);
    if (node?.type === 'string' && node.length > 2) {
      const reference = getNodeValue(node);
      if (reference.trim()) {
        links.push({ start: node.offset + 1, end: node.offset + node.length - 1, kind, reference });
      }
    }
  }
  return links.sort((a, b) => a.start - b.start);
}

/**
 * The value node of a property path; with a key given twice, the last one,
 * as `JSON.parse` reads it.
 * @param {import('jsonc-parser').Node} node
 * @param {string[]} path
 * @returns {import('jsonc-parser').Node | undefined}
 */
function propertyValue(node, path) {
  let current = node;
  for (const key of path) {
    if (current?.type !== 'object') {
      return undefined;
    }
    current = current.children?.findLast((property) => property.children?.[0]?.value === key)?.children?.[1];
  }
  return current;
}

/**
 * True for a URL that names a file relative to the document: no scheme
 * (`http:`, `data:`, `mailto:`), not protocol- or root-relative (`//cdn…`,
 * `/logo.svg`), not a fragment or query alone, no template expression.
 * @param {string} url
 * @returns {boolean}
 */
export function isRelativeUrl(url) {
  return (
    url !== '' && !/^[A-Za-z][\w+.-]*:/.test(url) && !/^[/\\#?]/.test(url) && !url.includes('{{') && !url.includes('${')
  );
}

/**
 * The file path of a relative URL: without query and fragment, percent-decoded.
 * @param {string} url
 * @returns {string | null} Null when nothing is left.
 */
export function urlPath(url) {
  const path = url.replace(/[?#].*$/s, '');
  if (!path) {
    return null;
  }
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
