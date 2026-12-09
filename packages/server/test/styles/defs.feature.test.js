// @def design tokens over a real LSP connection (in-process): completion,
// hover, navigation, rename, semantic tokens, quick fixes, workspace symbols.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CodeActionRequest,
  CompletionItemKind,
  CompletionRequest,
  DefinitionRequest,
  DiagnosticSeverity,
  DidChangeWatchedFilesNotification,
  DidOpenTextDocumentNotification,
  FileChangeType,
  HoverRequest,
  PrepareRenameRequest,
  ReferencesRequest,
  RenameRequest,
  SemanticTokensRequest,
  SymbolKind,
  WorkspaceSymbolRequest,
} from 'vscode-languageserver/node';
import { codeActionsFeature } from '../../src/features/codeActions.js';
import { completionFeature } from '../../src/features/completion.js';
import { documentsFeature } from '../../src/features/documents.js';
import { hoverFeature } from '../../src/features/hover.js';
import { navigationFeature } from '../../src/features/navigation.js';
import { outlineFeature } from '../../src/features/outline.js';
import { projectsFeature } from '../../src/features/projects.js';
import { renameFeature } from '../../src/features/rename.js';
import { semanticTokensFeature } from '../../src/features/semanticTokens.js';
import { TOKEN_TYPES } from '../../src/highlighting/tokens.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';
import { startProject } from '../helpers/project.js';

const THEME_CSS = 'src/components/theme/theme.component.css';
const CARD_CSS = 'src/components/card/card.component.css';
const HOME_CSS = 'src/pages/home.page.css';

const THEME =
  '<@global>\n  @def primary #6366f1;\n  @def dark #1e1b4b;\n</@global>\n<@css>\n  box {\n    color: @primary;\n  }\n</@css>\n';
const CARD =
  '<@css>\n  box {\n    background: @primary;\n    color: @dark;\n    @media (max-width: 1px) {\n      color: @primary;\n    }\n  }\n</@css>\n';
const HOME = '<@global>\n  @def primary #000000;\n</@global>\n<@css>\n  main {\n    color: @primary;\n  }\n</@css>\n';

let fixture;
let session;

beforeEach(() => {
  fixture = createFixture({
    'avenx.config.json': {},
    'src/components/theme/theme.component.js': '<div @css box></div>\n',
    [THEME_CSS]: THEME,
    'src/components/card/card.component.js': '<div @css box></div>\n',
    [CARD_CSS]: CARD,
    'src/pages/home.page.js': '<main @css main></main>\n',
    [HOME_CSS]: HOME,
  });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start() {
  session = startInProcess({
    features: [
      documentsFeature,
      projectsFeature,
      completionFeature,
      hoverFeature,
      navigationFeature,
      renameFeature,
      semanticTokensFeature,
      codeActionsFeature,
      outlineFeature,
    ],
  });
  await session.initialize({
    capabilities: { textDocument: { hover: { contentFormat: ['markdown'] } } },
    workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }],
  });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
}

/** Opens a file (its text on disk unless given) and returns the position of `at`'s `|` in it. */
async function open(relative, at, text = FILES[relative]) {
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(relative), languageId: 'avenx', version: 1, text },
  });
  const textDocument = { uri: fixture.uri(relative) };
  if (!at) {
    return { textDocument };
  }
  const offset = text.indexOf(at.replace('|', '')) + at.indexOf('|');
  const lines = text.slice(0, offset).split('\n');
  return { textDocument, position: { line: lines.length - 1, character: lines.at(-1).length } };
}

const FILES = { [THEME_CSS]: THEME, [CARD_CSS]: CARD, [HOME_CSS]: HOME };

