// The hover feature over a real LSP connection (in-process).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DidOpenTextDocumentNotification, HoverRequest, MarkupKind } from 'vscode-languageserver/node';
import { documentsFeature } from '../../src/features/documents.js';
import { hoverFeature, prefersMarkdown } from '../../src/features/hover.js';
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
    'src/components/card.component.css': '<@css>\n  title {\n    font-weight: 700;\n  }\n</@css>\n',
    'src/components/user-card.component.js': '<state open="false" />\n<p>{{ props.name }}</p>\n',
  });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start(capabilities = {}) {
  session = startInProcess({ features: [documentsFeature, projectsFeature, hoverFeature] });
  const result = await session.initialize({ capabilities, workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }] });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
  return result;
}

/** Opens `source` without its `^` and hovers at the `^`. */
async function hover(source, relative = CARD) {
  const offset = source.indexOf('^');
  const text = source.replace('^', '');
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(relative), languageId: 'javascript', version: 1, text },
  });
  const lines = text.slice(0, offset).split('\n');
  const position = { line: lines.length - 1, character: lines.at(-1).length };
  return session.client.sendRequest(HoverRequest.type, { textDocument: { uri: fixture.uri(relative) }, position });
}

describe('hover feature', () => {
  it('advertises hover', async () => {
    const { capabilities } = await start();
    expect(capabilities.hoverProvider).toBe(true);
  });

  it('shows 0 as the initial value of count in {{ count }}', async () => {
    await start();
    const result = await hover('<state count="0" />\n<p>{{ cou^nt }}</p>\n');
    expect(result.contents.kind).toBe(MarkupKind.Markdown);
    expect(result.contents.value).toContain('count: number = 0');
    expect(result.range).toEqual({ start: { line: 1, character: 6 }, end: { line: 1, character: 11 } });
  });

  it('shows the CSS of the block for @css title', async () => {
    await start();
    const { contents } = await hover('<h1 @css tit^le>x</h1>\n');
    expect(contents.value).toContain('title {\n    font-weight: 700;\n  }');
  });

  it('shows the file and state of a child component', async () => {
    await start();
    const { contents } = await hover('<User^Card name="a" />\n');
    expect(contents.value).toContain('`src/components/user-card.component.js`');
    expect(contents.value).toContain('open: boolean = false');
  });

  it('answers in plain text when the client prefers it', async () => {
    await start({ textDocument: { hover: { contentFormat: [MarkupKind.PlainText, MarkupKind.Markdown] } } });
    const { contents } = await hover('<state count="0" />\n<p>{{ cou^nt }}</p>\n');
    expect(contents.kind).toBe(MarkupKind.PlainText);
    expect(contents.value).toBe('(state) count: number = 0');
  });

  it('explains a diagnostic code in a comment', async () => {
    await start();
    const { contents } = await hover('<!-- AVX_C0^2 -->\n');
    expect(contents.value).toContain('**AVX_C02**');
  });

  it('answers null where there is nothing to show', async () => {
    await start();
    expect(await hover('<p>pla^in</p>\n')).toBeNull();
  });
});

describe('prefersMarkdown', () => {
  it("follows the client's order and defaults to Markdown", () => {
    expect(prefersMarkdown({})).toBe(true);
    expect(prefersMarkdown({ textDocument: { hover: { contentFormat: ['markdown', 'plaintext'] } } })).toBe(true);
    expect(prefersMarkdown({ textDocument: { hover: { contentFormat: ['plaintext'] } } })).toBe(false);
  });
});
