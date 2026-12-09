import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { formatText, isSyntaxError, loadPrettier, minimalEdit } from '../../src/formatting/prettier.js';
import { createFixture } from '../helpers/fixture.js';

const require = createRequire(import.meta.url);
const PLUGIN_PATH = require.resolve('avenx-core/tooling/prettierPlugin');
const PRETTIER_DIR = dirname(require.resolve('prettier/package.json'));
const PRETTIER_CLI = join(PRETTIER_DIR, 'bin', 'prettier.cjs');

const CSS = '<@global>\n  @def primary #6366f1;\n</@global>\n<@css>\n  title {color: red;\n  }\n</@css>\n';
const TEMPLATE =
  '<state count="0" />\n<div>\n<p @css text>{{ count }}</p>\n  <button @click="count++">+</button></div>\n';

/**
 * avenx-core rc.1's plugin replaces the HTML printer's `preprocess` without
 * calling it, so every template fails (in `avenx format` too). This copy calls
 * it, to check the template path end to end.
 */
const fixedPluginSource = () =>
  readFileSync(PLUGIN_PATH, 'utf8')
    .replace("from 'prettier'", `from '${pathToFileURL(join(PRETTIER_DIR, 'index.mjs')).href}'`)
    .replace("from 'prettier/plugins/html'", `from '${pathToFileURL(join(PRETTIER_DIR, 'plugins', 'html.mjs')).href}'`)
    .replace('preprocess(ast) {', 'preprocess(ast, options) {')
    .replace(
      /restoreAvenxNode\(ast\);\s*return ast;/,
      'restoreAvenxNode(ast);\n      return htmlPrinter.preprocess(ast, options);',
    );

let prettier;
let plugin;
let fixture;

beforeAll(async () => {
  ({ prettier } = await loadPrettier('/nowhere'));
  plugin = (await import(pathToFileURL(PLUGIN_PATH).href)).default;
});
afterEach(() => fixture?.dispose());

/** What `avenx format` (Prettier's CLI with the plugin, at the root) makes of a file. */
const cli = (root, file, pluginPath = PLUGIN_PATH) =>
  execFileSync(process.execPath, [PRETTIER_CLI, '--plugin', pluginPath, file], { cwd: root, encoding: 'utf8' });

const format = (file, options = {}) =>
  formatText(readFileSync(fixture.path(file), 'utf8'), {
    filePath: fixture.path(file),
    root: fixture.path(''),
    prettier,
    plugin,
    ...options,
  });

describe('formatText', () => {
  it('formats a stylesheet exactly as avenx format does', async () => {
    fixture = createFixture({ 'src/components/card.component.css': CSS });
    const formatted = await format('src/components/card.component.css');
    expect(formatted).toBe(cli(fixture.path(''), 'src/components/card.component.css'));
    expect(formatted).toContain('  title {\n    color: red;\n  }');
  });

  it('formats a template exactly as avenx format does', async () => {
    fixture = createFixture({ 'src/components/card.component.js': TEMPLATE, 'plugin.mjs': fixedPluginSource() });
    const fixed = (await import(pathToFileURL(fixture.path('plugin.mjs')).href)).default;
    const formatted = await format('src/components/card.component.js', { plugin: fixed });
    expect(formatted).toBe(cli(fixture.path(''), 'src/components/card.component.js', fixture.path('plugin.mjs')));
    expect(formatted).toContain('<button @click="count++">+</button>');
  });

  describe('CRLF files of the fixture project', () => {
    const crlf = (name) =>
      readFileSync(new URL(`../fixtures/basic-project/src/components/crlf/${name}`, import.meta.url), 'utf8');

    it('formats them exactly as avenx format does, with LF unless the project says otherwise', async () => {
      const css = crlf('crlf-counter.component.css');
      const js = crlf('crlf-counter.component.js');
      expect(css + js, 'checked out with LF: see .gitattributes').toContain('\r\n');
      fixture = createFixture({
        'src/components/card.component.css': css,
        'src/components/card.component.js': js,
        'plugin.mjs': fixedPluginSource(),
      });
      const fixed = (await import(pathToFileURL(fixture.path('plugin.mjs')).href)).default;
      for (const [file, options, pluginPath] of [
        ['src/components/card.component.css', {}, undefined],
        ['src/components/card.component.js', { plugin: fixed }, fixture.path('plugin.mjs')],
      ]) {
        const formatted = await format(file, options);
        expect(formatted, file).toBe(cli(fixture.path(''), file, pluginPath));
        // Prettier's default endOfLine is "lf", in the CLI as here.
        expect(formatted, file).not.toContain('\r');
      }
    });

    it('keeps CRLF with endOfLine "auto" in .prettierrc', async () => {
      fixture = createFixture({
        'src/components/card.component.css': crlf('crlf-counter.component.css'),
        '.prettierrc': { endOfLine: 'auto' },
      });
      const formatted = await format('src/components/card.component.css');
      expect(formatted).toBe(cli(fixture.path(''), 'src/components/card.component.css'));
      expect(formatted.replace(/\r\n/g, '')).not.toContain('\n');
    });
  });

  it('throws what the plugin throws (rc.1 fails on every template)', async () => {
    fixture = createFixture({ 'src/components/card.component.js': TEMPLATE });
    await expect(format('src/components/card.component.js')).rejects.toThrow();
  });

  it("uses the project's .prettierrc and .editorconfig", async () => {
    fixture = createFixture({ 'src/components/card.component.css': CSS, '.prettierrc': { tabWidth: 4 } });
    expect(await format('src/components/card.component.css')).toContain('    title {\n        color: red;\n    }');
    fixture.dispose();

    fixture = createFixture({
      'src/components/card.component.css': CSS,
      '.editorconfig': 'root = true\n[*]\nindent_style = tab\n',
    });
    expect(await format('src/components/card.component.css')).toContain('\ttitle {\n\t\tcolor: red;\n\t}');
  });

  it('reads .prettierrc again after it failed to load and was fixed', async () => {
    fixture = createFixture({ 'src/components/card.component.css': CSS, '.prettierrc': '{ "semi": ' });
    await expect(format('src/components/card.component.css')).rejects.toThrow(/\.prettierrc/);
    fixture.write('.prettierrc', { tabWidth: 4 });
    expect(await format('src/components/card.component.css')).toContain('    title {\n        color: red;\n    }');
  });

  it('skips files in .prettierignore', async () => {
    fixture = createFixture({ 'src/components/card.component.css': CSS, '.prettierignore': 'src/components/\n' });
    expect(await format('src/components/card.component.css')).toBeNull();
  });

  it('ignores config files that are code in an untrusted workspace', async () => {
    fixture = createFixture({
      'src/components/card.component.css': CSS,
      '.prettierrc.cjs': 'module.exports = { tabWidth: 4 };\n',
    });
    expect(await format('src/components/card.component.css', { trusted: false })).toContain('  title {\n    color');
    expect(await format('src/components/card.component.css')).toContain('    title {\n        color');
  });
});

