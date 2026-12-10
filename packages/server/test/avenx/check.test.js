import fs, { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AvenxCoreResolver } from '../../src/avenx/adapter.js';
import {
  ERRORS_DOCS_URL,
  parseCodeFrame,
  recordFromLog,
  splitCodeFrame,
  stripAnsi,
  withOverlay,
} from '../../src/avenx/check.js';
import { pathKey } from '../../src/project/paths.js';
import { createFixture } from '../helpers/fixture.js';

const CONFIG = { srcDir: 'src', distDir: 'dist' };
const CARD = 'src/components/card.component.js';

let fixture;
let checker;

beforeAll(async () => {
  fixture = createFixture({
    'avenx.config.json': {},
    [CARD]: '<state count="0" />\n\n<div>\n  <p>{{ count }}</p>\n</div>\n',
    'src/pages/home.page.js': '<h1>Home</h1>\n',
  });
  const core = await new AvenxCoreResolver({ preferWorkspace: false }).bundled();
  checker = await core.checker();
});
afterAll(() => fixture.dispose());

/**
 * Checks the card component with `text` in place of the file on disk.
 * @param {string} text
 * @param {object} [config]
 */
function checkCard(text, config = CONFIG) {
  return checker.checkUnit({
    root: fixture.root,
    config,
    overlay: new Map([[pathKey(fixture.path(CARD)), text]]),
    filePath: fixture.path(CARD),
    kind: 'component',
  });
}

