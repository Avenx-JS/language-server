/**
 * Formatting as `avenx format` does it: Prettier with avenx-core's Prettier
 * plugin (`avenx-core/tooling/prettierPlugin`), the project's Prettier and
 * configuration, run from the project root.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Config files that are code: loading them runs it. */
const CODE_CONFIG = /\.(?:[cm]?[jt]s)$/;

/**
 * @typedef {object} PrettierInstance
 * @property {typeof import('prettier')} prettier The module.
 * @property {'workspace' | 'bundled'} source Where it came from.
 * @property {string} version Its package version.
 */

/**
 * The project's Prettier 3 if installed and trusted, else the bundled one.
 * Resolved on every call (Node caches the module), so installing Prettier
 * takes effect without a restart.
 * @param {string} root The project root.
 * @param {object} [options]
 * @param {boolean} [options.trusted] False: never load the workspace copy, which runs its code.
 * @returns {Promise<PrettierInstance>}
 */
export async function loadPrettier(root, { trusted = true } = {}) {
  if (trusted) {
    const workspace = resolveWorkspacePrettier(root);
    if (workspace) {
      return {
        prettier: await import(pathToFileURL(workspace.entry).href),
        source: 'workspace',
        version: workspace.version,
      };
    }
  }
  const prettier = await import('prettier');
  return { prettier, source: 'bundled', version: prettier.version };
}

/**
 * @param {string} root
 * @returns {{ entry: string, version: string } | null} Null when missing or older than Prettier 3.
 */
function resolveWorkspacePrettier(root) {
  try {
    const require = createRequire(join(root, 'package.json'));
    const manifest = require.resolve('prettier/package.json');
    const { version } = JSON.parse(readFileSync(manifest, 'utf8'));
    if (Number.parseInt(version, 10) < 3) {
      return null;
    }
    return { entry: join(dirname(manifest), 'index.mjs'), version };
  } catch {
    return null;
  }
}

/**
 * Formats a file's text with Prettier and the Avenx plugin, honouring the
 * project's `.prettierrc` (and `.editorconfig`, as the CLI does) and its
 * `.prettierignore` / `.gitignore`.
 * @param {string} text
 * @param {object} options
 * @param {string} options.filePath Absolute path of the file; selects the parser and config.
 * @param {string} options.root The project root, where `avenx format` runs.
 * @param {typeof import('prettier')} options.prettier
 * @param {object} options.plugin avenx-core's Prettier plugin.
 * @param {boolean} [options.trusted] False: ignore config files that are code.
 * @returns {Promise<string | null>} Null when the file is ignored. Throws what Prettier throws.
 */
export async function formatText(text, { filePath, root, prettier, plugin, trusted = true }) {
  const plugins = [plugin];
  // Pick up edits to .prettierrc. First: getFileInfo reads the config too, and
  // would rethrow a cached failure to load it after the file was fixed.
  prettier.clearConfigCache();
  const info = await prettier.getFileInfo(filePath, {
    ignorePath: [join(root, '.gitignore'), join(root, '.prettierignore')],
    plugins,
  });
  if (info.ignored) {
    return null;
  }
  const configFile = await prettier.resolveConfigFile(filePath);
  const config =
    !trusted && configFile && CODE_CONFIG.test(configFile)
      ? {}
      : ((await prettier.resolveConfig(filePath, { editorconfig: true })) ?? {});
  return prettier.format(text, { ...config, filepath: filePath, plugins });
}

/**
 * Whether Prettier failed because the text does not parse: a syntax error in
 * the file, which diagnostics already report at its position. Prettier throws
 * a `SyntaxError` with a `loc` (`{ start: { line, column } }`, or Babel's
 * `{ line, column }`); PostCSS a `CssSyntaxError` with `line`/`column`.
 * avenx-core's plugin has no error type of its own: its parsers are
 * Prettier's. Errors of the configuration (`YAMLParseError`, `JSONError`, a
 * missing plugin, a config file that is broken code) carry no position and
 * are not syntax errors here.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isSyntaxError(error) {
  if (!error || typeof error !== 'object' || !/^(?:Css)?SyntaxError$/.test(String(error.name))) {
    return false;
  }
  const { loc } = /** @type {any} */ (error);
  return (
    typeof loc?.start?.line === 'number' ||
    typeof loc?.line === 'number' ||
    typeof (/** @type {any} */ (error).line) === 'number'
  );
}

/**
 * The smallest single edit that turns `before` into `after`, as offsets.
 * Never splits a surrogate pair or a CRLF.
 * @param {string} before
 * @param {string} after
 * @returns {{ start: number, end: number, newText: string } | null} Null when they are equal.
 */
export function minimalEdit(before, after) {
  if (before === after) {
    return null;
  }
  const limit = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < limit && before.charCodeAt(prefix) === after.charCodeAt(prefix)) {
    prefix++;
  }
  while (prefix > 0 && (splitsPair(before, prefix) || splitsPair(after, prefix))) {
    prefix--;
  }
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  ) {
    suffix++;
  }
  while (suffix > 0 && (splitsPair(before, before.length - suffix) || splitsPair(after, after.length - suffix))) {
    suffix--;
  }
  return {
    start: prefix,
    end: before.length - suffix,
    newText: after.slice(prefix, after.length - suffix),
  };
}

/**
 * @param {string} text
 * @param {number} offset
 * @returns {boolean} Whether a cut at `offset` splits a surrogate pair or `\r\n`.
 */
function splitsPair(text, offset) {
  const previous = text.charCodeAt(offset - 1);
  const next = text.charCodeAt(offset);
  return (
    (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) || (previous === 13 && next === 10)
  );
}
