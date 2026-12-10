/**
 * Avenx file kinds, detected from the file name the same way the avenx-core
 * compiler does: by suffix, case-sensitive.
 * @typedef {'component' | 'page' | 'componentCss' | 'pageCss' | 'app' | 'bridge' | 'guard' | 'config' | 'other'} FileKind
 */

/**
 * Suffixes in match order. A component or page is a `.js` file or, as the
 * Vite plugin compiles it, an `.avx` file with the same content.
 */
const SUFFIXES = Object.freeze([
  ['.component.js', 'component'],
  ['.page.js', 'page'],
  ['.component.avx', 'component'],
  ['.page.avx', 'page'],
  ['.component.css', 'componentCss'],
  ['.page.css', 'pageCss'],
  ['.app.js', 'app'],
  ['.bridge.js', 'bridge'],
  ['.guard.js', 'guard'],
]);

/**
 * The file-name suffixes of the Avenx file kinds (all but `config` and
 * `other`), for the server's file watchers.
 * @type {ReadonlyArray<string>}
 */
export const AVENX_SUFFIXES = Object.freeze(SUFFIXES.map(([suffix]) => suffix));

export const CONFIG_FILE_NAME = 'avenx.config.json';

/**
 * The extensions of a component or page file, in the order the compiler picks
 * the file a stylesheet belongs to (`a.component.css` → `a.component.js`, else
 * `a.component.avx`).
 */
export const UNIT_EXTENSIONS = Object.freeze(['.js', '.avx']);

/**
 * The unit suffix a component or page path ends in (`.component.js`,
 * `.page.avx`, …), or null. Like {@link detectFileKind}, a suffix alone is not
 * a unit.
 * @param {string} path A path or file name.
 * @returns {string | null}
 */
export function unitSuffix(path) {
  const match = /\.(?:component|page)\.(?:js|avx)$/.exec(path);
  if (!match) {
    return null;
  }
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  return name.length > match[0].length ? match[0] : null;
}

/**
 * Detects the Avenx file kind from a document URI.
 * Works for any scheme (`file:`, `untitled:`, …); query and fragment are ignored.
 * @param {string} uri
 * @returns {FileKind}
 */
export function detectFileKind(uri) {
  const name = fileName(uri);
  if (name === CONFIG_FILE_NAME) {
    return 'config';
  }
  for (const [suffix, kind] of SUFFIXES) {
    // ".component.js" alone has no base name and is not a component.
    if (name.length > suffix.length && name.endsWith(suffix)) {
      return kind;
    }
  }
  return 'other';
}

/**
 * The last path segment of a URI, percent-decoded.
 * @param {string} uri
 * @returns {string}
 */
function fileName(uri) {
  let path;
  try {
    path = new URL(uri).pathname;
  } catch {
    path = uri.split(/[?#]/)[0];
  }
  const segment = path.slice(path.lastIndexOf('/') + 1);
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