/** `relative:line:character` of each location. */
const where = (locations) =>
  (locations ?? []).map(({ uri, range }) => {
    const relative = decodeURIComponent(uri)
      .slice(decodeURIComponent(fixture.uri('')).length)
      .replace(/^\//, '');
    return `${relative}:${range.start.line}:${range.start.character}`;
  });

const labels = (result) => (result?.items ?? result ?? []).map((item) => item.label);

describe('@def tokens', () => {
  it('completes the tokens of every stylesheet after @, also where none is declared', async () => {
    await start();
    const params = await open(CARD_CSS, 'background: @|primary');
    const result = await session.client.sendRequest(CompletionRequest.type, params);
    expect(labels(result)).toEqual(['@dark', '@primary']);
    const primary = result.items.find((item) => item.label === '@primary');
    expect(primary).toMatchObject({
      kind: CompletionItemKind.Color,
      detail: '#000000', // the page's, processed last
      labelDetails: { description: 'src/pages/home.page.css (+1)' },
    });
    // The typed `@primary` is replaced as a whole, from its `@`.
    expect(primary.textEdit.range).toEqual({
      start: { line: params.position.line, character: params.position.character - 1 },
      end: { line: params.position.line, character: params.position.character + 'primary'.length },
    });
  });

  it('offers no token where @def declares a new name, nor outside the sections', async () => {
    await start();
    const text = '<@global>\n  @def \n</@global>\n@\n';
    const inDeclaration = await open(THEME_CSS, '@def |', text);
    expect(labels(await session.client.sendRequest(CompletionRequest.type, inDeclaration))).toEqual([]);
    const outside = { ...inDeclaration, position: { line: 3, character: 1 } };
    expect(labels(await session.client.sendRequest(CompletionRequest.type, outside))).not.toContain('@primary');
  });

  it('hovers the value, a swatch and the declaring stylesheets', async () => {
    await start();
    const hover = await session.client.sendRequest(HoverRequest.type, await open(CARD_CSS, 'background: @pri|mary'));
    expect(hover.contents.value).toContain('`#000000`');
    expect(hover.contents.value).toContain('Declared in 2 stylesheets');
    expect(hover.contents.value).toContain('`src/components/theme/theme.component.css`');
    expect(hover.contents.value).toContain('data:image/svg+xml');
    expect(hover.range.start.character).toBe('    background: @'.length);
  });

  it('goes to every declaration and finds every use across stylesheets', async () => {
    await start();
    const params = await open(CARD_CSS, 'background: @pri|mary');
    expect(where(await session.client.sendRequest(DefinitionRequest.type, params))).toEqual([
      `${THEME_CSS}:1:7`,
      `${HOME_CSS}:1:7`,
    ]);
    const references = where(
      await session.client.sendRequest(ReferencesRequest.type, { ...params, context: { includeDeclaration: true } }),
    );
    expect(references.sort()).toEqual(
      [
        `${THEME_CSS}:1:7`,
        `${THEME_CSS}:6:12`,
        `${CARD_CSS}:2:17`,
        `${CARD_CSS}:5:14`,
        `${HOME_CSS}:1:7`,
        `${HOME_CSS}:5:12`,
      ].sort(),
    );
  });

  it('never treats @media, @keyframes and other at-rules as tokens', async () => {
    await start();
    const params = await open(CARD_CSS, '@me|dia');
    expect(await session.client.sendRequest(DefinitionRequest.type, params)).toBeNull();
    expect(await session.client.sendRequest(HoverRequest.type, params)).toBeNull();
  });

  it('renames a token in every stylesheet, declarations included', async () => {
    await start();
    const params = await open(CARD_CSS, 'background: @pri|mary');
    const prepared = await session.client.sendRequest(PrepareRenameRequest.type, params);
    expect(prepared).toMatchObject({ placeholder: 'primary' });

    const edit = await session.client.sendRequest(RenameRequest.type, { ...params, newName: '@brand' });
    const changed = Object.entries(edit.changes).map(([uri, edits]) => [
      where([{ uri, range: edits[0].range }])[0].split(':')[0],
      edits.length,
      [...new Set(edits.map((e) => e.newText))],
    ]);
    expect(changed.sort()).toEqual(
      [
        [CARD_CSS, 2, ['brand']],
        [HOME_CSS, 2, ['brand']],
        [THEME_CSS, 2, ['brand']],
      ].sort(),
    );
  });

  it('refuses to rename a token to an at-rule, a taken name or an invalid one', async () => {
    await start();
    const params = await open(CARD_CSS, 'background: @pri|mary');
    for (const [newName, message] of [
      ['media', /standard CSS at-rule/],
      ['dark', /already declared/],
      ['a b', /not a valid @def name/],
    ]) {
      await expect(session.client.sendRequest(RenameRequest.type, { ...params, newName })).rejects.toThrow(message);
    }
  });

  it('marks tokens declared elsewhere in the project as variables', async () => {
    await start();
    const { textDocument } = await open(CARD_CSS);
    const { data } = await session.client.sendRequest(SemanticTokensRequest.type, { textDocument });
    const types = data.filter((_, i) => i % 5 === 3).map((type) => TOKEN_TYPES[type]);
    expect(types.filter((type) => type === 'variable')).toHaveLength(3);
  });

  it('fixes AVX_W58 with its suggestion, or by declaring the token', async () => {
    await start();
    const text = CARD.replace('@dark', '@drak');
    const { textDocument } = await open(CARD_CSS, null, text);
    const line = 3;
    const diagnostic = {
      range: { start: { line, character: 11 }, end: { line, character: 16 } },
      severity: DiagnosticSeverity.Warning,
      source: 'avenx',
      code: 'AVX_W58',
      message:
        'Unresolved @def variable "@drak" in stylesheet "src/components/card/card.component.css". Did you mean "@dark"?',
    };
    const actions = await session.client.sendRequest(CodeActionRequest.type, {
      textDocument,
      range: diagnostic.range,
      context: { diagnostics: [diagnostic] },
    });
    const replace = actions.find((action) => action.title === 'Replace @drak with @dark');
    expect(replace.isPreferred).toBe(true);
    expect(replace.edit.changes[textDocument.uri]).toEqual([
      { range: { start: { line, character: 12 }, end: { line, character: 16 } }, newText: 'dark' },
    ]);
    const declare = actions.find((action) => action.title === 'Declare @drak in <@global>');
    expect(declare.edit.changes[textDocument.uri]).toEqual([
      {
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
        newText: '<@global>\n  @def drak initial;\n</@global>\n\n',
      },
    ]);
  });

  it('lists tokens as workspace symbols', async () => {
    await start();
    const symbols = await session.client.sendRequest(WorkspaceSymbolRequest.type, { query: 'primary' });
    const tokens = symbols.filter((symbol) => symbol.kind === SymbolKind.Constant);
    expect(tokens.map((symbol) => [symbol.name, symbol.containerName])).toEqual([
      ['@primary', THEME_CSS],
      ['@primary', HOME_CSS],
    ]);
  });

  it('follows edits of stylesheets that are not open (watched files)', async () => {
    await start();
    const params = await open(CARD_CSS, 'background: @|primary');
    fixture.write(THEME_CSS, THEME.replace('@def dark', '@def accent tomato;\n  @def dark'));
    await session.client.sendNotification(DidChangeWatchedFilesNotification.type, {
      changes: [{ uri: fixture.uri(THEME_CSS), type: FileChangeType.Changed }],
    });
    let found = [];
    await waitFor(async () => {
      found = labels(await session.client.sendRequest(CompletionRequest.type, params));
      return found.includes('@accent');
    });
    expect(found).toEqual(['@accent', '@dark', '@primary']);
  });
});

describe('@def tokens in the fixture project', () => {
  let project;
  afterEach(() => project?.close());

  it('completes primary, dark and white in a stylesheet that declares none of them', async () => {
    project = await startProject();
    const { textDocument, position } = await project.openFixture('crlf-counter.component.css', {
      text: '<@css>\n  container {\n    color: @|\n  }\n</@css>\n',
    });
    const result = await project.request(CompletionRequest.type, { textDocument, position });
    expect(labels(result)).toEqual(['@dark', '@primary', '@white']);
  });
});
