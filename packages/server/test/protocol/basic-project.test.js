// Protocol tests: the real server with all its features over its stdio
// transport, an LSP client, and test/fixtures/basic-project. Cursor positions
// are marked with `|` in a snippet of the fixture file.
import { readFileSync, realpathSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CodeActionRequest,
  CompletionRequest,
  DefinitionRequest,
  DiagnosticSeverity,
  DocumentLinkRequest,
  DocumentSymbolRequest,
  HoverRequest,
  ReferencesRequest,
  RenameRequest,
  SemanticTokensRequest,
} from 'vscode-languageserver/node';
import { AVENX_CORE_DIR, cursorIn, startProject } from '../helpers/project.js';

/** The diagnostic each broken file of the fixture project has, and nothing else. */
const BROKEN = {
  'src/components/broken/undeclared.component.js': { code: 'AVX_W03', line: 3, message: /"missing"/ },
  // CRLF line endings (see .gitattributes): the same column as in the LF undeclared.component.js
  // (where avenx-core's caret points), not shifted by the CRs of earlier lines.
  'src/components/broken/crlf-undeclared.component.js': {
    code: 'AVX_W03',
    line: 8,
    character: 7,
    message: /"missing"/,
  },
  'src/components/broken/unclosed.component.js': { code: 'AVX_W54', line: 3, message: /Unterminated interpolation/ },
  'src/components/broken/unknown-block.component.js': { code: 'AVX_W49', line: 1, message: /"missing-block"/ },
  'src/pages/broken.page.js': { code: 'AVX_W46', line: 4, message: /<NotAComponent>/ },
  'src/components/broken/action-syntax.component.js': {
    code: 'AVX_LS01',
    line: 3,
    character: 12,
    severity: DiagnosticSeverity.Error,
    message: /^Unexpected token$/,
  },
};

let session;
const file = (uri) => session.fixture.file(uri);
const range = (startLine, startCharacter, endLine, endCharacter) => ({
  start: { line: startLine, character: startCharacter },
  end: { line: endLine, character: endCharacter },
});

beforeAll(async () => {
  session = await startProject();
}, 30000);
afterAll(() => session?.close());

