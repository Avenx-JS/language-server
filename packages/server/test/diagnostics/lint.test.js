import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { AvenxCoreResolver, loadAvenxCore } from '../../src/avenx/adapter.js';
import { ESLINT_GUIDE_URL, lintFile, TAG_NAMING_CODE } from '../../src/diagnostics/lint.js';
import { ComponentRegistry } from '../../src/project/registry.js';

const ON = { accessibility: true, componentTagNaming: true };
const FILE = '/p/src/pages/home.page.js';

let core;
let checker;

beforeAll(async () => {
  core = await new AvenxCoreResolver({ preferWorkspace: false }).bundled();
  checker = await core.checker();
});

/** A project with the given component names and avenx.config.json. */
function project(names = [], config = {}) {
  const registry = new ComponentRegistry();
  for (const name of names) {
    registry.set({ name, kind: 'component', jsPath: `/p/src/components/${name}.component.js`, cssPath: null });
  }
  registry.set({ name: 'Home', kind: 'page', jsPath: FILE, cssPath: null });
  return { registry, config: { srcDir: 'src', distDir: 'dist', ...config } };
}

/** A core whose accessibility check reports one <img> issue, in the shape avenx-core uses. */
function coreWithImgIssue() {
  return Object.assign(Object.create(core), {
    accessibilityIssues: () => [
      {
        code: 'AVX_W65',
        message: '<img> element is missing an alt attribute.',
        remedy: 'Add alt.',
        line: 3,
        column: 3,
        length: 3,
      },
    ],
  });
}

describe('component tag naming', () => {
  it('reports a registered component written in another casing, with the expected name', () => {
    const text = '<state a="1" />\n<div>\n  <userCard></userCard>\n  <UserCard />\n</div>\n';
    const records = lintFile({ core, checker, project: project(['UserCard']), filePath: FILE, text, settings: ON });
    expect(records).toEqual([
      expect.objectContaining({
        origin: 'lint',
        code: TAG_NAMING_CODE,
        severity: 'warning',
        message: 'Avenx component <userCard> must use PascalCase: <UserCard>.',
        line: 3,
        column: 4,
        length: 8,
        docsUrl: ESLINT_GUIDE_URL,
        data: { tagName: 'userCard', expectedName: 'UserCard' },
      }),
    ]);
  });

  it('ignores pages, unknown tags and declarations', () => {
    const text = '<state home="1" />\n<home></home>\n<user-list></user-list>\n';
    expect(lintFile({ core, checker, project: project(['UserCard']), filePath: FILE, text, settings: ON })).toEqual([]);
  });

  it('does not run when turned off', () => {
    const text = '<userCard />\n';
    const settings = { ...ON, componentTagNaming: false };
    expect(lintFile({ core, checker, project: project(['UserCard']), filePath: FILE, text, settings })).toEqual([]);
  });
});

describe('accessibility', () => {
  it('reports avenx-core issues with their exact position and remedy', () => {
    const records = lintFile({
      core: coreWithImgIssue(),
      checker,
      project: project(),
      filePath: FILE,
      text: '',
      settings: ON,
    });
    expect(records).toEqual([
      expect.objectContaining({
        origin: 'lint',
        rule: 'accessibility',
        code: 'AVX_W65',
        severity: 'warning',
        line: 3,
        column: 3,
        length: 3,
        remedies: ['Add alt.'],
      }),
    ]);
  });

  it('applies the warnings overrides of avenx.config.json', () => {
    const lint = (warnings) =>
      lintFile({
        core: coreWithImgIssue(),
        checker,
        project: project([], { warnings }),
        filePath: FILE,
        text: '',
        settings: ON,
      });
    expect(lint({ AVX_W65: 'off' })).toEqual([]);
    expect(lint({ AVX_W65: 'error' })[0].severity).toBe('error');
  });

  it('does not run when turned off', () => {
    const settings = { ...ON, accessibility: false };
    expect(
      lintFile({ core: coreWithImgIssue(), checker, project: project(), filePath: FILE, text: '', settings }),
    ).toEqual([]);
  });

  it('is skipped by an avenx-core without the check', () => {
    // 1.0.0-rc.1 has no findAccessibilityIssues.
    const bare = Object.assign(Object.create(core), { findAccessibilityIssues: null });
    expect(bare.accessibilityIssues('<img src="x">', { fileName: 'home.page.js' })).toBeNull();
    expect(
      lintFile({ core: bare, checker, project: project(), filePath: FILE, text: '<img src="x">', settings: ON }),
    ).toEqual([]);
  });
});

// The real rule, from an avenx-js checkout (opt-in, like the parity test).
const AVENX_JS_DIR = process.env.AVENX_JS_DIR && resolve(process.env.AVENX_JS_DIR);

describe.skipIf(!AVENX_JS_DIR)('accessibility with avenx-js main', () => {
  it('marks the <img> without alt in the file, not in the template', async () => {
    const main = await loadAvenxCore({ dir: AVENX_JS_DIR, version: 'checkout', source: 'workspace' });
    const text = readFileSync(join(AVENX_JS_DIR, 'test/fixtures/atlas-app/src/pages/checkout.page.js'), 'utf8').replace(
      '<input data-ax-bind="note" />',
      '<img src="x.png">',
    );
    const records = lintFile({ core: main, checker, project: project(), filePath: FILE, text, settings: ON });
    const img = records.find((record) => record.code === 'AVX_W65');
    const line = text.split('\n').findIndex((l) => l.includes('<img')) + 1;
    // `<img`: avenx-core points at the "<" and marks it with the tag name
    // (length 5 since avenx-js 899d5316; before, the name's length alone).
    expect(img).toMatchObject({ line, column: 3, length: 5 });
  }, 60000);
});
