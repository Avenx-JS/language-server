// Imports that follow files and folders moved in the explorer
// (workspace/willRenameFiles), on a copy of the basic fixture project.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { WillRenameFilesRequest } from 'vscode-languageserver/node';
import { documentsFeature } from '../../src/features/documents.js';
import { projectsFeature } from '../../src/features/projects.js';
import { renameFeature } from '../../src/features/rename.js';
import { rewriteSpecifier } from '../../src/navigation/moves.js';
import { startProject } from '../helpers/project.js';

const BRIDGE = 'src/global/session.bridge.js';
const GUARD = 'src/guards/auth.guard.js';
const APP = 'src/main.app.js';
const USER_CARD = 'src/components/user-card/user-card.component.js';
const COUNTER = 'src/components/counter/counter.component.js';
const COUNTER_CSS = 'src/components/counter/counter.component.css';
const HOME = 'src/pages/home.page.js';

const FILE_OPERATIONS = {
  workspace: { workspaceEdit: { documentChanges: true, resourceOperations: ['create', 'rename', 'delete'] } },
};

let project;
afterEach(async () => {
  await project?.close();
  project = undefined;
});

async function start(capabilities = FILE_OPERATIONS) {
  project = await startProject({ features: [documentsFeature, projectsFeature, renameFeature], capabilities });
}

/** Sends willRenameFiles for `from -> to` pairs of project paths. */
const willRename = (...pairs) =>
  project.request(WillRenameFilesRequest.type, {
    files: pairs.map(([from, to]) => ({ oldUri: project.fixture.uri(from), newUri: project.fixture.uri(to) })),
  });

/** The edited texts by project path, the number of edits per file, and the renames as `from -> to`. */
function apply(edit) {
  const texts = {};
  const counts = {};
  const renames = [];
  const changes =
    edit?.documentChanges ??
    Object.entries(edit?.changes ?? {}).map(([uri, edits]) => ({ textDocument: { uri }, edits }));
  for (const change of changes) {
    if (change.kind === 'rename') {
      renames.push(`${project.fixture.file(change.oldUri)} -> ${project.fixture.file(change.newUri)}`);
      continue;
    }
    const file = project.fixture.file(change.textDocument.uri);
    const text = readFileSync(project.fixture.path(file), 'utf8');
    const lines = text.split('\n');
    const offset = ({ line, character }) => lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0) + character;
    const sorted = [...change.edits].sort((a, b) => offset(b.range.start) - offset(a.range.start));
    texts[file] = sorted.reduce(
      (result, e) => result.slice(0, offset(e.range.start)) + e.newText + result.slice(offset(e.range.end)),
      text,
    );
    counts[file] = change.edits.length;
  }
  return { texts, counts, renames };
}

describe('imports that follow moved files', () => {
  it('moving a bridge updates its importers, never a package specifier or an import in a comment', async () => {
    await start();
    const { texts, renames } = apply(await willRename([BRIDGE, 'src/state/session.bridge.js']));
    expect(Object.keys(texts)).toEqual([USER_CARD]);
    expect(texts[USER_CARD]).toMatch(/^import session from '\.\.\/\.\.\/state\/session\.bridge\.js';\n/);
    expect(renames).toEqual([]);
  });

  it('renaming a guard updates the app file', async () => {
    await start();
    const { texts } = apply(await willRename([GUARD, 'src/guards/session.guard.js']));
    expect(texts[APP]).toContain("import AuthGuard from './guards/session.guard.js';");
    expect(texts[APP]).toContain("import { AvenxApp } from 'avenx-core/runtime';");
  });

  it('moving a component rewrites its own imports and its importers, and takes its stylesheet along', async () => {
    await start();
    const to = 'src/components/people/cards/user-card.component.js';
    const { texts, renames } = apply(await willRename([USER_CARD, to]));
    expect(texts[USER_CARD]).toMatch(/^import session from '\.\.\/\.\.\/\.\.\/global\/session\.bridge\.js';\n/);
    expect(texts[APP]).toContain("import UserCard from './components/people/cards/user-card.component.js';");
    expect(texts[HOME]).toBeUndefined(); // same name: no tag changes
    expect(renames).toEqual([
      'src/components/user-card/user-card.component.css -> src/components/people/cards/user-card.component.css',
    ]);
  });

  it('still renames the tags when the moved component registers another name', async () => {
    await start();
    const { texts } = apply(await willRename([USER_CARD, 'src/widgets/member-card.component.js']));
    expect(texts[APP]).toContain("import UserCard from './widgets/member-card.component.js';");
    expect(texts[HOME]).toContain('<MemberCard />');
    expect(texts[USER_CARD]).toMatch(/^import session from '\.\.\/global\/session\.bridge\.js';\n/);
  });

  it('renaming a folder updates every import into and out of it, once per specifier', async () => {
    await start();
    const { texts, counts, renames } = apply(await willRename(['src/components', 'src/ui/components']));
    expect(texts[APP]).toContain("import Counter from './ui/components/counter/counter.component.js';");
    expect(texts[APP]).toContain("import UserCard from './ui/components/user-card/user-card.component.js';");
    expect(counts[APP]).toBe(2);
    expect(texts[USER_CARD]).toMatch(/^import session from '\.\.\/\.\.\/\.\.\/global\/session\.bridge\.js';\n/);
    expect(counts[USER_CARD]).toBe(1);
    expect(renames).toEqual([]); // the stylesheets move with their folder
  });

  it('renames the stylesheet of a component renamed alone only when the client can rename files', async () => {
    await start();
    const to = 'src/components/counter/tally.component.js';
    expect(apply(await willRename([COUNTER, to])).renames).toEqual([
      `${COUNTER_CSS} -> src/components/counter/tally.component.css`,
    ]);
    // Renamed together: nothing to add.
    expect(
      apply(await willRename([COUNTER, to], [COUNTER_CSS, 'src/components/counter/tally.component.css'])).renames,
    ).toEqual([]);
    await project.close();
    project = undefined;

    await start({});
    const edit = await willRename([COUNTER, to]);
    expect(edit.documentChanges).toBeUndefined();
    expect(Object.keys(edit.changes).map((uri) => project.fixture.file(uri))).toEqual(
      expect.arrayContaining([APP, HOME]),
    );
  });
});

describe('rewriteSpecifier', () => {
  const from = '/p/src/a/x.component.js';
  it('keeps the style of the specifier it replaces', () => {
    expect(rewriteSpecifier('./y.js', 0, from, '/p/src/b/y.js')).toBe('../b/y.js');
    expect(rewriteSpecifier('./y', 1, from, '/p/src/a/z/y.js')).toBe('./z/y');
    expect(rewriteSpecifier('./lib', 2, from, '/p/src/lib2/index.js')).toBe('../lib2');
    expect(rewriteSpecifier('./lib/', 2, from, '/p/src/lib2/index.js')).toBe('../lib2/');
    // The folder's index.js renamed: the file, without the extension the specifier lacked.
    expect(rewriteSpecifier('./lib', 2, from, '/p/src/a/lib/main.js')).toBe('./lib/main');
    expect(rewriteSpecifier('../x', 1, from, '/p/src/x.js')).toBe('../x');
  });
});
