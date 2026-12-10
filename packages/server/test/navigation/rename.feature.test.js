// The rename feature over a real LSP connection (in-process).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DidOpenTextDocumentNotification,
  PrepareRenameRequest,
  RenameRequest,
  WillRenameFilesRequest,
} from 'vscode-languageserver/node';
import { documentsFeature } from '../../src/features/documents.js';
import { projectsFeature } from '../../src/features/projects.js';
import { renameFeature } from '../../src/features/rename.js';
import { kebabCase } from '../../src/navigation/rename.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

const COUNTER = 'src/components/counter.component.js';
const COUNTER_CSS = 'src/components/counter.component.css';
const USER_CARD = 'src/components/user-card/user-card.component.js';
const USER_CARD_CSS = 'src/components/user-card/user-card.component.css';
const USER_CARD_TEST = 'src/components/user-card/user-card.component.test.js';
const HOME = 'src/pages/home.page.js';

const COUNTER_TEXT = [
  '<state count="0" />',
  '<computed name="double" value="count * 2" />',
  '<action name="inc">',
  '  state.count++;',
  '  this.state.count += 1;',
  '  const count = 0;',
  '</action>',
  '<p @css label>{{ count }} / {{ double }}</p>',
  '<button @click="count = 0; inc()">+</button>',
  '<UserCard />',
  '',
].join('\n');

const WORKSPACE_EDITS = {
  workspace: { workspaceEdit: { documentChanges: true, resourceOperations: ['create', 'rename', 'delete'] } },
  textDocument: { rename: { prepareSupport: true } },
};

let fixture;
let session;

beforeEach(() => {
  fixture = createFixture({
    'avenx.config.json': {},
    [COUNTER]: COUNTER_TEXT,
    [COUNTER_CSS]: '<@css>\n  label { color: red; }\n  other {}\n</@css>\n',
    [USER_CARD]: '<p>{{ props.name }}</p>\n<UserCard />\n',
    [USER_CARD_CSS]: '<@css>\n  box {}\n</@css>\n',
    [USER_CARD_TEST]:
      "import UserCard from './user-card.component.js';\ndescribe('UserCard Component', () => mount(UserCard));\n",
    [HOME]: '<main>\n  <UserCard name="home"></UserCard>\n</main>\n',
  });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start(capabilities = WORKSPACE_EDITS) {
  session = startInProcess({ features: [documentsFeature, projectsFeature, renameFeature] });
  const result = await session.initialize({ capabilities, workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }] });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
  return result;
}

/** Opens a fixture file and returns the position of `needle` in it (plus `delta` characters). */
async function at(relative, needle, delta = 1) {
  const text = readFileSync(fixture.path(relative), 'utf8');
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(relative), languageId: 'javascript', version: 1, text },
  });
  const offset = text.indexOf(needle) + delta;
  const lines = text.slice(0, offset).split('\n');
  return {
    textDocument: { uri: fixture.uri(relative) },
    position: { line: lines.length - 1, character: lines.at(-1).length },
  };
}

const relativeOf = (uri) => decodeURIComponent(uri).slice(decodeURIComponent(fixture.uri('')).length + 1);

/**
 * The files after applying a workspace edit: relative path → text, and the
 * file operations as `from -> to`.
 */
function apply(edit) {
  const texts = {};
  const renames = [];
  const changes =
    edit.documentChanges ??
    Object.entries(edit.changes ?? {}).map(([uri, edits]) => ({ textDocument: { uri }, edits }));
  for (const change of changes) {
    if (change.kind === 'rename') {
      renames.push(`${relativeOf(change.oldUri)} -> ${relativeOf(change.newUri)}`);
      continue;
    }
    const relative = relativeOf(change.textDocument.uri);
    const text = readFileSync(fixture.path(relative), 'utf8');
    const lines = text.split('\n');
    const offset = ({ line, character }) => lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0) + character;
    const sorted = [...change.edits].sort((a, b) => offset(b.range.start) - offset(a.range.start));
    texts[relative] = sorted.reduce(
      (result, e) => result.slice(0, offset(e.range.start)) + e.newText + result.slice(offset(e.range.end)),
      text,
    );
  }
  return { texts, renames };
}

