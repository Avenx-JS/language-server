// The diagnostics feature over a real LSP connection (in-process), with the
// bundled avenx-core.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConfigurationRequest,
  DiagnosticSeverity,
  DiagnosticTag,
  DidChangeConfigurationNotification,
  DidChangeTextDocumentNotification,
  DidChangeWatchedFilesNotification,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  DidSaveTextDocumentNotification,
  DocumentDiagnosticRequest,
  FileChangeType,
  PublishDiagnosticsNotification,
} from 'vscode-languageserver/node';
import { DEFAULT_DEBOUNCE_MS } from '../../src/diagnostics/service.js';
import { diagnosticsFeature } from '../../src/features/diagnostics.js';
import { documentsFeature } from '../../src/features/documents.js';
import { projectsFeature } from '../../src/features/projects.js';
import { WATCH_BATCH_MS } from '../../src/project/model.js';
import { settingsFeature } from '../../src/features/settings.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

const CARD = 'src/components/card.component.js';
const CARD_CSS = 'src/components/card.component.css';
const HOME = 'src/pages/home.page.js';
const CLEAN = '<state count="0" />\n\n<div>\n  <p>{{ count }}</p>\n</div>\n';
const UNDECLARED = '<state count="0" />\n\n<div>\n  <p>{{ missing }}</p>\n</div>\n';
const TIMEOUT = 4000;

let fixture;
let session;
let context;
let published;
/** What the client answers for the `avenx` settings section. */
let avenxSettings;

beforeEach(() => {
  fixture = createFixture({
    'avenx.config.json': {},
    [CARD]: CLEAN,
    [CARD_CSS]: '<@css>\n  box { color: red; }\n</@css>\n',
    [HOME]: '<h1>Home</h1>\n',
  });
  context = {};
  published = new Map();
  avenxSettings = {};
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start(capabilities = {}) {
  session = startInProcess({
    features: [
      documentsFeature,
      projectsFeature,
      settingsFeature,
      diagnosticsFeature,
      { name: 'probe', register: (c) => Object.assign(context, { c }) },
    ],
  });
  session.client.onRequest(ConfigurationRequest.type, ({ items }) => items.map(() => avenxSettings));
  session.client.onNotification(PublishDiagnosticsNotification.type, (params) => {
    published.set(params.uri, [...(published.get(params.uri) ?? []), params]);
  });
  await session.initialize({ capabilities, workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }] });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), TIMEOUT);
  return context.c;
}

const latest = (relative) => published.get(fixture.uri(relative))?.at(-1);
const codes = (relative) => latest(relative)?.diagnostics.map((d) => d.code);

async function open(relative, text, languageId = 'javascript') {
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(relative), languageId, version: 1, text },
  });
}

async function change(relative, version, text) {
  await session.client.sendNotification(DidChangeTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(relative), version },
    contentChanges: [{ text }],
  });
}

