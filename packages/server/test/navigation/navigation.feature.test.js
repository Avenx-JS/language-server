// The navigation feature over a real LSP connection (in-process).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DefinitionRequest,
  DidOpenTextDocumentNotification,
  DocumentHighlightKind,
  DocumentHighlightRequest,
  ImplementationRequest,
  ReferencesRequest,
} from 'vscode-languageserver/node';
import { documentsFeature } from '../../src/features/documents.js';
import { navigationFeature } from '../../src/features/navigation.js';
import { projectsFeature } from '../../src/features/projects.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

const CARD = 'src/components/card.component.js';
const CARD_CSS = 'src/components/card.component.css';
const USER_CARD = 'src/components/user-card/user-card.component.js';
const HOME = 'src/pages/home.page.js';

let fixture;
let session;

beforeEach(() => {
  fixture = createFixture({
    'avenx.config.json': {},
    [CARD]: '<state count="0" />\n<h1 @css title>{{ count }}</h1>\n<UserCard />\n',
    [CARD_CSS]: '<@css>\n  title {\n    font-weight: 700;\n  }\n</@css>\n',
    [USER_CARD]: '<p>{{ props.name }}</p>\n',
    'src/components/user-card/user-card.component.css': '<@css>\n  box {}\n</@css>\n',
    [HOME]: '<main>\n  <UserCard name="home" />\n  <user-card />\n</main>\n',
  });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start() {
  session = startInProcess({ features: [documentsFeature, projectsFeature, navigationFeature] });
  const result = await session.initialize({
    capabilities: {},
    workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }],
  });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
  return result;
}

/** Opens `source` without its `^` (default: the file's content) and returns the position of the `^`. */
async function open(relative, source) {
  const offset = source.indexOf('^');
  const text = source.replace('^', '');
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(relative), languageId: 'javascript', version: 1, text },
  });
  const lines = text.slice(0, offset).split('\n');
  return {
    textDocument: { uri: fixture.uri(relative) },
    position: { line: lines.length - 1, character: lines.at(-1).length },
  };
}

/** `relative:line:character` of each location. */
const where = (locations) =>
  (locations ?? []).map(({ uri, range }) => {
    const relative = decodeURIComponent(uri)
      .slice(decodeURIComponent(fixture.uri('')).length)
      .replace(/^\//, '');
    return `${relative}:${range.start.line}:${range.start.character}`;
  });

describe('navigation feature', () => {
  it('advertises definition, references, highlights and implementation', async () => {
    const { capabilities } = await start();
    expect(capabilities).toMatchObject({
      definitionProvider: true,
      referencesProvider: true,
      documentHighlightProvider: true,
      implementationProvider: true,
    });
  });

  it('goes from a component tag to the component file (F12)', async () => {
    await start();
    const params = await open(HOME, '<main>\n  <User^Card name="home" />\n</main>\n');
    expect(where(await session.client.sendRequest(DefinitionRequest.type, params))).toEqual([`${USER_CARD}:0:0`]);
  });

  it('finds the template uses of a CSS block from the stylesheet', async () => {
    await start();
    const params = await open(CARD_CSS, '<@css>\n  ti^tle {\n    font-weight: 700;\n  }\n</@css>\n');
    const uses = await session.client.sendRequest(ReferencesRequest.type, {
      ...params,
      context: { includeDeclaration: false },
    });
    expect(where(uses)).toEqual([`${CARD}:1:9`]);
    const all = await session.client.sendRequest(ReferencesRequest.type, {
      ...params,
      context: { includeDeclaration: true },
    });
    expect(where(all)).toEqual([`${CARD}:1:9`, `${CARD_CSS}:1:2`]);
  });

  it('goes from @css name to the block in the stylesheet', async () => {
    await start();
    const params = await open(CARD, '<state count="0" />\n<h1 @css ti^tle>{{ count }}</h1>\n');
    expect(where(await session.client.sendRequest(DefinitionRequest.type, params))).toEqual([`${CARD_CSS}:1:2`]);
  });

  it('finds every place the project uses a component', async () => {
    await start();
    const params = await open(USER_CARD, '<p>{{ props.name }}</p>\n<User^Card />\n');
    const refs = await session.client.sendRequest(ReferencesRequest.type, {
      ...params,
      context: { includeDeclaration: true },
    });
    expect(where(refs).sort()).toEqual([`${CARD}:2:1`, `${HOME}:1:3`, `${USER_CARD}:0:0`, `${USER_CARD}:1:1`].sort());
  });

  it('goes from a state use to its declaration, and highlights the key', async () => {
    await start();
    const params = await open(CARD, '<state count="0" />\n<h1 @css title>{{ cou^nt }}</h1>\n');
    expect(where(await session.client.sendRequest(DefinitionRequest.type, params))).toEqual([`${CARD}:0:7`]);
    const highlights = await session.client.sendRequest(DocumentHighlightRequest.type, params);
    expect(highlights).toEqual([
      {
        range: { start: { line: 0, character: 7 }, end: { line: 0, character: 12 } },
        kind: DocumentHighlightKind.Write,
      },
      {
        range: { start: { line: 1, character: 18 }, end: { line: 1, character: 23 } },
        kind: DocumentHighlightKind.Read,
      },
    ]);
  });

  it("goes from a component tag to the component's stylesheet (implementation)", async () => {
    await start();
    const params = await open(HOME, '<main>\n  <User^Card name="home" />\n</main>\n');
    const css = await session.client.sendRequest(ImplementationRequest.type, params);
    expect(where(css)).toEqual(['src/components/user-card/user-card.component.css:0:0']);
  });

  it('answers null where there is no symbol', async () => {
    await start();
    const params = await open(CARD, '<p>pl^ain</p>\n');
    expect(await session.client.sendRequest(DefinitionRequest.type, params)).toBeNull();
  });
});