describe('Checker', () => {
  it('loads with the bundled avenx-core', () => {
    expect(checker).not.toBeNull();
    expect(typeof checker.structured).toBe('boolean');
  });

  it('checks the editor text, not the file on disk', () => {
    expect(checkCard(readFileSync(fixture.path(CARD), 'utf8'))).toEqual([]);

    const records = checkCard('<state count="0" />\n\n<div>\n  <p>{{ missing }}</p>\n</div>\n');
    expect(records).toEqual([expect.objectContaining({ code: 'AVX_W03', severity: 'warning', origin: 'unit' })]);
    expect(records[0].message).toMatch(/^Undeclared variable or method "missing"/);
    expect(records[0].message).not.toContain('\u001b');
    expect(records[0].message).not.toContain('[AVX_W03]');
  });

  it('reports compile errors as errors, with their position', () => {
    const [record] = checkCard('<state a="1" />\n<p>{{ a + }}</p>\n');
    expect(record).toMatchObject({ code: 'AVX_R32', severity: 'error', line: 2, column: 7 });
    expect(record.file).toBe(fixture.path(CARD));
  });

  it('applies the warning overrides of avenx.config.json', () => {
    const text = '<p>{{ missing }}</p>\n';
    expect(checkCard(text, { ...CONFIG, warnings: { AVX_W03: 'off' } })).toEqual([]);
    expect(checkCard(text, { ...CONFIG, warnings: { AVX_W03: 'ignore' } })).toEqual([]);
    expect(checkCard(text, { ...CONFIG, warnings: { AVX_W03: 'warn' } })).toEqual([
      expect.objectContaining({ code: 'AVX_W03', severity: 'warning' }),
    ]);
    expect(checkCard(text, { ...CONFIG, warnings: { AVX_W03: 'error' } })).toEqual([
      expect.objectContaining({ code: 'AVX_W03', severity: 'error' }),
    ]);
  });

  it('runs avenx check for the whole project, marking what only it reports', () => {
    const records = checker.checkProject({
      root: fixture.root,
      config: CONFIG,
      overlay: new Map([[pathKey(fixture.path(CARD)), '<p>{{ missing }}</p>\n']]),
    });
    expect(records.filter((r) => r.origin === 'unit').map((r) => r.code)).toEqual(['AVX_W03']);
    expect(records.every((r) => r.origin === 'unit' || r.origin === 'project')).toBe(true);
  });

  it('writes nothing to the project', () => {
    checker.checkProject({ root: fixture.root, config: CONFIG, overlay: new Map() });
    expect(fs.existsSync(fixture.path('dist'))).toBe(false);
  });

  it('knows which codes belong to the stylesheet', () => {
    expect(checker.isStylesheetCode('AVX_W24')).toBe(true);
    expect(checker.isStylesheetCode('AVX_W03')).toBe(false);
  });

  it('links each code to its documentation', () => {
    expect(checker.docsUrl('AVX_C01')).toMatch(/^https:\/\/avenx-js\.com\/troubleshooting\/errors#/);
    expect(checker.docsUrl('AVX_NOPE')).toBe(ERRORS_DOCS_URL);
    expect(checker.remedies('AVX_NOPE')).toEqual([]);
  });
});

describe('records with a bare file name', () => {
  const BRIDGE = 'src/global/session.bridge.js';
  // As avenx check --json of 1.0.0-rc.1 reports it.
  const W41 = {
    file: 'bridge.js',
    code: 'AVX_W41',
    severity: 'warning',
    message:
      `session.setValue is never invoked from a template, action, computed, resource or guard (${BRIDGE}:13).\n` +
      'Lifecycle actions the runtime calls by name are exempt. Delete it, or wire up the call site it is waiting for.',
  };

  it('takes the location from a (path:line) reference in the message', () => {
    expect(checker._normalize(W41, { root: fixture.root }, CONFIG)).toMatchObject({
      file: fixture.path(BRIDGE),
      code: 'AVX_W41',
      line: 13,
    });
  });

  it('prefers the reference to a position that belongs to the unplaceable file', () => {
    const record = checker._normalize({ ...W41, line: 2, column: 4 }, { root: fixture.root }, CONFIG);
    expect(record).toMatchObject({ file: fixture.path(BRIDGE), line: 13 });
    expect(record.column).toBeUndefined();
  });

  it('still names no file when there is no usable location', () => {
    const record = { ...W41, message: 'session.setValue is never invoked.' };
    expect(checker._normalize(record, { root: fixture.root }, CONFIG).file).toBeNull();
    expect(
      checker._normalize({ ...W41, file: undefined, message: 'x (bridge.js:3)' }, { root: fixture.root }, CONFIG).file,
    ).toBeNull();
  });

  it('keeps a bare file name that resolves', () => {
    const record = checker._normalize(W41, { root: fixture.root, dir: fixture.path('src/global') }, CONFIG);
    expect(record.file).toBe(fixture.path('src/global/bridge.js'));
  });

  it('places the unused bridge action of a project check on the bridge', () => {
    const project = createFixture({
      'avenx.config.json': {},
      [CARD]:
        "import session from '../global/session.bridge.js';\n" +
        '<state count="0" />\n' +
        '<div><p>{{ count }} {{ session.value }}</p></div>\n',
      [BRIDGE]:
        "import { bridge } from 'avenx-core/runtime';\n\n" +
        "export default bridge({ state: { value: '' }, setValue(v) { this.value = v; } });\n",
    });
    try {
      const records = checker.checkProject({ root: project.root, config: CONFIG, overlay: new Map() });
      expect(records.filter((r) => r.code === 'AVX_W41')).toEqual([
        expect.objectContaining({ file: project.path(BRIDGE), line: 3, origin: 'project' }),
      ]);
    } finally {
      project.dispose();
    }
  });
});

describe('unit checks of a larger project', () => {
  let project;
  const PAGE = 'src/pages/home.page.js';
  const BRIDGE = "import cart from '../bridges/cart.bridge.js';\n";
  const MISSING = "import gone from '../bridges/gone.bridge.js';\n";
  const HOME = '<main><Card /></main>\n';

  beforeAll(() => {
    project = createFixture({
      'avenx.config.json': {},
      'src/bridges/cart.bridge.js':
        "import { bridge } from 'avenx-core/runtime';\n\nexport default bridge({ state: { total: 0 } });\n",
      'src/components/card.component.js': '<state a="1" />\n<p>{{ a }}</p>\n',
      // Another component with a broken bridge import.
      'src/components/broken.component.js': `${MISSING}<state a="1" />\n<p>{{ a }}</p>\n`,
      [PAGE]: HOME,
    });
  });
  afterAll(() => project.dispose());

  const check = (relative, text, extra = {}) =>
    checker.checkUnit({
      root: project.root,
      config: CONFIG,
      overlay: new Map([[pathKey(project.path(relative)), text]]),
      filePath: project.path(relative),
      kind: relative.endsWith('.page.js') ? 'page' : 'component',
      ...extra,
    });
  const messages = (records) => records.map((record) => record.message).join('\n');

  it("reports the unit's own broken bridge import", () => {
    expect(messages(check(PAGE, `${MISSING}${HOME}`))).toMatch(/gone\.bridge\.js/);
  });

  it("is not affected by another file's broken bridge import", () => {
    expect(check(PAGE, `${BRIDGE}<main><Card />{{ cart.total }}</main>\n`)).toEqual([]);
  });

  it('takes the component names it is given instead of walking the project', () => {
    expect(check(PAGE, HOME)).toEqual([]);
    expect(check(PAGE, HOME, { componentNames: ['Card', 'Broken', 'Home'] })).toEqual([]);
    expect(messages(check(PAGE, HOME, { componentNames: ['Home'] }))).toMatch(/Card/);
  });
});

describe('withOverlay', () => {
  it('serves overlaid files and restores fs afterwards', () => {
    const path = fixture.path(CARD);
    const missing = fixture.path('src/new.component.js');
    const overlay = new Map([
      [pathKey(path), 'overlaid'],
      [pathKey(missing), 'new'],
    ]);
    const { readFileSync: original } = fs;

    withOverlay(overlay, () => {
      expect(fs.readFileSync(path, 'utf8')).toBe('overlaid');
      expect(fs.readFileSync(path, { encoding: 'utf-8' })).toBe('overlaid');
      expect(fs.readFileSync(new URL(fixture.uri(CARD))).toString()).toBe('overlaid');
      expect(fs.existsSync(missing)).toBe(true);
      expect(fs.readFileSync(fixture.path('avenx.config.json'), 'utf8')).toBe('{}');
    });
    expect(fs.readFileSync).toBe(original);
    expect(fs.existsSync(missing)).toBe(false);
  });

  it('restores fs when the callback throws', () => {
    const { existsSync } = fs;
    expect(() =>
      withOverlay(new Map([['x', 'y']]), () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(fs.existsSync).toBe(existsSync);
  });
});

describe('records from the log (avenx-core without the diagnostic channel)', () => {
  it('takes code, file and line from a logged message', () => {
    expect(
      recordFromLog('warning', [
        '[AVX_W40] Home.h1 is declared but read nowhere in the application (src/pages/home.page.js:3).',
      ]),
    ).toMatchObject({ code: 'AVX_W40', file: 'src/pages/home.page.js', line: 3, severity: 'warning' });
    expect(recordFromLog('warning', ['[AVX_W40] … (src/pages/home.page.js).'])).toMatchObject({
      file: 'src/pages/home.page.js',
    });
  });

  it('takes the location from an error object', () => {
    const error = Object.assign(new Error('\u001b[31m❌ broken\u001b[0m'), {
      code: 'AVX_C26',
      filePath: '/p/a.component.js',
      line: 2,
      column: 1,
      frame: ' 2 | x\n   | ^',
    });
    expect(recordFromLog('error', [error])).toMatchObject({
      code: 'AVX_C26',
      file: '/p/a.component.js',
      line: 2,
      column: 1,
      frame: ' 2 | x\n   | ^',
      message: 'broken',
    });
  });

  it('joins non-error arguments', () => {
    expect(recordFromLog('warning', ['a', { message: 'b' }, { c: 1 }]).message).toBe('a b {"c":1}');
  });
});

describe('code frames', () => {
  const frame = ' 3 |   <p>x</p>\n 4 |   <input />\n   |   ^^^^^\n 5 | </div>';

  it('splits a trailing frame off a message', () => {
    expect(splitCodeFrame(`Problem.\n\n${frame}`)).toEqual({ message: 'Problem.', frame });
    expect(splitCodeFrame('No frame | here')).toEqual({ message: 'No frame | here', frame: null });
  });

  it('reads the marked line, column and width', () => {
    expect(parseCodeFrame(frame)).toEqual({ line: 4, text: '  <input />', column: 3, length: 5 });
    expect(parseCodeFrame('no frame')).toBeNull();
    expect(parseCodeFrame(undefined)).toBeNull();
  });

  it('strips ANSI colors', () => {
    expect(stripAnsi('\u001b[33mwarn\u001b[39m')).toBe('warn');
  });
});
