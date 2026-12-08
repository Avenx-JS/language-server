// Document links over a real LSP connection (in-process).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DidChangeWatchedFilesNotification,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  DocumentLinkRequest,
  FileChangeType,
} from 'vscode-languageserver/node';
import { documentLinksFeature } from '../../src/features/documentLinks.js';
import { documentsFeature } from '../../src/features/documents.js';
import { projectsFeature } from '../../src/features/projects.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

const CARD = [
  "import { AvenxApp } from 'avenx-core/runtime';",
  "import session from '../../global/session.bridge.js';",
  "import missing from '../../global/missing.bridge.js';",
  "import utils from '../../utils';",
  '',
  '<state title="x" />',
  '',
  '<div>',
  '    <img src="./logo.svg" alt="">',
  '    <img src="{{ dynamicSrc }}" alt="">',
  '    <img src="./missing.svg" alt="">',
  '    <a href="https://example.com">x</a>',
  '    <img srcset="./logo.svg 1x, ./logo@2x.svg 2x" alt="">',
  '</div>',
  '',
].join('\n');

const STYLES = [
  '<@css>',
  "box { background: url('./bg.png'); }",
  'box { background: url(./missing.png); }',
  "box { background: url('https://example.com/a.png'); }",
  '</@css>',
  '',
].join('\n');

let fixture;
let session;

beforeEach(() => {
  fixture = createFixture({
    'avenx.config.json': { srcDir: 'src', distDir: 'build', templatesDir: '.tpl', server: { cert: 'cert.pem' } },
    'cert.pem': '',
    'src/components/card/card.component.js': CARD,
    'src/components/card/card.component.css': STYLES,
    'src/components/card/logo.svg': '<svg/>',
    'src/components/card/bg.png': '',
    'src/global/session.bridge.js': 'export default {};',
    'src/utils/index.js': 'export default {};',
    'src/main.app.js': "import Card from './components/card/card.component.js';\nimport x from 'pkg';\n",
  });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start(capabilities = { textDocument: { documentLink: { tooltipSupport: true } } }) {
  session = startInProcess({ features: [documentsFeature, projectsFeature, documentLinksFeature] });
  const result = await session.initialize({ capabilities, workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }] });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
  return result;
}

/** Opens a fixture file and returns its links as [covered text, target file, tooltip]. */
async function links(relative, text) {
  const uri = fixture.uri(relative);
  const content = text ?? readFileSync(fixture.path(relative), 'utf8');
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri, languageId: relative.endsWith('.json') ? 'json' : 'avenx', version: 1, text: content },
  });
  const result = await session.client.sendRequest(DocumentLinkRequest.type, { textDocument: { uri } });
  const lines = content.split('\n');
  return result.map((link) => [
    lines[link.range.start.line].slice(link.range.start.character, link.range.end.character),
    decodeURIComponent(link.target.slice(fixture.uri('').length + 1)),
    link.tooltip,
  ]);
}

describe('documentLinks feature', () => {
  it('advertises documentLinkProvider', async () => {
    const { capabilities } = await start();
    expect(capabilities.documentLinkProvider).toEqual({ resolveProvider: false });
  });

  it('links the relative imports and existing assets of a component', async () => {
    await start();
    expect(await links('src/components/card/card.component.js')).toEqual([
      ['../../global/session.bridge.js', 'src/global/session.bridge.js', 'Open src/global/session.bridge.js'],
      ['../../utils', 'src/utils/index.js', 'Open src/utils/index.js'],
      ['./logo.svg', 'src/components/card/logo.svg', 'Open src/components/card/logo.svg'],
      ['./logo.svg', 'src/components/card/logo.svg', 'Open src/components/card/logo.svg'],
    ]);
  });

  it('links url() in a stylesheet when the file exists', async () => {
    await start();
    expect(await links('src/components/card/card.component.css')).toEqual([
      ['./bg.png', 'src/components/card/bg.png', 'Open src/components/card/bg.png'],
    ]);
  });

  it('links the imports of an app file', async () => {
    await start();
    expect(await links('src/main.app.js')).toEqual([
      [
        './components/card/card.component.js',
        'src/components/card/card.component.js',
        'Open src/components/card/card.component.js',
      ],
    ]);
  });

  it('links the existing paths of avenx.config.json', async () => {
    fixture.write('build/.keep', '');
    await start();
    expect(await links('avenx.config.json')).toEqual([
      ['src', 'src', 'Open src'],
      ['build', 'build', 'Open build'],
      ['cert.pem', 'cert.pem', 'Open cert.pem'],
    ]);
  });

  it('follows the editor text and links an open, unsaved target', async () => {
    await start();
    await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
      textDocument: { uri: fixture.uri('src/global/new.bridge.js'), languageId: 'avenx', version: 1, text: '' },
    });
    expect(await links('src/pages/home.page.js', "import n from '../global/new.bridge.js';\n\n<div></div>\n")).toEqual([
      ['../global/new.bridge.js', 'src/global/new.bridge.js', 'Open src/global/new.bridge.js'],
    ]);
  });

  it('leaves out the tooltip for clients without tooltipSupport', async () => {
    await start({});
    const [link] = await links('src/main.app.js');
    expect(link[2]).toBeUndefined();
  });

  describe('without an edit to the document', () => {
    const CSS = 'src/components/card/card.component.css';
    /** The files the stylesheet links to, asked again for the same document version. */
    const targets = async () => {
      const result = await session.client.sendRequest(DocumentLinkRequest.type, {
        textDocument: { uri: fixture.uri(CSS) },
      });
      return result.map((link) => decodeURIComponent(link.target.slice(fixture.uri('').length + 1)));
    };
    const watched = (type, relative) =>
      session.client.sendNotification(DidChangeWatchedFilesNotification.type, {
        changes: [{ uri: fixture.uri(relative), type }],
      });

    it('links a file created on disk once the watcher reports it', async () => {
      await start();
      await links(CSS);
      expect(await targets()).toEqual(['src/components/card/bg.png']);

      fixture.write('src/components/card/missing.png', '');
      await watched(FileChangeType.Created, 'src/components/card/missing.png');
      await waitFor(async () => (await targets()).length === 2);
      expect(await targets()).toEqual(['src/components/card/bg.png', 'src/components/card/missing.png']);
    });

    it('drops the link of a file deleted on disk', async () => {
      await start();
      await links(CSS);
      fixture.remove('src/components/card/bg.png');
      await watched(FileChangeType.Deleted, 'src/components/card/bg.png');
      await waitFor(async () => (await targets()).length === 0);
    });

    it('links a target while it is open, unsaved, and not after it is closed', async () => {
      await start();
      await links(CSS);
      const uri = fixture.uri('src/components/card/missing.png');
      await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: { uri, languageId: 'plaintext', version: 1, text: '' },
      });
      await waitFor(async () => (await targets()).length === 2);
      await session.client.sendNotification(DidCloseTextDocumentNotification.type, { textDocument: { uri } });
      await waitFor(async () => (await targets()).length === 1);
    });
  });

  it('answers null for a document that is not open', async () => {
    await start();
    const result = await session.client.sendRequest(DocumentLinkRequest.type, {
      textDocument: { uri: fixture.uri('src/main.app.js') },
    });
    expect(result).toBeNull();
  });
});