describe('basic-project', () => {
  it('advertises the features it implements', () => {
    expect(session.initializeResult.serverInfo.name).toBe('avenx-language-server');
    expect(session.initializeResult.capabilities).toMatchObject({
      completionProvider: expect.any(Object),
      hoverProvider: true,
      definitionProvider: true,
      referencesProvider: true,
      renameProvider: expect.anything(),
      linkedEditingRangeProvider: true,
      documentLinkProvider: { resolveProvider: false },
      documentSymbolProvider: true,
      diagnosticProvider: expect.objectContaining({ identifier: 'avenx' }),
    });
  });

  // Set by the nightly compatibility workflow to a published avenx-core.
  it.runIf(AVENX_CORE_DIR)('loads the avenx-core of AVENX_CORE_DIR as the workspace avenx-core', async () => {
    const { projects } = await session.client.sendRequest('avenx/status', {});
    const expected = JSON.parse(readFileSync(`${AVENX_CORE_DIR}/package.json`, 'utf8')).version;
    expect(projects).toHaveLength(1);
    expect(projects[0].avenxCore).toMatchObject({ source: 'workspace', version: expected });
    expect(realpathSync(new URL(projects[0].avenxCore.uri))).toBe(realpathSync(AVENX_CORE_DIR));
  });

  describe('diagnostics', () => {
    it('reports nothing in the files avenx init and avenx generate wrote', async () => {
      for (const name of [
        'counter.component.js',
        'user-card.component.js',
        'home.page.js',
        'counter.component.css',
        'crlf-counter.component.js',
        'crlf-counter.component.css',
      ]) {
        const { uri } = await session.openFixture(name);
        expect(await session.diagnostics(uri), name).toEqual([]);
      }
    });

    it.each(Object.entries(BROKEN))('reports the one problem of %s', async (name, expected) => {
      const { uri } = await session.openFixture(name);
      const diagnostics = await session.diagnostics(uri);
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({
        code: expected.code,
        source: 'avenx',
        severity: expected.severity ?? DiagnosticSeverity.Warning,
        range: {
          start: { line: expected.line, ...(expected.character !== undefined && { character: expected.character }) },
        },
      });
      expect(diagnostics[0].message).toMatch(expected.message);
    });

    it('follows the editor text, not the file on disk', async () => {
      const { uri } = await session.openFixture('undeclared.component.js', {
        text: '<state count="0" missing="1" />\n\n<div>\n    <p>{{ missing }}</p>\n</div>\n',
      });
      expect(await session.diagnostics(uri)).toEqual([]);
    });
  });

  describe('completion', () => {
    it('offers state and actions inside an interpolation', async () => {
      const { textDocument, position } = await session.openFixture('counter.component.js', {
        at: 'Current count: {{ co|unt }}',
      });
      const { items } = await session.request(CompletionRequest.type, { textDocument, position });
      expect(items.map((item) => item.label)).toEqual(expect.arrayContaining(['count', 'reset()', 'notify()']));
    });

    it('offers the components of the project as tags', async () => {
      const { textDocument, position } = await session.openFixture('home.page.js', {
        text: '<div>\n    <|\n</div>\n',
      });
      const { items } = await session.request(CompletionRequest.type, { textDocument, position });
      expect(items.map((item) => item.label)).toEqual(expect.arrayContaining(['Counter', 'UserCard', '@if', '@for']));
    });
  });

  describe('hover', () => {
    it('shows the type and initial value of a state key', async () => {
      const { textDocument, position } = await session.openFixture('counter.component.js', {
        at: 'Current count: {{ co|unt }}',
      });
      const hover = await session.request(HoverRequest.type, { textDocument, position });
      expect(hover.contents.value).toContain('(state) count: number = 0');
      expect(hover.range).toEqual(range(13, 35, 13, 40));
    });

    it('shows where a component tag comes from', async () => {
      const { textDocument, position } = await session.openFixture('home.page.js', { at: '<Coun|ter />' });
      const hover = await session.request(HoverRequest.type, { textDocument, position });
      expect(hover.contents.value).toContain('`<Counter>` · Avenx component');
      expect(hover.contents.value).toContain('src/components/counter/counter.component.js');
    });
  });

  describe('navigation', () => {
    it('goes from a template expression to the state declaration', async () => {
      const { textDocument, position } = await session.openFixture('counter.component.js', {
        at: 'Current count: {{ co|unt }}',
      });
      const [location] = await session.request(DefinitionRequest.type, { textDocument, position });
      expect(file(location.uri)).toBe('src/components/counter/counter.component.js');
      expect(location.range).toEqual(range(0, 7, 0, 12));
    });

    it('goes from a component tag to the component file', async () => {
      const { textDocument, position } = await session.openFixture('home.page.js', { at: '<User|Card />' });
      const [location] = await session.request(DefinitionRequest.type, { textDocument, position });
      expect(file(location.uri)).toBe('src/components/user-card/user-card.component.js');
    });

    it('goes from an @css name to the style block in the stylesheet', async () => {
      const { textDocument, position } = await session.openFixture('counter.component.js', {
        at: '<h1 @css ti|tle>',
      });
      const [location] = await session.request(DefinitionRequest.type, { textDocument, position });
      expect(file(location.uri)).toBe('src/components/counter/counter.component.css');
      expect(location.range).toEqual(range(15, 4, 15, 9));
    });

    it('finds the declaration and the uses of an action', async () => {
      const { textDocument, position } = await session.openFixture('counter.component.js', {
        at: '<action name="re|set">',
      });
      const locations = await session.request(ReferencesRequest.type, {
        textDocument,
        position,
        context: { includeDeclaration: true },
      });
      expect(locations.map((location) => location.range)).toEqual([range(2, 14, 2, 19), range(15, 32, 15, 37)]);
    });

    it('goes from a bridge member in a template or action to the bridge', async () => {
      const bridgeFile = 'src/global/session.bridge.js';
      const bridge = readFileSync(session.fixture.path(bridgeFile), 'utf8');
      for (const [at, declared] of [
        ['{{ session.val|ue }}', '    |value:'],
        ["session.set|Value('card')", '  |setValue(newValue)'],
      ]) {
        const { textDocument, position } = await session.openFixture('user-card.component.js', { at });
        const [location] = await session.request(DefinitionRequest.type, { textDocument, position });
        expect(file(location.uri)).toBe(bridgeFile);
        expect(location.range.start).toEqual(cursorIn(bridge, declared));
      }
    });

    it('goes from an import in main.app.js to the guard', async () => {
      const { textDocument, position } = await session.openFixture('main.app.js', { at: 'import Auth|Guard' });
      const [location] = await session.request(DefinitionRequest.type, { textDocument, position });
      expect(file(location.uri)).toBe('src/guards/auth.guard.js');
    });

    it('links every relative import to its file, but not packages', async () => {
      const { textDocument } = await session.openFixture('main.app.js');
      const links = await session.request(DocumentLinkRequest.type, { textDocument });
      expect(links.map((link) => file(link.target))).toEqual([
        'src/components/counter/counter.component.js',
        'src/components/user-card/user-card.component.js',
        'src/guards/auth.guard.js',
      ]);
      expect(links[0].range).toEqual(range(1, 21, 1, 62));

      const card = await session.openFixture('user-card.component.js');
      const [bridge] = await session.request(DocumentLinkRequest.type, { textDocument: card.textDocument });
      expect(file(bridge.target)).toBe('src/global/session.bridge.js');
    });
  });

  it('describes a bridge member on hover', async () => {
    const { textDocument, position } = await session.openFixture('user-card.component.js', {
      at: "session.set|Value('card')",
    });
    const hover = await session.request(HoverRequest.type, { textDocument, position });
    expect(hover.contents.value).toContain('(bridge action) session.setValue(newValue)');
    expect(hover.contents.value).toContain('Declared in `src/global/session.bridge.js`.');
  });

  it('renames an action in its declaration and its uses', async () => {
    const { uri, textDocument, position } = await session.openFixture('counter.component.js', {
      at: '@click="re|set()"',
    });
    const edit = await session.request(RenameRequest.type, { textDocument, position, newName: 'clear' });
    expect(edit.changes[uri]).toEqual([
      { range: range(2, 14, 2, 19), newText: 'clear' },
      { range: range(15, 32, 15, 37), newText: 'clear' },
    ]);
  });

  it('outlines the declarations and the template', async () => {
    const { textDocument } = await session.openFixture('counter.component.js');
    const symbols = await session.request(DocumentSymbolRequest.type, { textDocument });
    expect(symbols.map((symbol) => symbol.name)).toEqual(['State', 'count', 'reset', 'notify', 'Template']);
  });

  it('colours the template', async () => {
    const { textDocument } = await session.openFixture('counter.component.js');
    const tokens = await session.request(SemanticTokensRequest.type, { textDocument });
    expect(tokens.data.length).toBeGreaterThan(0);
    expect(tokens.data.length % 5).toBe(0);
  });

  it('offers quick fixes for a diagnostic', async () => {
    const { uri, textDocument } = await session.openFixture('undeclared.component.js');
    const diagnostics = await session.diagnostics(uri);
    const actions = await session.request(CodeActionRequest.type, {
      textDocument,
      range: diagnostics[0].range,
      context: { diagnostics },
    });
    expect(actions.map((action) => action.title)).toEqual(
      expect.arrayContaining(['Add missing to <state>', 'Disable AVX_W03 in avenx.config.json']),
    );
  });
});
