// The avenx-core internals the adapter imports by file path (#5): every file
// of AVENX_CORE_INTERNALS exists in the avenx-core under test and exports the
// names the server uses. A rename upstream then fails here with the file and
// the name, not somewhere deep in a feature test. Runs against the bundled
// avenx-core and, with AVENX_JS_DIR set, against an avenx-js checkout
// (nightly against main, see .github/workflows/compat-nightly.yml):
//
//   AVENX_JS_DIR=../avenx-js npx vitest run internals
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AVENX_CORE_INTERNALS, bundledAvenxCore, loadActionParser } from '../../src/avenx/adapter.js';

const AVENX_JS_DIR = process.env.AVENX_JS_DIR && resolve(process.env.AVENX_JS_DIR);

/**
 * What is wrong with one internal in the avenx-core at `dir`, as messages
 * naming the file and the export; empty when nothing is.
 * @param {string} dir
 * @param {import('../../src/avenx/adapter.js').AvenxCoreInternal} internal
 * @returns {Promise<string[]>}
 */
async function problemsOf(dir, { path, names }) {
  const file = join(dir, ...path.split('/'));
  if (!existsSync(file)) {
    return [`${path} no longer exists`];
  }
  if (names.length === 0) {
    try {
      JSON.parse(readFileSync(file, 'utf8'));
      return [];
    } catch (error) {
      return [`${path} is no longer JSON: ${error.message}`];
    }
  }
  let module;
  try {
    module = await import(pathToFileURL(file).href);
  } catch (error) {
    return [`${path} cannot be imported: ${error.message}`];
  }
  return names
    .filter((name) => name.split('.').reduce((value, key) => value?.[key], module) === undefined)
    .map((name) =>
      name.includes('.')
        ? `${path} no longer exports ${name.split('.')[0]} with the member ${name.split('.').slice(1).join('.')}`
        : `${path} no longer exports ${name}`,
    );
}

const cores = [
  // Bundled: 1.0.0-rc.1 today, which lacks what came after it (`since`).
  { name: 'the bundled avenx-core', dir: bundledAvenxCore().dir, main: false },
  ...(AVENX_JS_DIR ? [{ name: 'avenx-js (AVENX_JS_DIR)', dir: AVENX_JS_DIR, main: true }] : []),
];

describe.each(cores)('avenx-core internals in $name', ({ dir, main }) => {
  const label = ({ path, names, since }) =>
    `${path}${names.length ? `: ${names.join(', ')}` : ''}${since ? ' (main)' : ''}`;
  const cases = AVENX_CORE_INTERNALS.map((internal) => [label(internal), internal]);

  it.each(cases)(
    '%s',
    async (_, internal) => {
      if (internal.since && !main) {
        return; // Newer than this avenx-core; the server falls back without it.
      }
      const problems = await problemsOf(dir, internal);
      // The message carries the problems, so a one-line report names them too.
      expect(problems, problems.join('; ')).toEqual([]);
    },
    60000,
  );

  it('has a parser for action bodies', async () => {
    // avenx-core's own on main; in 1.0.0-rc.1 the acorn it depends on,
    // resolved from its package directory (not a file inside the package).
    const parser = await loadActionParser(dir);
    expect(parser, 'neither lib/compiler/parser/js/parser.js nor acorn').not.toBeNull();
    if (main) {
      expect(parser.name).toBe('avenx-core');
    }
    expect(parser.parse('count = 1;')).toBeNull();
    expect(parser.parse('count = ;')).toMatchObject({ pos: expect.any(Number) });
  });
});

describe('AVENX_CORE_INTERNALS', () => {
  it('lists each file and name once, with forward slashes and a name each', () => {
    const seen = new Set();
    for (const { path, names } of AVENX_CORE_INTERNALS) {
      expect(path).toMatch(/^[\w./-]+$/);
      expect(path).not.toMatch(/^\/|\\/);
      for (const name of names.length ? names : ['(file)']) {
        const key = `${path}|${name}`;
        expect(seen.has(key), key).toBe(false);
        seen.add(key);
      }
    }
  });

  it('reports a renamed export with the file and the name', async () => {
    const internal = AVENX_CORE_INTERNALS.find(({ path }) => path === 'lib/compiler/parser/tokenizer.js');
    expect(await problemsOf(bundledAvenxCore().dir, { ...internal, names: ['scanTagz', 'scanTags'] })).toEqual([
      'lib/compiler/parser/tokenizer.js no longer exports scanTagz',
    ]);
    expect(await problemsOf(bundledAvenxCore().dir, { path: 'lib/gone.js', names: ['x'] })).toEqual([
      'lib/gone.js no longer exists',
    ]);
    expect(
      await problemsOf(bundledAvenxCore().dir, { path: 'lib/core/runtime/AvenxLogger.js', names: ['logger.nope'] }),
    ).toEqual(['lib/core/runtime/AvenxLogger.js no longer exports logger with the member nope']);
  });
});
