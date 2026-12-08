// Linked editing over a real LSP connection (in-process).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DidOpenTextDocumentNotification, LinkedEditingRangeRequest } from 'vscode-languageserver/node';
import { documentsFeature } from '../../src/features/documents.js';
import { linkedEditingFeature, WORD_PATTERN } from '../../src/features/linkedEditing.js';
import { projectsFeature } from '../../src/features/projects.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

const CARD = 'src/components/card.component.js';

let fixture;
let session;

beforeEach(() => {
  fixture = createFixture({
    'avenx.config.json': {},
    [CARD]: '',
  });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start() {
  session = startInProcess({ features: [documentsFeature, projectsFeature, linkedEditingFeature] });
  const result = await session.initialize({ workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }] });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
  return result;
}

/** Opens `source` without its `^` and asks for linked editing at the `^`. */
async function linked(source, relative = CARD) {
  const offset = source.indexOf('^');
  const text = source.replace('^', '');
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(relative), languageId: 'avenx', version: 1, text },
  });
  const lines = text.slice(0, offset).split('\n');
  const position = { line: lines.length - 1, character: lines.at(-1).length };
  return session.client.sendRequest(LinkedEditingRangeRequest.type, {
    textDocument: { uri: fixture.uri(relative) },
    position,
  });
}

describe('linkedEditing feature', () => {
  it('advertises linkedEditingRangeProvider', async () => {
    const { capabilities } = await start();
    expect(capabilities.linkedEditingRangeProvider).toBe(true);
  });

  it('returns both tag-name ranges and the wordPattern', async () => {
    await start();
    const result = await linked('<user-^card>hi</user-card>\n');
    expect(result).toEqual({
      ranges: [
        { start: { line: 0, character: 1 }, end: { line: 0, character: 10 } },
        { start: { line: 0, character: 15 }, end: { line: 0, character: 24 } },
      ],
      wordPattern: WORD_PATTERN,
    });
  });

  it('answers null for a self-closing tag', async () => {
    await start();
    expect(await linked('<user-^card />\n')).toBeNull();
  });
});
