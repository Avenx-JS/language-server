// The diagnostics feature over a real LSP connection (in-process), with the
// bundled avenx-core.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConfigurationRequest,
  DiagnosticSeverity,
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
import { diagnosticsFeature } from '../../src/features/diagnostics.js';
import { documentsFeature } from '../../src/features/documents.js';
import { projectsFeature } from '../../src/features/projects.js';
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
      codeDescription: { href: expect.stringMatching(/^https:\/\/avenx-js\.com\//) },
    });
    expect(diagnostic.message).toMatch(/Undeclared variable or method "missing"/);
    expect(diagnostic.message).not.toContain('\u001b');

    await change(CARD, 2, CLEAN);
    await waitFor(() => latest(CARD).version === 2, TIMEOUT);
    expect(latest(CARD).diagnostics).toEqual([]);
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
