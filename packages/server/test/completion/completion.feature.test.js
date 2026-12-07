// The completion feature over a real LSP connection (in-process).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CompletionRequest,
  ConfigurationRequest,
  InsertTextFormat,
  DidChangeTextDocumentNotification,
  DidChangeWatchedFilesNotification,
  DidOpenTextDocumentNotification,
  DocumentOnTypeFormattingRequest,
  FileChangeType,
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

async function start(capabilities = SNIPPETS, avenxSettings = null) {
  session = startInProcess({ features: [documentsFeature, projectsFeature, completionFeature] });
  if (avenxSettings) {
    session.client.onRequest(ConfigurationRequest.type, ({ items }) => items.map(() => avenxSettings));
    capabilities = { ...capabilities, workspace: { configuration: true } };
  }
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

  it('inserts plain text when avenx.completion.snippets is off', async () => {
    await start(SNIPPETS, { completion: { snippets: true } });
    const withSnippets = await completion(await open('^'));
    expect(withSnippets.items.some((item) => item.insertTextFormat === InsertTextFormat.Snippet)).toBe(true);
    session.dispose();

    await start(SNIPPETS, { completion: { snippets: false } });
    const { items } = await completion(await open('^'));
    expect(items.map((item) => item.label)).toEqual(expect.arrayContaining(['state', 'action']));
    expect(items.every((item) => item.insertTextFormat !== InsertTextFormat.Snippet)).toBe(true);
    expect(items.every((item) => !/$d|${/.test(item.textEdit?.newText ?? item.insertText ?? ''))).toBe(true);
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

describe('cross-file completion', () => {
  const tagLabels = (items) => items.filter((item) => item.detail?.includes('component')).map((item) => item.label);

  it('lists child components with their registered casing, and the built-ins', async () => {
    fixture.write('src/components/user-card.component.js', '<p>{{ props.name }}</p>');
    fixture.write('src/pages/home.page.js', '<h1>home</h1>');
    await start();
    const { items } = await completion(await open('<div>\n  <^\n</div>\n'));
    expect(tagLabels(items)).toEqual(['Card', 'UserCard', 'VirtualList']);
    expect(items.find((item) => item.label === 'UserCard')).toMatchObject({
      detail: 'Avenx component',
      filterText: '<UserCard',
      textEdit: { newText: '<UserCard$1 />' },
    });
    expect(items.find((item) => item.label === 'VirtualList').detail).toBe('Avenx built-in component');
  });

  it('offers a new component file without a reload', async () => {
    await start();
    const position = await open('<div>\n  <^\n</div>\n');
    expect(tagLabels((await completion(position)).items)).not.toContain('PriceTag');

    const uri = fixture.write('src/components/price-tag.component.js', '<span></span>');
    await session.client.sendNotification(DidChangeWatchedFilesNotification.type, {
      changes: [{ uri, type: FileChangeType.Created }],
    });
    // The watcher event is applied asynchronously, after the batch window of
    // the project model; no request reloads anything.
    let labels = [];
    const deadline = Date.now() + 5000;
    while (!labels.includes('PriceTag') && Date.now() < deadline) {
      labels = tagLabels((await completion(position)).items);
    }
    expect(labels).toContain('PriceTag');
  });

  it('offers an open component file the watcher has not reported yet', async () => {
    await start();
    const position = await open('<div>\n  <^\n</div>\n');
    await open('', 'src/components/fresh-panel.component.js');
    expect(tagLabels((await completion(position)).items)).toContain('FreshPanel');
  });

  it('offers the props a child reads that the tag does not pass yet', async () => {
    fixture.write(
      'src/components/user-card.component.js',
      '<computed name="initial" value="props.name[0]" />\n<p>{{ props.name }} {{ this.props.role }}</p>\n',
    );
    await start();
    const { items } = await completion(await open('<UserCard :name="n" ^/>\n'));
    const props = items.filter((item) => item.detail === 'prop of <UserCard>');
    expect(props.map((item) => item.label)).toEqual(['role']);
    expect(props[0].textEdit.newText).toBe('role="$1"');
    expect(items.map((item) => item.label)).toContain('@click');
  });

  it('lists exactly the blocks of the companion stylesheet after @css', async () => {
    fixture.write('src/components/card.component.css', '<@css>\n  card { padding: 0; }\n  title { a { } }\n</@css>\n');
    await start();
    const { items } = await completion(await open('<div @css ^>x</div>\n'));
    expect(items.map((item) => item.label)).toEqual(['card', 'title']);
    expect(items[0].detail).toBe('style block in card.component.css');

    const element = await completion(await open('<div>\n  <@css ti^ />\n</div>\n'));
    expect(element.items.map((item) => item.label)).toEqual(['card', 'title']);
    expect(element.items[1].textEdit.range).toEqual({
      start: { line: 1, character: 8 },
      end: { line: 1, character: 10 },
    });
  });

  it('follows the open stylesheet as blocks are added', async () => {
    const css = 'src/components/card.component.css';
    fixture.write(css, '<@css>\n  card {}\n</@css>\n');
    await start();
    const position = await open('<div @css ^>x</div>\n');
    await open('<@css>\n  card {}\n</@css>\n', css);
    await session.client.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri: fixture.uri(css), version: 2 },
      contentChanges: [{ text: '<@css>\n  card {}\n  badge {}\n</@css>\n' }],
    });
    expect((await completion(position)).items.map((item) => item.label)).toEqual(['card', 'badge']);
  });

  it('offers nothing after @css without a stylesheet', async () => {
    await start();
    expect((await completion(await open('<div @css ^>x</div>\n'))).items).toEqual([]);
  });

  it('offers the <@css> and <@global> sections in a component stylesheet', async () => {
    const css = 'src/components/card.component.css';
    fixture.write(css, '');
    await start();
    const { items } = await completion(await open('<@css>\n  card {}\n</@css>\n<@^', css), css);
    expect(items.map((item) => item.label)).toEqual(['@css', '@global']);
    expect(items[1].textEdit.newText).toBe('<@global>\n\t$0\n</@global>');

    const inside = await completion(await open('<@css>\n  ^\n</@css>\n', css), css);
    expect(inside.items).toEqual([]);
  });
});