describe('push diagnostics', () => {
  it('reports avenx check findings of the open text', async () => {
    await start({ textDocument: { publishDiagnostics: { relatedInformation: true } } });
    await open(CARD, UNDECLARED);
    await waitFor(() => codes(CARD)?.includes('AVX_W03'), TIMEOUT);

    const [diagnostic] = latest(CARD).diagnostics;
    expect(latest(CARD).version).toBe(1);
    expect(diagnostic).toMatchObject({
      severity: DiagnosticSeverity.Warning,
      code: 'AVX_W03',
      source: 'avenx',
      codeDescription: {
        href: expect.stringMatching(/^https:\/\/docs\.avenx-js\.com\/troubleshooting\/errors\/#avx_w03$/),
      },
    });
    expect(diagnostic.message).toMatch(/Undeclared variable or method "missing"/);
    expect(diagnostic.message).not.toContain('\u001b');

    await change(CARD, 2, CLEAN);
    await waitFor(() => latest(CARD).version === 2, TIMEOUT);
    expect(latest(CARD).diagnostics).toEqual([]);
  });

  it('checks an .avx component with its stylesheet like a .js one', async () => {
    const avx = 'src/components/badge.component.avx';
    fixture.write(avx, CLEAN);
    fixture.write('src/components/badge.component.css', '<@css>\n  pill { color: red; }\n</@css>\n');
    await start();
    await open(avx, UNDECLARED, 'avenx');
    await waitFor(() => codes(avx)?.includes('AVX_W03'), TIMEOUT);
    expect(latest(avx).diagnostics[0].message).toMatch(/"missing"/);

    await change(avx, 2, '<div>\n  <p @css pill>Hi</p>\n</div>\n');
    await waitFor(() => latest(avx).version === 2, TIMEOUT);
    expect(latest(avx).diagnostics).toEqual([]);
  });

  it('reports errors as errors', async () => {
    await start();
    await open(CARD, '<state a="1" />\n<p>{{ a + }}</p>\n');
    await waitFor(() => codes(CARD)?.length, TIMEOUT);
    expect(latest(CARD).diagnostics[0]).toMatchObject({
      code: 'AVX_R32',
      severity: DiagnosticSeverity.Error,
      range: { start: { line: 1, character: 6 } },
    });
  });

  it('hides a warning that avenx.config.json turns off, also while the config is edited', async () => {
    fixture.write('avenx.config.json', { warnings: { AVX_W03: 'off' } });
    await start();
    await open(CARD, UNDECLARED);
    await waitFor(() => latest(CARD), TIMEOUT);
    expect(latest(CARD).diagnostics).toEqual([]);

    await open('avenx.config.json', '{ "warnings": { "AVX_W03": "off" } }', 'json');
    await change('avenx.config.json', 2, '{ "warnings": { "AVX_W03": "warn" } }');
    await waitFor(() => codes(CARD)?.includes('AVX_W03'), TIMEOUT);
    await change('avenx.config.json', 3, '{ "warnings": { "AVX_W03": "error" } }');
    await waitFor(() => latest(CARD).diagnostics[0]?.severity === DiagnosticSeverity.Error, TIMEOUT);
  });

  it('sends no finding of the old text under the new version when a project check ends after an edit', async () => {
    const c = await start();
    // Hold the project check started on open until the text has changed.
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const run = c.diagnostics._projectChecks.run.bind(c.diagnostics._projectChecks);
    c.diagnostics._projectChecks.run = async (options) => {
      const records = await run(options);
      await gate;
      return records;
    };
    await open(CARD, UNDECLARED);
    await waitFor(() => codes(CARD)?.includes('AVX_W03'), TIMEOUT);

    c.diagnostics.debounceMs = 300;
    await change(CARD, 2, CLEAN);
    release();
    await waitFor(() => c.diagnostics.stats.projectChecks > 0 && latest(CARD).version === 2, TIMEOUT);
    for (const params of published.get(fixture.uri(CARD)).filter(({ version }) => version === 2)) {
      expect(params.diagnostics).toEqual([]);
    }
  });

  it('runs at most one check per debounce window while typing', async () => {
    const c = await start();
    c.diagnostics.debounceMs = 100;
    await open(CARD, CLEAN);
    await waitFor(() => latest(CARD), TIMEOUT);
    const before = c.diagnostics.stats.unitChecks;

    for (let version = 2; version <= 21; version++) {
      await change(CARD, version, version === 21 ? UNDECLARED : CLEAN);
    }
    await waitFor(() => codes(CARD)?.includes('AVX_W03'), TIMEOUT);
    expect(c.diagnostics.stats.unitChecks - before).toBe(1);
    expect(latest(CARD).version).toBe(21);
  });

  it('shows style compiler problems in the stylesheet', async () => {
    fixture.write('avenx.config.json', { style: { preprocessor: 'less' } });
    fixture.write(CARD_CSS, '<@global>\n  .x { color: red; }\n</@global>\n');
    await start();
    await open(CARD, CLEAN);
    await open(CARD_CSS, '<@global>\n  .x { color: red; }\n</@global>\n', 'css');
    await waitFor(() => codes(CARD_CSS)?.includes('AVX_W24'), TIMEOUT);
    expect(codes(CARD) ?? []).not.toContain('AVX_W24');
  });

  it('shows what only the whole application reveals', async () => {
    await start();
    await open(HOME, '<state unused="1" />\n<h1>Home</h1>\n');
    await waitFor(() => codes(HOME)?.includes('AVX_W40'), TIMEOUT);
  });

  it('checks the project again on save', async () => {
    const c = await start();
    await open(CARD, CLEAN);
    await waitFor(() => c.diagnostics.stats.projectChecks > 0, TIMEOUT);
    const before = c.diagnostics.stats.projectChecks;
    await session.client.sendNotification(DidSaveTextDocumentNotification.type, {
      textDocument: { uri: fixture.uri(CARD) },
    });
    await waitFor(() => c.diagnostics.stats.projectChecks > before, TIMEOUT);
  });

  it('clears the diagnostics of a closed document', async () => {
    await start();
    await open(CARD, UNDECLARED);
    await waitFor(() => codes(CARD)?.length, TIMEOUT);
    await session.client.sendNotification(DidCloseTextDocumentNotification.type, {
      textDocument: { uri: fixture.uri(CARD) },
    });
    await waitFor(() => latest(CARD).diagnostics.length === 0, TIMEOUT);
  });

  it('clears the diagnostics of a deleted file', async () => {
    await start();
    await open(CARD, UNDECLARED);
    await waitFor(() => codes(CARD)?.length, TIMEOUT);
    fixture.remove(CARD);
    await session.client.sendNotification(DidChangeWatchedFilesNotification.type, {
      changes: [{ uri: fixture.uri(CARD), type: FileChangeType.Deleted }],
    });
    await waitFor(() => latest(CARD).diagnostics.length === 0, TIMEOUT);
  });
});

describe('pull diagnostics', () => {
  it('answers textDocument/diagnostic and does not push', async () => {
    await start({ textDocument: { diagnostic: {} } });
    await open(CARD, UNDECLARED);
    const report = await session.client.sendRequest(DocumentDiagnosticRequest.type, {
      textDocument: { uri: fixture.uri(CARD) },
    });
    expect(report.kind).toBe('full');
    expect(report.items.map((d) => d.code)).toEqual(['AVX_W03']);
    expect(published.has(fixture.uri(CARD))).toBe(false);
  });

  it('waits for the scheduled check instead of running another', async () => {
    const c = await start({ textDocument: { diagnostic: {} }, workspace: { diagnostics: { refreshSupport: true } } });
    await open(CARD, CLEAN);
    await change(CARD, 2, UNDECLARED);
    const before = c.diagnostics.stats.unitChecks;
    const report = await session.client.sendRequest(DocumentDiagnosticRequest.type, {
      textDocument: { uri: fixture.uri(CARD) },
    });
    expect(report.items.map((d) => d.code)).toEqual(['AVX_W03']);
    expect(c.diagnostics.stats.unitChecks - before).toBe(1);
  });

  it('returns nothing for documents outside a project', async () => {
    await start({ textDocument: { diagnostic: {} } });
    const report = await session.client.sendRequest(DocumentDiagnosticRequest.type, {
      textDocument: { uri: 'untitled:Untitled-1' },
    });
    expect(report.items).toEqual([]);
  });
});

describe('syntax errors in action and resource bodies', () => {
  const BROKEN =
    '<state count="0" />\n\n<action name="inc">\n  count = ;\n</action>\n\n<button @click="inc()">{{ count }}</button>\n';
  const FIXED = BROKEN.replace('count = ;', 'count = count + 1;');
  const expected = {
    code: 'AVX_LS01',
    source: 'avenx',
    severity: DiagnosticSeverity.Error,
    message: 'Unexpected token',
    range: { start: { line: 3, character: 10 }, end: { line: 3, character: 11 } },
  };

  it('pushes one error at the token while typing, and clears it once the body parses', async () => {
    await start();
    await open(CARD, FIXED);
    await waitFor(() => latest(CARD), TIMEOUT);
    expect(latest(CARD).diagnostics).toEqual([]);

    await change(CARD, 2, BROKEN);
    await waitFor(() => latest(CARD).version === 2 && codes(CARD).includes('AVX_LS01'), TIMEOUT);
    expect(latest(CARD).diagnostics).toEqual([expect.objectContaining(expected)]);
    expect(latest(CARD).diagnostics[0].codeDescription.href).toContain('#codes-of-the-server');

    await change(CARD, 3, FIXED);
    await waitFor(() => latest(CARD).version === 3 && codes(CARD).length === 0, TIMEOUT);
  });

  it('answers a pull with the same error', async () => {
    await start({ textDocument: { diagnostic: {} } });
    await open(CARD, BROKEN);
    const report = await session.client.sendRequest(DocumentDiagnosticRequest.type, {
      textDocument: { uri: fixture.uri(CARD) },
    });
    expect(report.items).toEqual([expect.objectContaining(expected)]);
  });

  it('leaves template expressions to AVX_R32', async () => {
    await start();
    await open(
      CARD,
      '<state a="1" />\n<action name="ok">\n  await save();\n  return a;\n</action>\n<p @click="ok()">{{ a + }}</p>\n',
    );
    await waitFor(() => codes(CARD)?.length, TIMEOUT);
    expect(codes(CARD)).toEqual(['AVX_R32']);
  });

  it('follows avenx.diagnostics.enable', async () => {
    avenxSettings = { diagnostics: { enable: false } };
    await start({ workspace: { configuration: true } });
    await open(CARD, BROKEN);
    await waitFor(() => latest(CARD), TIMEOUT);
    expect(latest(CARD).diagnostics).toEqual([]);
  });
});

describe('static checks of avenx-core/tooling', () => {
  const PAGE = '<state a="1" />\n<div>\n  <img src="x.png">\n  <userCard></userCard>\n  <p>{{ a }}</p>\n</div>\n';
  const SETTINGS_CAPABILITIES = { workspace: { configuration: true } };

  beforeEach(() => {
    fixture.write('src/components/user-card.component.js', '<p>card</p>\n');
  });

  /**
   * The bundled avenx-core (1.0.0-rc.1) has no findAccessibilityIssues: give
   * the project's core one in avenx-core's shape, and let its compiler report
   * the same <img> the way main does (template-relative line, code frame).
   * @param {object} c The feature context.
   */
  async function withAccessibilityCheck(c) {
    const { core } = c.projects.all()[0];
    core.accessibilityIssues = (text) => {
      const lines = text.split('\n');
      const line = lines.findIndex((l) => l.includes('<img')) + 1;
      if (line === 0) {
        return [];
      }
      const column = lines[line - 1].indexOf('<img') + 1;
      return [
        { code: 'AVX_W65', message: '<img> is missing an alt attribute.', remedy: 'Add alt.', line, column, length: 4 },
      ];
    };
    const checker = await core.checker();
    const checkUnit = checker.checkUnit.bind(checker);
    checker.checkUnit = (options) => [
      ...checkUnit(options),
      {
        origin: 'unit',
        file: options.filePath,
        code: 'AVX_W65',
        severity: 'warning',
        message: '<img> element is missing an alt attribute (in component <Home>).',
        line: 2,
        column: 3,
        frame: ' 1 | <div>\n 2 |   <img src="x.png">\n   |   ^^^\n 3 |   <userCard></userCard>',
      },
    ];
  }

  it('reports an <img> without alt on its exact range, once', async () => {
    const c = await start(SETTINGS_CAPABILITIES);
    await withAccessibilityCheck(c);
    await open(HOME, PAGE);
    await waitFor(() => codes(HOME)?.includes('AVX_W65'), TIMEOUT);

    const found = latest(HOME).diagnostics.filter((d) => d.code === 'AVX_W65');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      severity: DiagnosticSeverity.Warning,
      source: 'avenx',
      range: { start: { line: 2, character: 2 }, end: { line: 2, character: 6 } },
    });
  });

  it('reports a component tag in the wrong casing with the expected name', async () => {
    await start(SETTINGS_CAPABILITIES);
    await open(HOME, PAGE);
    await waitFor(() => codes(HOME)?.includes('component-tag-naming'), TIMEOUT);

    const diagnostic = latest(HOME).diagnostics.find((d) => d.code === 'component-tag-naming');
    expect(diagnostic).toMatchObject({
      severity: DiagnosticSeverity.Warning,
      source: 'avenx',
      message: 'Avenx component <userCard> must use PascalCase: <UserCard>.',
      range: { start: { line: 3, character: 3 }, end: { line: 3, character: 11 } },
      data: { tagName: 'userCard', expectedName: 'UserCard' },
    });
  });

  it('removes and restores the checks when the settings change, without restart', async () => {
    const c = await start(SETTINGS_CAPABILITIES);
    await withAccessibilityCheck(c);
    await open(HOME, PAGE);
    await waitFor(() => codes(HOME)?.includes('component-tag-naming') && codes(HOME).includes('AVX_W65'), TIMEOUT);

    avenxSettings = { diagnostics: { accessibility: false, componentTagNaming: false } };
    await session.client.sendNotification(DidChangeConfigurationNotification.type, { settings: null });
    await waitFor(() => !codes(HOME).includes('component-tag-naming'), TIMEOUT);
    // With the setting off, what the compiler itself reports stays.
    expect(latest(HOME).diagnostics.filter((d) => d.code === 'AVX_W65')).toEqual([
      expect.objectContaining({ range: expect.objectContaining({ start: { line: 2, character: 2 } }) }),
    ]);

    avenxSettings = { diagnostics: { componentTagNaming: true } };
    await session.client.sendNotification(DidChangeConfigurationNotification.type, { settings: null });
    await waitFor(() => codes(HOME).includes('component-tag-naming'), TIMEOUT);
  });
});

