// Which TypeScript the JavaScript service runs on (#36): the bundled one, or
// the workspace's when trusted and at least the bundled major version.
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bundledTypeScript,
  loadTypeScript,
  locateTypeScript,
  resolveTypeScript,
} from '../../src/javascript/typescript.js';
import { createFixture } from '../helpers/fixture.js';

const BUNDLED_VERSION = createRequire(import.meta.url)('typescript/package.json').version;

let fixture;
afterEach(() => fixture?.dispose());

/** A project with a fake `typescript` of `version` in its node_modules. */
function projectWithTypeScript(version, main = 'module.exports = { createLanguageService() {} };\n') {
  fixture = createFixture({
    'avenx.config.json': {},
    'node_modules/typescript/package.json': { name: 'typescript', version, main: 'lib/typescript.js' },
    'node_modules/typescript/lib/typescript.js': main,
  });
  return fixture.root;
}

describe('bundledTypeScript', () => {
  it('is the typescript the server depends on', () => {
    const bundled = bundledTypeScript();
    expect(bundled.version).toBe(BUNDLED_VERSION);
    expect(bundled.main).toMatch(/[\\/]typescript[\\/]lib[\\/]typescript\.js$/);
  });
});

describe('locateTypeScript', () => {
  it('prefers a trusted workspace TypeScript of the bundled major or newer', () => {
    const root = projectWithTypeScript('99.0.0');
    expect(locateTypeScript(root)).toMatchObject({ version: '99.0.0', source: 'workspace' });
  });

  it('never picks the workspace TypeScript in an untrusted workspace', () => {
    const root = projectWithTypeScript('99.0.0');
    expect(locateTypeScript(root, { trusted: false })).toMatchObject({
      version: BUNDLED_VERSION,
      source: 'bundled',
    });
  });

  it('ignores a workspace TypeScript of an older major', () => {
    const root = projectWithTypeScript('4.9.5');
    expect(locateTypeScript(root)).toMatchObject({ version: BUNDLED_VERSION, source: 'bundled' });
  });

  it('uses the bundled one without a workspace TypeScript', () => {
    fixture = createFixture({ 'avenx.config.json': {} });
    expect(resolveTypeScript(fixture.root)).toBeNull();
    expect(locateTypeScript(fixture.root)).toMatchObject({ version: BUNDLED_VERSION, source: 'bundled' });
  });

  it('skips a broken manifest', () => {
    fixture = createFixture({ 'node_modules/typescript/package.json': '{ not json' });
    expect(resolveTypeScript(fixture.root)).toBeNull();
  });

  it('reports the bundled one when the workspace resolves to the same installation', () => {
    const bundled = bundledTypeScript();
    expect(locateTypeScript(process.cwd(), { bundled })).toMatchObject({ dir: bundled.dir, source: 'bundled' });
  });
});

describe('loadTypeScript', () => {
  it('refuses a package without a language service', () => {
    const root = projectWithTypeScript('99.0.0', 'module.exports = {};\n');
    expect(() => loadTypeScript(resolveTypeScript(root))).toThrow(/not a TypeScript with a language service/);
  });
});
