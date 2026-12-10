import { mkdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShowMessageNotification } from 'vscode-languageserver/node';
import {
  AvenxCoreResolver,
  bundledAvenxCore,
  isSupportedVersion,
  loadAvenxCore,
  locateAvenxCore,
  resolveAvenxCore,
  SUPPORTED_RANGE,
} from '../../src/avenx/adapter.js';
import { documentsFeature } from '../../src/features/documents.js';
import { projectsFeature } from '../../src/features/projects.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

/** A tooling entry whose component names are recognisably not the bundled ones. */
const WORKSPACE_TOOLING = `export const componentNameFromFile = (file) => 'Ws' + file.replace(/\\.component\\.js$/, '');\n`;

let fixture;
let log;
beforeEach(() => {
  fixture = createFixture();
  log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() };
});
afterEach(() => fixture.dispose());

/**
 * Writes <dir>/node_modules/avenx-core. `files` maps package-relative paths to
 * contents; `manifest` is merged into the package.json.
 */
function installCore(dir, { manifest = {}, files = { 'tooling.js': WORKSPACE_TOOLING } } = {}) {
  const base = `${dir ? `${dir}/` : ''}node_modules/avenx-core`;
  fixture.write(`${base}/package.json`, {
    name: 'avenx-core',
    version: '1.5.0',
    type: 'module',
    exports: { './tooling': './tooling.js', './integration': './integration.js', './tooling/*': './tooling/*.js' },
    ...manifest,
  });
  for (const [path, content] of Object.entries(files)) {
    fixture.write(`${base}/${path}`, content);
  }
  return fixture.path(base);
}

const messages = (fn) => fn.mock.calls.map(([message]) => message);

describe('resolveAvenxCore', () => {
  it('finds avenx-core in a parent node_modules, like Node would', () => {
    const coreDir = installCore('project', { manifest: { version: '1.2.3' } });
    const nested = fixture.path('project/src/components');
    mkdirSync(nested, { recursive: true });
    expect(resolveAvenxCore(nested)).toEqual({ version: '1.2.3', dir: coreDir });
  });

  it('prefers the nearest installation', () => {
    installCore('outer', { manifest: { version: '1.0.0' } });
    const innerCore = installCore('outer/packages/app', { manifest: { version: '2.0.0' } });
    expect(resolveAvenxCore(fixture.path('outer/packages/app'))).toEqual({ version: '2.0.0', dir: innerCore });
  });

  it.each([
    ['a broken manifest', '{ not json'],
    ['a different package', { name: 'not-avenx', version: '1.0.0' }],
    ['a manifest without version', { name: 'avenx-core' }],
  ])('skips %s and keeps looking', (_, manifest) => {
    const outerCore = installCore('outer', { manifest: { version: '0.9.0' } });
    fixture.write('outer/app/node_modules/avenx-core/package.json', manifest);
    expect(resolveAvenxCore(fixture.path('outer/app'))).toEqual({ version: '0.9.0', dir: outerCore });
  });
});

describe('locateAvenxCore', () => {
  it('prefers the workspace installation, else the bundled one', () => {
    const coreDir = installCore('app');
    expect(locateAvenxCore(fixture.path('app'))).toEqual({
      version: '1.5.0',
      dir: coreDir,
      source: 'workspace',
      supported: true,
    });
    expect(locateAvenxCore(fixture.path('app'), { preferWorkspace: false })).toMatchObject({ source: 'bundled' });
    expect(locateAvenxCore(fixture.root)).toEqual({ ...bundledAvenxCore(), source: 'bundled', supported: true });
  });
});

describe('isSupportedVersion', () => {
  it(`accepts ${SUPPORTED_RANGE}, pre-releases included`, () => {
    for (const version of ['1.0.0-rc.1', '1.0.0-rc.2', '1.0.0', '1.4.2', '1.5.0-beta.1']) {
      expect([version, isSupportedVersion(version)]).toEqual([version, true]);
    }
    for (const version of ['0.9.0', '1.0.0-rc.0', '1.0.0-beta.9', '2.0.0-rc.1', '2.0.0', 'garbage']) {
      expect([version, isSupportedVersion(version)]).toEqual([version, false]);
    }
  });
});