const rename = (params, newName) => session.client.sendRequest(RenameRequest.type, { ...params, newName });

describe('rename feature', () => {
  it('advertises rename with prepare and willRenameFiles for component files', async () => {
    const { capabilities } = await start();
    expect(capabilities.renameProvider).toEqual({ prepareProvider: true });
    expect(capabilities.workspace.fileOperations.willRename.filters.map((filter) => filter.pattern.glob)).toEqual([
      '**/*.{component,page,app,bridge,guard}.js',
      '**/*.{component,page}.avx',
      '**/*.{component,page}.css',
      '**/',
    ]);
  });

  it('renames count in <state>, {{ }}, @click and action bodies, not a local of the same name', async () => {
    await start();
    const { texts } = apply(await rename(await at(COUNTER, '{{ count', 4), 'total'));
    expect(texts[COUNTER]).toBe(
      COUNTER_TEXT.replace('<state count', '<state total')
        .replace('value="count', 'value="total')
        .replace('state.count++', 'state.total++')
        .replace('this.state.count', 'this.state.total')
        .replace('{{ count }}', '{{ total }}')
        .replace('"count = 0;', '"total = 0;'),
    );
    expect(texts[COUNTER]).toContain('const count = 0;');
  });

  it('renames an action and a computed value', async () => {
    await start();
    const action = apply(await rename(await at(COUNTER, 'inc()'), 'increment')).texts[COUNTER];
    expect(action).toContain('<action name="increment">');
    expect(action).toContain('increment()">+');
    const computed = apply(await rename(await at(COUNTER, 'name="double"', 7), 'twice')).texts[COUNTER];
    expect(computed).toContain('name="twice"');
    expect(computed).toContain('{{ twice }}');
  });

  it('renames a style block in the stylesheet and the template', async () => {
    await start();
    const { texts } = apply(await rename(await at(COUNTER_CSS, 'label {', 0), 'caption'));
    expect(texts[COUNTER_CSS]).toContain('caption { color: red; }');
    expect(texts[COUNTER]).toContain('<p @css caption>');
  });

  it('renames a component: its files, its folder, its test and every tag', async () => {
    await start();
    const edit = await rename(await at(HOME, '<UserCard'), 'ProfileCard');
    const { texts, renames } = apply(edit);
    expect(texts[HOME]).toBe('<main>\n  <ProfileCard name="home"></ProfileCard>\n</main>\n');
    expect(texts[COUNTER]).toContain('<ProfileCard />');
    expect(texts[USER_CARD]).toContain('<ProfileCard />');
    expect(texts[USER_CARD_TEST]).toBe(
      "import ProfileCard from './profile-card.component.js';\ndescribe('ProfileCard Component', () => mount(ProfileCard));\n",
    );
    expect(renames).toEqual([
      'src/components/user-card/user-card.component.js -> src/components/user-card/profile-card.component.js',
      'src/components/user-card/user-card.component.css -> src/components/user-card/profile-card.component.css',
      'src/components/user-card/user-card.component.test.js -> src/components/user-card/profile-card.component.test.js',
      'src/components/user-card -> src/components/profile-card',
    ]);
    // Text edits come first: they address the files under their old names.
    expect(edit.documentChanges.findIndex((change) => change.kind === 'rename')).toBe(Object.keys(texts).length);
  });

  it('prepares a rename with the current name, and rejects other positions', async () => {
    await start();
    expect(await session.client.sendRequest(PrepareRenameRequest.type, await at(COUNTER, '{{ count', 4))).toEqual({
      range: { start: { line: 7, character: 17 }, end: { line: 7, character: 22 } },
      placeholder: 'count',
    });
    await expect(
      session.client.sendRequest(PrepareRenameRequest.type, await at(COUNTER, '<button', 2)),
    ).rejects.toThrow(/can be renamed/);
  });

  it('validates the new name', async () => {
    await start();
    const count = await at(COUNTER, '{{ count', 4);
    await expect(rename(count, '2fast')).rejects.toThrow(/not a valid name/);
    await expect(rename(count, 'class')).rejects.toThrow(/not a valid name/);
    await expect(rename(count, 'double')).rejects.toThrow(/already declared/);
    await expect(rename(await at(COUNTER_CSS, 'label {', 0), 'other')).rejects.toThrow(/already declares/);
    await expect(rename(await at(COUNTER_CSS, 'label {', 0), '1x')).rejects.toThrow(/not a valid style block/);
    const tag = await at(HOME, '<UserCard');
    await expect(rename(tag, 'profileCard')).rejects.toThrow(/PascalCase/);
    await expect(rename(tag, 'HTMLCard')).rejects.toThrow(/PascalCase/);
    await expect(rename(tag, 'Counter')).rejects.toThrow(/already exists/);
    await expect(rename(tag, 'VirtualList')).rejects.toThrow(/provided by Avenx/);
  });

  it('refuses to rename a component when the client cannot rename files', async () => {
    await start({ textDocument: { rename: { prepareSupport: true } } });
    await expect(rename(await at(HOME, '<UserCard'), 'ProfileCard')).rejects.toThrow(/does not support/);
    // Plain renames still work, as `changes`.
    const edit = await rename(await at(COUNTER, '{{ count', 4), 'total');
    expect(Object.keys(edit.changes)).toHaveLength(1);
  });

  it('updates tags and the test when a component file is renamed in the explorer', async () => {
    await start();
    const edit = await session.client.sendRequest(WillRenameFilesRequest.type, {
      files: [
        { oldUri: fixture.uri(USER_CARD), newUri: fixture.uri('src/components/user-card/member-card.component.js') },
      ],
    });
    const { texts, renames } = apply(edit);
    // The compiler pairs a component with its stylesheet by name.
    expect(renames).toEqual([`${USER_CARD_CSS} -> src/components/user-card/member-card.component.css`]);
    expect(texts[HOME]).toContain('<MemberCard name="home"></MemberCard>');
    expect(texts[USER_CARD_TEST]).toContain("import MemberCard from './member-card.component.js';");
    expect(
      await session.client.sendRequest(WillRenameFilesRequest.type, {
        files: [{ oldUri: fixture.uri(COUNTER_CSS), newUri: fixture.uri('src/components/x.component.css') }],
      }),
    ).toBeNull();
  });

  it('renames an .avx component with its stylesheet and test, and follows .js → .avx in the explorer', async () => {
    fixture.write('src/components/badge/badge.component.avx', '<span>{{ props.text }}</span>\n');
    fixture.write('src/components/badge/badge.component.css', '<@css>\n  pill {}\n</@css>\n');
    fixture.write('src/components/badge/badge.component.test.js', "import Badge from './badge.component.avx';\n");
    fixture.write(HOME, '<main>\n  <Badge text="new" />\n</main>\n');
    await start();
    const { texts, renames } = apply(await rename(await at(HOME, '<Badge'), 'StatusPill'));
    expect(texts[HOME]).toContain('<StatusPill text="new" />');
    expect(texts['src/components/badge/badge.component.test.js']).toBe(
      "import StatusPill from './status-pill.component.avx';\n",
    );
    expect(renames).toEqual([
      'src/components/badge/badge.component.avx -> src/components/badge/status-pill.component.avx',
      'src/components/badge/badge.component.css -> src/components/badge/status-pill.component.css',
      'src/components/badge/badge.component.test.js -> src/components/badge/status-pill.component.test.js',
      'src/components/badge -> src/components/status-pill',
    ]);

    // Same name, other format: the stylesheet stays, the test imports the new file.
    const moved = apply(
      await session.client.sendRequest(WillRenameFilesRequest.type, {
        files: [
          { oldUri: fixture.uri(USER_CARD), newUri: fixture.uri('src/components/user-card/user-card.component.avx') },
        ],
      }),
    );
    expect(moved.renames).toEqual([]);
    expect(moved.texts[USER_CARD_TEST]).toContain("import UserCard from './user-card.component.avx';");
  });
});

describe('kebabCase', () => {
  it('gives the file name of a component name', () => {
    expect(kebabCase('UserCard')).toBe('user-card');
    expect(kebabCase('Card2Big')).toBe('card2-big');
  });
});