describe('editor settings', () => {
  const CONFIGURATION = { workspace: { configuration: true } };
  const settingsChanged = () =>
    session.client.sendNotification(DidChangeConfigurationNotification.type, { settings: null });

  it('turns all diagnostics off and on with avenx.diagnostics.enable, without restart', async () => {
    const c = await start(CONFIGURATION);
    await open(CARD, UNDECLARED);
    await waitFor(() => codes(CARD)?.includes('AVX_W03'), TIMEOUT);

    avenxSettings = { diagnostics: { enable: false } };
    await settingsChanged();
    await waitFor(() => latest(CARD).diagnostics.length === 0, TIMEOUT);

    // Off: edits and saves run no checks.
    const before = { ...c.diagnostics.stats };
    await change(CARD, 2, UNDECLARED.replace('missing', 'other'));
    await session.client.sendNotification(DidSaveTextDocumentNotification.type, {
      textDocument: { uri: fixture.uri(CARD) },
    });
    await waitFor(() => latest(CARD).version === 2, TIMEOUT);
    expect(latest(CARD).diagnostics).toEqual([]);
    expect(c.diagnostics.stats).toEqual(before);

    avenxSettings = { diagnostics: { enable: true } };
    await settingsChanged();
    await waitFor(() => codes(CARD)?.includes('AVX_W03'), TIMEOUT);
  });

  it('starts with diagnostics off when the setting says so', async () => {
    avenxSettings = { diagnostics: { enable: false } };
    const c = await start(CONFIGURATION);
    await open(CARD, UNDECLARED);
    await waitFor(() => latest(CARD), TIMEOUT);
    expect(latest(CARD).diagnostics).toEqual([]);
    expect(c.diagnostics.stats).toEqual({ unitChecks: 0, projectChecks: 0 });
  });

  it('pulls nothing while diagnostics are off', async () => {
    avenxSettings = { diagnostics: { enable: false } };
    await start({ ...CONFIGURATION, textDocument: { diagnostic: {} } });
    await open(CARD, UNDECLARED);
    const report = await session.client.sendRequest(DocumentDiagnosticRequest.type, {
      textDocument: { uri: fixture.uri(CARD) },
    });
    expect(report.items).toEqual([]);
  });

  it('waits avenx.diagnostics.debounceMs after an edit, and takes a new value without restart', async () => {
    avenxSettings = { diagnostics: { debounceMs: 3000 } };
    const c = await start(CONFIGURATION);
    await open(CARD, CLEAN);
    // The project check runs in a worker and publishes when it is done: wait
    // for it, or its publication (with the current version) looks like the unit check's.
    await waitFor(() => latest(CARD) && c.diagnostics.stats.projectChecks > 0, TIMEOUT);

    await change(CARD, 2, UNDECLARED);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(latest(CARD).version).toBe(1); // still waiting

    avenxSettings = { diagnostics: { debounceMs: 0 } };
    await settingsChanged();
    await waitFor(() => codes(CARD)?.includes('AVX_W03'), 2000);
    expect(c.diagnostics.debounceMs).toBeNull();
  });
});