describe('the bundled avenx-core', () => {
  it('derives component and page names like the compiler', async () => {
    const core = await new AvenxCoreResolver().bundled();
    expect(core.source).toBe('bundled');
    expect(core.version).toBe(bundledAvenxCore().version);
    const cases = {
      'user-card.component.js': 'UserCard',
      'user_card.component.js': 'UserCard',
      'home.page.js': 'Home',
      'order-history.page.js': 'OrderHistory',
      'user-card.component.avx': 'UserCard',
      'order-history.page.avx': 'OrderHistory',
    };
    for (const [file, name] of Object.entries(cases)) {
      expect(core.componentNameFromFile(file)).toBe(name);
    }
  });

  it('marks every API as present or missing', async () => {
    const core = await new AvenxCoreResolver().bundled();
    for (const api of [
      'findProjectRoot',
      'findRegisteredComponents',
      'findInvalidComponentTags',
      'findAccessibilityIssues',
      'extractLintableTemplate',
      'avenxTemplateParser',
      'ComponentParser',
      'StyleProcessor',
      'BuildError',
      'AvenxErrorCodes',
    ]) {
      expect([api, core[api] === null]).toEqual([api, core.missing.includes(api)]);
    }
    expect(core.findRegisteredComponents).toBeTypeOf('function');
    expect(core.markupParser).toMatchObject({ tokenizeMarkup: expect.any(Function), scanTags: expect.any(Function) });
    expect(core.missing).not.toContain('markupParser');
  });
});

describe('loadAvenxCore', () => {
  it('treats entry points other than tooling as optional', async () => {
    const dir = installCore('app', {
      files: {
        'tooling.js': `${WORKSPACE_TOOLING}export const findProjectRoot = () => '/root';\n`,
        'integration.js': 'export class BuildError extends Error {}\nexport const AvenxErrorCodes = { X: "AVX_X" };\n',
      },
    });
    const core = await loadAvenxCore({ dir, version: '1.5.0', source: 'workspace' });
    expect(core.findProjectRoot()).toBe('/root');
    expect(core.AvenxErrorCodes).toEqual({ X: 'AVX_X' });
    expect(core.missing).toEqual([
      'findRegisteredComponents',
      'findInvalidComponentTags',
      'findAccessibilityIssues',
      'extractLintableTemplate',
      'avenxTemplateParser',
      'ComponentParser',
      'StyleProcessor',
      'markupParser',
    ]);
    expect(core.markupParser).toBeNull();
  });

  it('loads the Prettier plugin on demand and yields null when it cannot', async () => {
    const withPlugin = installCore('a', {
      files: { 'tooling.js': WORKSPACE_TOOLING, 'tooling/prettierPlugin.js': 'export default { name: "plugin" };\n' },
    });
    const without = installCore('b');
    const a = await loadAvenxCore({ dir: withPlugin, version: '1.5.0', source: 'workspace' });
    const b = await loadAvenxCore({ dir: without, version: '1.5.0', source: 'workspace' });
    expect(await a.prettierPlugin()).toEqual({ name: 'plugin' });
    expect(await b.prettierPlugin()).toBeNull();
  });

  it('loads the bridge analysis on demand and yields null when it is missing or incomplete', async () => {
    const complete = installCore('c', {
      files: {
        'tooling.js': WORKSPACE_TOOLING,
        'lib/compiler/BridgeParser.js':
          'export const analyzeBridge = () => null;\nexport const resolveBridgeSpecifier = () => null;\n' +
          'export const memberParams = () => "";\nexport const memberBodySpan = () => null;\n',
      },
    });
    const incomplete = installCore('d', {
      files: { 'tooling.js': WORKSPACE_TOOLING, 'lib/compiler/BridgeParser.js': 'export const analyzeBridge = 1;\n' },
    });
    const load = (dir) => loadAvenxCore({ dir, version: '1.5.0', source: 'workspace' });
    const parser = await (await load(complete)).bridgeParser();
    expect(Object.keys(parser)).toEqual(['analyzeBridge', 'resolveBridgeSpecifier', 'memberParams', 'memberBodySpan']);
    expect(await (await load(incomplete)).bridgeParser()).toBeNull();
    expect(await (await load(installCore('e'))).bridgeParser()).toBeNull();
    // The bundled avenx-core has it.
    expect(await (await new AvenxCoreResolver().bundled()).bridgeParser()).not.toBeNull();
  });
});

