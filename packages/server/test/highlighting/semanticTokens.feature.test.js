// The semantic tokens feature over a real LSP connection (in-process).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DidChangeTextDocumentNotification,
  DidOpenTextDocumentNotification,
  SemanticTokensDeltaRequest,
  SemanticTokensRangeRequest,
  SemanticTokensRequest,
} from 'vscode-languageserver/node';
import { documentsFeature } from '../../src/features/documents.js';
import { projectsFeature } from '../../src/features/projects.js';
import { semanticTokensFeature } from '../../src/features/semanticTokens.js';
import { LEGEND, TOKEN_TYPES } from '../../src/highlighting/tokens.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

const CARD = 'src/components/user-card.component.js';
const CARD_TEXT = '<state count="0" />\n<action name="reset">count = 0;</action>\n<p>{{ count }} {{ reset }}</p>\n';

let fixture;
let session;

beforeEach(() => {
  fixture = createFixture({ 'avenx.config.json': {}, [CARD]: CARD_TEXT });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start() {
  session = startInProcess({ features: [documentsFeature, projectsFeature, semanticTokensFeature] });
  const result = await session.initialize({
    capabilities: {},
    workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }],
  });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(CARD), languageId: 'javascript', version: 1, text: CARD_TEXT },
  });
  return result;
}

const textDocument = () => ({ uri: fixture.uri(CARD) });

/** The token types of encoded data, in order. */
const types = (data) => data.filter((_, i) => i % 5 === 3).map((type) => TOKEN_TYPES[type]);

describe('semantic tokens feature', () => {
  it('advertises the legend, full with delta, and range', async () => {
    const { capabilities } = await start();
    expect(capabilities.semanticTokensProvider).toEqual({ legend: LEGEND, full: { delta: true }, range: true });
  });

  it('colors state keys and actions differently inside {{ }}', async () => {
    await start();
    const { data } = await session.client.sendRequest(SemanticTokensRequest.type, { textDocument: textDocument() });
    expect(types(data)).toEqual(['stateKey', 'action', 'stateKey', 'action']);
  });

  it('answers deltas against the previous result', async () => {
    await start();
    const first = await session.client.sendRequest(SemanticTokensRequest.type, { textDocument: textDocument() });
    expect(first.resultId).toBeDefined();

    const text = CARD_TEXT.replace('{{ reset }}', '{{ reset }} {{ count }}');
    await session.client.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri: fixture.uri(CARD), version: 2 },
      contentChanges: [{ text }],
    });
    const delta = await session.client.sendRequest(SemanticTokensDeltaRequest.type, {
      textDocument: textDocument(),
      previousResultId: first.resultId,
    });
    expect(delta.edits).toBeDefined();
    expect(delta.resultId).not.toBe(first.resultId);

    // An unknown result id gets the full tokens instead.
    const full = await session.client.sendRequest(SemanticTokensDeltaRequest.type, {
      textDocument: textDocument(),
      previousResultId: 'stale',
    });
    expect(types(full.data)).toEqual(['stateKey', 'action', 'stateKey', 'action', 'stateKey']);
  });

  it('answers a range', async () => {
    await start();
    const { data } = await session.client.sendRequest(SemanticTokensRangeRequest.type, {
      textDocument: textDocument(),
      range: { start: { line: 2, character: 0 }, end: { line: 3, character: 0 } },
    });
    expect(types(data)).toEqual(['stateKey', 'action']);
  });
});