describe('cross-file checks of a component and its stylesheet', () => {
  const TEMPLATE =
    '<state a="1" />\n<div @css box>\n  <p @css title>{{ a }}</p>\n  <VirtualList></VirtualList>\n</div>\n';
  const STYLES =
    '<@global>\n  .x { color: red; }\n</@global>\n<@css>\n  box { color: red; }\n  title { color: blue; }\n</@css>\n';

  beforeEach(() => {
    fixture.write(CARD, TEMPLATE);
    fixture.write(CARD_CSS, STYLES);
  });

  const w49 = () => latest(CARD)?.diagnostics.filter((d) => d.code === 'AVX_W49') ?? [];

  it('updates the template when a block is renamed in the stylesheet', async () => {
    await start();
    await open(CARD, TEMPLATE);
    await open(CARD_CSS, STYLES, 'css');
    await waitFor(() => latest(CARD) && latest(CARD_CSS), TIMEOUT);
    expect(latest(CARD).diagnostics).toEqual([]);
    expect(latest(CARD_CSS).diagnostics).toEqual([]);

    await change(CARD_CSS, 2, STYLES.replace('title {', 'heading {'));
    await waitFor(() => w49().length === 1, TIMEOUT);
    expect(w49()[0]).toMatchObject({
      severity: DiagnosticSeverity.Warning,
      range: { start: { line: 2, character: 10 }, end: { line: 2, character: 15 } },
    });
    expect(latest(CARD).version).toBe(1); // the template was not edited
    // The renamed block is now unused.
    await waitFor(() => latest(CARD_CSS).diagnostics.some((d) => d.code === 'AVX_W55'), TIMEOUT);

    await change(CARD_CSS, 3, STYLES);
    await waitFor(() => w49().length === 0 && latest(CARD_CSS).diagnostics.length === 0, TIMEOUT);
  });

  it('greys out a block nothing uses, and stays quiet about <@global> and built-in components', async () => {
    const styles = STYLES.replace('</@css>', '  unused {\n    color: green;\n  }\n</@css>');
    await start();
    await open(CARD, TEMPLATE);
    await open(CARD_CSS, styles, 'css');
    await waitFor(() => latest(CARD_CSS)?.diagnostics.length, TIMEOUT);

    expect(latest(CARD_CSS).diagnostics).toEqual([
      expect.objectContaining({
        code: 'AVX_W55',
        severity: DiagnosticSeverity.Hint,
        tags: [DiagnosticTag.Unnecessary],
        range: { start: { line: 6, character: 2 }, end: { line: 8, character: 3 } },
      }),
    ]);
    expect(latest(CARD).diagnostics).toEqual([]);
  });

  it('reports a component tag that resolves to nothing', async () => {
    await start();
    await open(CARD, TEMPLATE.replace('<VirtualList></VirtualList>', '<Missing />'));
    await waitFor(() => codes(CARD)?.includes('AVX_W46'), TIMEOUT);
    expect(latest(CARD).diagnostics.find((d) => d.code === 'AVX_W46').range).toEqual({
      start: { line: 3, character: 3 },
      end: { line: 3, character: 10 },
    });
  });

  it('checks the open template again when the closed stylesheet changes on disk', async () => {
    await start();
    await open(CARD, TEMPLATE);
    await waitFor(() => latest(CARD), TIMEOUT);
    expect(w49()).toEqual([]);

    fixture.write(CARD_CSS, STYLES.replace('box {', 'frame {'));
    await session.client.sendNotification(DidChangeWatchedFilesNotification.type, {
      changes: [{ uri: fixture.uri(CARD_CSS), type: FileChangeType.Changed }],
    });
    await waitFor(() => w49().length === 1, TIMEOUT);
    expect(w49()[0].range.start).toEqual({ line: 1, character: 10 });
  });
});

