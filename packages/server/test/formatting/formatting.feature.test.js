// The formatting feature over a real LSP connection (in-process).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConfigurationRequest,
  DidChangeConfigurationNotification,
  DidOpenTextDocumentNotification,
  DocumentFormattingRequest,
  MessageType,
} from 'vscode-languageserver/node';
import { AvenxDocument } from '../../src/documents/document.js';
import { documentsFeature } from '../../src/features/documents.js';
import { formattingFeature } from '../../src/features/formatting.js';
import { projectsFeature } from '../../src/features/projects.js';
import { settingsFeature } from '../../src/features/settings.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

const CSS_FILE = 'src/components/user-card.component.css';
const CSS = '<@css>\n  title {color: red;\n  }\n</@css>\n';
const TEMPLATE_FILE = 'src/components/user-card.component.js';
const TEMPLATE = '<state count="0" />\n<div>\n<p>{{ count }}</p></div>\n';

let fixture;
let session;

beforeEach(() => {
  fixture = createFixture({ 'avenx.config.json': {}, [CSS_FILE]: CSS, [TEMPLATE_FILE]: TEMPLATE });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start(avenxSettings = null) {
  session = startInProcess({ features: [documentsFeature, projectsFeature, settingsFeature, formattingFeature] });
  if (avenxSettings) {
    session.client.onRequest(ConfigurationRequest.type, ({ items }) => items.map(() => avenxSettings()));
  }
  const result = await session.initialize({
    capabilities: avenxSettings ? { workspace: { configuration: true } } : {},
    workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }],
  });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
  return result;
}

async function open(file, text) {
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(file), languageId: 'avenx', version: 1, text },
  });
}

const formatting = (file) =>
  session.client.sendRequest(DocumentFormattingRequest.type, {
    textDocument: { uri: fixture.uri(file) },
    options: { tabSize: 2, insertSpaces: true },
  });

/** Applies edits (non-overlapping) to text. */
function apply(text, edits) {
  const document = new AvenxDocument({ uri: 'file:///x.css', text, version: 1 });
  const ranges = edits.map((edit) => ({
    start: document.offsetAt(edit.range.start),
    end: document.offsetAt(edit.range.end),
    newText: edit.newText,
  }));
  return ranges
    .sort((a, b) => b.start - a.start)
    .reduce((result, edit) => result.slice(0, edit.start) + edit.newText + result.slice(edit.end), text);
}

describe('formatting feature', () => {
  it('advertises document formatting, not range formatting', async () => {
    const { capabilities } = await start();
    expect(capabilities.documentFormattingProvider).toBe(true);
    expect(capabilities.documentRangeFormattingProvider).toBeUndefined();
  });

  it('formats a stylesheet', async () => {
    await start();
    await open(CSS_FILE, CSS);
    const edits = await formatting(CSS_FILE);
    expect(apply(CSS, edits)).toBe('<@css>\n  title {\n    color: red;\n  }\n</@css>\n\n');
    // Formatted already: nothing to do.
    await open(CSS_FILE, apply(CSS, edits));
    expect(await formatting(CSS_FILE)).toEqual([]);
  });

  it('formats nothing while avenx.format.enable is off, and again once it is on', async () => {
    let enable = false;
    await start(() => ({ format: { enable } }));
    await open(CSS_FILE, CSS);
    expect(await formatting(CSS_FILE)).toBeNull();

    enable = true;
    await session.client.sendNotification(DidChangeConfigurationNotification.type, { settings: null });
    // The notification arrives before the request on the same connection.
    expect((await formatting(CSS_FILE)).length).toBeGreaterThan(0);
  });

  it('reports a failure as a window message and edits nothing', async () => {
    await start();
    await open(TEMPLATE_FILE, TEMPLATE);
    expect(await formatting(TEMPLATE_FILE)).toBeNull();
    await waitFor(() => session.messages.length > 0);
    expect(session.messages[0]).toMatchObject({ type: MessageType.Error });
    expect(session.messages[0].message).toMatch(/^Avenx: could not format user-card\.component\.js: /);
  });

  it('leaves ignored and unrelated files alone', async () => {
    fixture.write('.prettierignore', '*.css\n');
    await start();
    await open(CSS_FILE, CSS);
    expect(await formatting(CSS_FILE)).toBeNull();
    await open('src/main.js', 'let  x = 1\n');
    expect(await formatting('src/main.js')).toBeNull();
    expect(session.messages).toEqual([]);
  });
});
