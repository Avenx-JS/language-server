// The outline feature over a real LSP connection (in-process).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DidOpenTextDocumentNotification,
  DocumentSymbolRequest,
  FoldingRangeRequest,
  SymbolKind,
  WorkspaceSymbolRequest,
} from 'vscode-languageserver/node';
import { documentsFeature } from '../../src/features/documents.js';
import { outlineFeature } from '../../src/features/outline.js';
import { projectsFeature } from '../../src/features/projects.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

const CARD = 'src/components/user-card.component.js';
const CARD_TEXT = '<state a="1" />\n<action name="refresh">\n  load();\n</action>\n<p>{{ a }}</p>\n';

let fixture;
let session;

beforeEach(() => {
  fixture = createFixture({
    'avenx.config.json': {},
    [CARD]: CARD_TEXT,
    'src/pages/home.page.js': '<action name="onMount">init();</action>\n<main></main>\n',
  });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start(capabilities = {}) {
  session = startInProcess({ features: [documentsFeature, projectsFeature, outlineFeature] });
  const result = await session.initialize({ capabilities, workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }] });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(CARD), languageId: 'javascript', version: 1, text: CARD_TEXT },
  });
  return result;
}

const textDocument = () => ({ uri: fixture.uri(CARD) });

describe('outline feature', () => {
  it('advertises symbols, folding and selection ranges', async () => {
    const { capabilities } = await start();
    expect(capabilities).toMatchObject({
      documentSymbolProvider: true,
      workspaceSymbolProvider: true,
      foldingRangeProvider: true,
      selectionRangeProvider: true,
    });
  });

  it('answers a hierarchical outline when the client supports it, else a flat one', async () => {
    await start({ textDocument: { documentSymbol: { hierarchicalDocumentSymbolSupport: true } } });
    const symbols = await session.client.sendRequest(DocumentSymbolRequest.type, { textDocument: textDocument() });
    expect(symbols.map((s) => s.name)).toEqual(['State', 'refresh', 'Template']);
    expect(symbols[0].children.map((s) => s.name)).toEqual(['a']);
    session.dispose();

    await start();
    const flat = await session.client.sendRequest(DocumentSymbolRequest.type, { textDocument: textDocument() });
    expect(flat.map((s) => s.name)).toEqual(['State', 'a', 'refresh', 'Template']);
    expect(flat[1]).toMatchObject({ containerName: 'State', location: { uri: fixture.uri(CARD) } });
  });

  it('folds the action body', async () => {
    await start();
    const ranges = await session.client.sendRequest(FoldingRangeRequest.type, { textDocument: textDocument() });
    expect(ranges).toEqual([{ startLine: 1, endLine: 2 }]);
  });

  it('finds components, pages and actions of the project', async () => {
    await start();
    const all = await session.client.sendRequest(WorkspaceSymbolRequest.type, { query: '' });
    expect(all.map((s) => `${s.containerName}/${s.name}/${s.kind}`).sort()).toEqual(
      [
        `component/UserCard/${SymbolKind.Class}`,
        `UserCard/refresh/${SymbolKind.Method}`,
        `page/Home/${SymbolKind.Module}`,
        `Home/onMount/${SymbolKind.Method}`,
      ].sort(),
    );
    const refresh = await session.client.sendRequest(WorkspaceSymbolRequest.type, { query: 'rfsh' });
    expect(refresh).toEqual([
      {
        name: 'refresh',
        kind: SymbolKind.Method,
        containerName: 'UserCard',
        location: {
          uri: fixture.uri(CARD),
          range: { start: { line: 1, character: 1 }, end: { line: 1, character: 7 } },
        },
      },
    ]);
  });
});