describe('AvenxCoreResolver', () => {
  it('uses the workspace avenx-core and loads each installation once', async () => {
    const dir = installCore('');
    const resolver = new AvenxCoreResolver({ logger: log });
    const app = await resolver.forRoot(fixture.path('apps/app'));
    const admin = await resolver.forRoot(fixture.path('apps/admin'));

    expect(app).toBe(admin);
    expect(app).toMatchObject({ source: 'workspace', version: '1.5.0', dir, supported: true });
    expect(app.componentNameFromFile('card.component.js')).toBe('Wscard');
    expect(messages(log.info)).toEqual([`Using avenx-core 1.5.0 (workspace, ${dir}).`]);
  });

  it('falls back to the bundled avenx-core without a workspace installation', async () => {
    const core = await new AvenxCoreResolver({ logger: log }).forRoot(fixture.root);
    expect(core.source).toBe('bundled');
    expect(messages(log.info)).toEqual([`Using ${core.describe()}.`]);
  });

  it('ignores the workspace installation when told to', async () => {
    installCore('');
    const core = await new AvenxCoreResolver({ preferWorkspace: false }).forRoot(fixture.root);
    expect(core.source).toBe('bundled');
  });

  it.each([
    ['throws on import', { 'tooling.js': 'throw new Error("boom");\n' }],
    ['lacks componentNameFromFile', { 'tooling.js': 'export const findProjectRoot = () => "/";\n' }],
    ['lacks the tooling entry', {}],
  ])('falls back to the bundled avenx-core when the workspace one %s', async (_, files) => {
    const dir = installCore('', { files });
    const core = await new AvenxCoreResolver({ logger: log }).forRoot(fixture.root);
    expect(core.source).toBe('bundled');
    expect(messages(log.warn)).toEqual([
      expect.stringContaining(
        `Cannot load avenx-core 1.5.0 (workspace, ${dir}); using the bundled avenx-core instead:`,
      ),
    ]);
  });

  it('uses an unsupported workspace version but warns the user once', async () => {
    installCore('', { manifest: { version: '0.9.0' } });
    const warn = vi.fn();
    const resolver = new AvenxCoreResolver({ logger: log, warn });
    const core = await resolver.forRoot(fixture.path('a'));
    await resolver.forRoot(fixture.path('b'));

    expect(core).toMatchObject({ source: 'workspace', version: '0.9.0', supported: false });
    expect(messages(warn)).toEqual([
      expect.stringContaining(`avenx-core 0.9.0 is outside the range ${SUPPORTED_RANGE}`),
    ]);
    expect(messages(log.warn)).toEqual(messages(warn));
  });
});

describe('server startup', () => {
  let session;
  let shown;
  afterEach(() => session?.dispose());

  async function start(initializationOptions = {}) {
    shown = [];
    session = startInProcess({ features: [documentsFeature, projectsFeature] });
    session.client.onNotification(ShowMessageNotification.type, (params) => shown.push(params));
    await session.initialize({ initializationOptions, workspaceFolders: [{ uri: fixture.uri(''), name: 'app' }] });
    await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)));
    return session.logs.map((l) => l.message);
  }

  beforeEach(() => {
    fixture.write('avenx.config.json', {});
    fixture.write('src/user-card.component.js', '<p></p>');
  });

  it('starts with the bundled avenx-core when the workspace has none', async () => {
    const logs = await start();
    expect(logs).toContain(`Avenx project ${fixture.root} uses avenx-core ${bundledAvenxCore().version} (bundled).`);
    expect(shown).toEqual([]);
  });

  it('starts with the workspace avenx-core and warns about an unsupported version', async () => {
    const dir = installCore('', { manifest: { version: '3.0.0' } });
    const logs = await start();
    expect(logs).toContain(`Avenx project ${fixture.root} uses avenx-core 3.0.0 (workspace).`);
    expect(logs).toContain(
      `Using avenx-core 3.0.0 (workspace, ${dir}), outside the supported range ${SUPPORTED_RANGE}.`,
    );
    expect(shown).toEqual([expect.objectContaining({ type: 2, message: expect.stringContaining('3.0.0') })]);
  });

  it('starts with the bundled avenx-core when useWorkspaceAvenxCore is false', async () => {
    installCore('');
    const logs = await start({ useWorkspaceAvenxCore: false });
    expect(logs).toContain(`Avenx project ${fixture.root} uses avenx-core ${bundledAvenxCore().version} (bundled).`);
  });
});