describe('isSyntaxError', () => {
  it('is true for what Prettier throws on text that does not parse', async () => {
    fixture = createFixture({ 'src/components/card.component.js': '<div\n<p>hi</p></div>\n' });
    const error = await format('src/components/card.component.js').catch((caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(isSyntaxError(error)).toBe(true);
    // PostCSS's own error, and Babel's flat loc.
    expect(
      isSyntaxError(Object.assign(new Error('Unknown word'), { name: 'CssSyntaxError', line: 2, column: 3 })),
    ).toBe(true);
    expect(isSyntaxError(Object.assign(new SyntaxError('x'), { loc: { line: 1, column: 2 } }))).toBe(true);
  });

  it('is false for failures of the plugin or the configuration', async () => {
    fixture = createFixture({ 'src/components/card.component.css': CSS, '.prettierrc': '{ "semi": ' });
    expect(isSyntaxError(await format('src/components/card.component.css').catch((caught) => caught))).toBe(false);
    fixture.dispose();
    fixture = createFixture({ 'src/components/card.component.js': TEMPLATE });
    expect(isSyntaxError(await format('src/components/card.component.js').catch((caught) => caught))).toBe(false);
    // A config file that is broken code: a SyntaxError, but without a position.
    expect(isSyntaxError(new SyntaxError('Unexpected token'))).toBe(false);
    expect(isSyntaxError(null)).toBe(false);
    expect(isSyntaxError('SyntaxError')).toBe(false);
  });
});

describe('loadPrettier', () => {
  const fakePrettier = (version) => ({
    'node_modules/prettier/package.json': { name: 'prettier', version, main: 'index.mjs' },
    'node_modules/prettier/index.mjs': `export const version = '${version}';\nexport const fake = true;\n`,
  });

  it("prefers the project's Prettier 3", async () => {
    fixture = createFixture(fakePrettier('3.0.0'));
    const loaded = await loadPrettier(fixture.path(''));
    expect(loaded).toMatchObject({ source: 'workspace', version: '3.0.0' });
    expect(loaded.prettier.fake).toBe(true);
  });

  it('falls back to the bundled one: none installed, older than 3, or untrusted', async () => {
    fixture = createFixture({});
    expect((await loadPrettier(fixture.path(''))).source).toBe('bundled');
    fixture.dispose();

    fixture = createFixture(fakePrettier('2.8.8'));
    expect((await loadPrettier(fixture.path(''))).source).toBe('bundled');
    fixture.dispose();

    fixture = createFixture(fakePrettier('3.0.0'));
    const bundled = await loadPrettier(fixture.path(''), { trusted: false });
    expect(bundled.source).toBe('bundled');
    expect(bundled.version).toBe(prettier.version);
  });
});

describe('minimalEdit', () => {
  it('replaces only what changed', () => {
    expect(minimalEdit('abc', 'abc')).toBeNull();
    expect(minimalEdit('a  b;\n', 'a b;\n')).toEqual({ start: 2, end: 3, newText: '' });
    expect(minimalEdit('x', 'x\n')).toEqual({ start: 1, end: 1, newText: '\n' });
  });

  it('never splits a CRLF or a surrogate pair', () => {
    expect(minimalEdit('a\r\nb', 'a\nb')).toEqual({ start: 1, end: 3, newText: '\n' });
    const edit = minimalEdit('x\u{1F600}', 'x\u{1F601}');
    expect(edit).toEqual({ start: 1, end: 3, newText: '\u{1F601}' });
  });
});