describe('files changed outside the editor', () => {
  const FILES = {
    bridge: 'src/global/session.bridge.js',
    guard: 'src/guards/auth.guard.js',
    app: 'src/main.app.js',
  };

  beforeEach(() => {
    fixture.write(
      FILES.bridge,
      "import { bridge } from 'avenx-core/runtime';\nexport default bridge({ state: { value: '' } });\n",
    );
    fixture.write(
      FILES.guard,
      "import { AvenxGuard } from 'avenx-core/runtime';\nexport default class AuthGuard extends AvenxGuard {}\n",
    );
    fixture.write(FILES.app, "import { AvenxApp } from 'avenx-core/runtime';\nnew AvenxApp({ target: '#app' });\n");
  });

  const notify = (type, ...relatives) =>
    session.client.sendNotification(DidChangeWatchedFilesNotification.type, {
      changes: relatives.map((relative) => ({ uri: fixture.uri(relative), type })),
    });

  // The check of the whole application reads them; a closed one that changes
  // on disk (git checkout, another editor) must not leave its results stale.
  it.each(Object.entries(FILES))('checks the project again when a closed %s file changes', async (_, relative) => {
    const c = await start();
    await open(CARD, CLEAN);
    await waitFor(() => c.diagnostics.stats.projectChecks > 0 && latest(CARD), TIMEOUT);
    const before = c.diagnostics.stats.projectChecks;
    fixture.write(relative, `${readFileSync(fixture.path(relative), 'utf8')}// changed\n`);
    await notify(FileChangeType.Changed, relative);
    await waitFor(() => c.diagnostics.stats.projectChecks > before, TIMEOUT);
  });

  it('checks nothing for 1 000 creates below node_modules', async () => {
    const c = await start();
    await open(CARD, CLEAN);
    await waitFor(() => c.diagnostics.stats.projectChecks > 0 && latest(CARD), TIMEOUT);
    const before = { ...c.diagnostics.stats };
    const paths = Array.from({ length: 1000 }, (_, i) => `node_modules/pkg-${i}/index.component.js`);
    await notify(FileChangeType.Created, ...paths);
    await notify(FileChangeType.Changed, ...paths);
    // Past the batch window, the model's queue and a debounce window: anything scheduled would have run.
    await new Promise((resolve) => setTimeout(resolve, WATCH_BATCH_MS + 50));
    await c.projects.ready();
    await new Promise((resolve) => setTimeout(resolve, DEFAULT_DEBOUNCE_MS + 100));
    expect(c.diagnostics.stats).toEqual(before);
  });
});
