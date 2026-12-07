/**
 * Finding and loading the `typescript` package the JavaScript service runs on.
 *
 * The server depends on `typescript` itself (the bundled copy). In a trusted
 * workspace it prefers the project's own installation when that has at least
 * the bundled major version, the way avenx-core is resolved (`avenx/adapter.js`).
 * In an untrusted one (`useWorkspaceAvenxCore: false`: VS Code's Restricted
 * Mode or `avenx.coreResolution: bundled`) the workspace copy is never loaded,
 * since loading it runs its code.
 *
 * Locating reads `package.json` files only; {@link loadTypeScript} is the one
 * place that imports TypeScript, and the server calls it on the first
 * JavaScript request, never at startup.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { pathKey } from '../project/paths.js';

/**
 * @typedef {object} TypeScriptLocation
 * @property {string} version From its `package.json`.
 * @property {string} dir The package directory.
 * @property {string} main Its entry file, absolute.
 */

/**
 * @typedef {TypeScriptLocation & { source: 'workspace' | 'bundled' }} LocatedTypeScript
 */

/**
 * The `typescript` package Node would resolve from `fromDir`. Reads its
 * `package.json` only.
 * @param {string} fromDir
 * @returns {TypeScriptLocation | null}
 */
export function resolveTypeScript(fromDir) {
  const lookupPaths = createRequire(join(resolve(fromDir), 'noop.js')).resolve.paths('typescript') ?? [];
  for (const nodeModules of lookupPaths) {
    const dir = join(nodeModules, 'typescript');
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) {
      continue;
    }
    try {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      if (pkg.name === 'typescript' && typeof pkg.version === 'string') {
        return {
          version: pkg.version,
          dir,
          main: join(dir, typeof pkg.main === 'string' ? pkg.main : 'lib/typescript.js'),
        };
      }
    } catch {
      // A broken manifest is not a usable TypeScript; keep looking.
    }
  }
  return null;
}

/**
 * The `typescript` the server depends on.
 * @returns {TypeScriptLocation | null} Null only for a broken server installation.
 */
export function bundledTypeScript() {
  return resolveTypeScript(dirname(fileURLToPath(import.meta.url)));
}

/**
 * The TypeScript the server would use for a project at `root`: the
 * workspace's, when trusted and at least the bundled major version, else the
 * bundled one. Reads `package.json` files only.
 * @param {string} root
 * @param {{ trusted?: boolean, bundled?: TypeScriptLocation | null }} [options]
 * @returns {LocatedTypeScript | null}
 */
export function locateTypeScript(root, { trusted = true, bundled = bundledTypeScript() } = {}) {
  const workspace = trusted ? resolveTypeScript(root) : null;
  if (workspace && (!bundled || pathKey(workspace.dir) !== pathKey(bundled.dir))) {
    const major = semver.coerce(workspace.version)?.major;
    const bundledMajor = bundled ? semver.coerce(bundled.version)?.major : undefined;
    if (major !== undefined && (bundledMajor === undefined || major >= bundledMajor)) {
      return { ...workspace, source: 'workspace' };
    }
  }
  return bundled && { ...bundled, source: 'bundled' };
}

/**
 * Loads (executes) a located TypeScript.
 * @param {TypeScriptLocation} location
 * @returns {typeof import('typescript')}
 * @throws {Error} When it cannot be loaded or is not a TypeScript with a language service.
 */
export function loadTypeScript(location) {
  const ts = createRequire(location.main)(location.main);
  if (typeof ts?.createLanguageService !== 'function' || typeof ts.createDocumentRegistry !== 'function') {
    throw new Error(`${location.main} is not a TypeScript with a language service.`);
  }
  return ts;
}
