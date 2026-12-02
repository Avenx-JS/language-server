// The completion feature over a real LSP connection (in-process).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CompletionRequest,
  DidOpenTextDocumentNotification,
  DocumentOnTypeFormattingRequest,
} from 'vscode-languageserver/node';
import { completionFeature } from '../../src/features/completion.js';
import { documentsFeature } from '../../src/features/documents.js';
import { projectsFeature } from '../../src/features/projects.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

const CARD = 'src/components/card.component.js';
const SNIPPETS = { textDocument: { completion: { completionItem: { snippetSupport: true } } } };

let fixture;
let session;

beforeEach(() => {
  fixture = createFixture({ 'avenx.config.json': {}, [CARD]: '' });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start(capabilities = SNIPPETS) {
  session = startInProcess({ features: [documentsFeature, projectsFeature, completionFeature] });
  const result = await session.initialize({ capabilities, workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }] });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
  return result;
}

/** Opens `source` without its `^` and returns the position of the `^`. */
async function open(source, relative = CARD) {
  const offset = source.indexOf('^');
  const text = source.replace('^', '');
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(relative), languageId: 'javascript', version: 1, text },
  });
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines.at(-1).length };
}

const completion = async (position, relative = CARD) =>
  session.client.sendRequest(CompletionRequest.type, { textDocument: { uri: fixture.uri(relative) }, position });

describe('completion feature', () => {
  it('advertises completion and on-type formatting', async () => {
    const { capabilities } = await start();
    expect(capabilities.completionProvider.triggerCharacters).toEqual(['<', '@', ' ', '"', '.', '$']);
    expect(capabilities.documentOnTypeFormattingProvider).toEqual({ firstTriggerCharacter: '>' });
  });

  it('lists the five declaration tags in an empty component', async () => {
    await start();
    const { items } = await completion(await open('^'));
    expect(items.map((item) => item.label)).toEqual(
      expect.arrayContaining(['state', 'computed', 'action', 'resource', 'contract']),
    );
  });

  it('lists the control-flow blocks after <@ in the template, without declarations', async () => {
    await start();
    const { items } = await completion(await open('<state a="1" />\n<div>\n  <@^\n</div>\n'));
    const names = items.map((item) => item.label);
    expect(names).toEqual(expect.arrayContaining(['@if', '@for', '@defer', '@suspense', '@fallback', 'slot']));
    expect(names).not.toContain('action');
  });

  it("suggests the component's own symbols in expressions", async () => {
    await start();
    const position = await open(
      '<state count="0" />\n<action name="reset">\n  count = 0;\n</action>\n<p>{{ c^ }}</p>\n<button @click="reset()">x</button>\n',
    );
    const { items } = await completion(position);
    expect(items.find((item) => item.label === 'count')).toMatchObject({ detail: 'state = 0' });
    expect(items.map((item) => item.label)).toContain('reset()');
  });

  it('answers nothing for other files', async () => {
    await start();
    fixture.write('src/main.app.js', '');
    expect(await completion(await open('^', 'src/main.app.js'), 'src/main.app.js')).toBeNull();
  });

  it('adds the closing tag when an open tag is finished with >', async () => {
    await start();
    const position = await open('<div>\n  <@if user>^\n</div>\n');
    const edits = await session.client.sendRequest(DocumentOnTypeFormattingRequest.type, {
      textDocument: { uri: fixture.uri(CARD) },
      position,
      ch: '>',
      options: { tabSize: 2, insertSpaces: true },
    });
    expect(edits).toEqual([{ range: { start: position, end: position }, newText: '</@if>' }]);
  });
});
