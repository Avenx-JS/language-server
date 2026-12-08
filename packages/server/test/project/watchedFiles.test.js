// workspace/didChangeWatchedFiles in the project model: what the watchers
// register, which events are dropped before any work (node_modules, .git,
// distDir), batching, and which changes reach diagnostics.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileChangeType, WatchKind } from 'vscode-languageserver/node';
import { AVENX_SUFFIXES, detectFileKind } from '../../src/documents/fileKind.js';
import { DocumentStore } from '../../src/documents/store.js';
import { AVENX_FILES_GLOB, WATCHERS } from '../../src/features/projects.js';
import { ProjectModel } from '../../src/project/model.js';
import { createFixture, MONOREPO } from '../helpers/fixture.js';

/**
 * The file names a glob of the form `**` `/*{a,b,…}` matches, as a regex.
 * Enough for the patterns the server registers.
 * @param {string} glob
 * @returns {RegExp}
 */
function globToRegExp(glob) {
  const escape = (text) => text.replace(/[.+^$()|[\]\\]/g, '\\$&');
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (glob.startsWith('**/', i)) {
      source += '(?:.*/)?';
      i += 2;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '{') {
      const end = glob.indexOf('}', i);
      source += `(?:${glob
        .slice(i + 1, end)
        .split(',')
        .map(escape)
        .join('|')})`;
      i = end;
    } else {
      source += escape(char);
    }
  }
  return new RegExp(`^${source}$`);
}

describe('the watchers', () => {
  const contentGlob = globToRegExp(AVENX_FILES_GLOB);

  it('watch the content of every Avenx file kind, and only those', () => {
    for (const suffix of AVENX_SUFFIXES) {
      const path = `apps/shop/src/x/name${suffix}`;
      expect(detectFileKind(`file:///${path}`), suffix).not.toBe('other');
      expect(contentGlob.test(path), path).toBe(true);
    }
    for (const path of ['src/utils.js', 'src/a.component.ts', 'src/style.css', 'avenx.config.json']) {
      expect(contentGlob.test(path), path).toBe(false);
    }
    // Bridges, guards and the app file: the check of the whole application reads them.
    for (const kind of ['bridge', 'guard', 'app', 'component', 'page', 'componentCss', 'pageCss']) {
      expect(
        AVENX_SUFFIXES.some((suffix) => detectFileKind(`file:///x${suffix}`) === kind),
        kind,
      ).toBe(true);
    }
  });

  it('watch avenx.config.json fully, and files and folders appearing and disappearing', () => {
    expect(WATCHERS).toEqual([
      { globPattern: '**/avenx.config.json' },
      { globPattern: '**/*', kind: WatchKind.Create | WatchKind.Delete },
      { globPattern: AVENX_FILES_GLOB, kind: WatchKind.Change },
    ]);
  });
});

describe('watched-file events', () => {
  let fixture;
  let model;
  let projectChanges;
  let fileChanges;

  beforeEach(async () => {
    fixture = createFixture({
      ...MONOREPO,
      'apps/shop/src/global/session.bridge.js': '',
      'apps/shop/src/guards/auth.guard.js': '',
      'apps/shop/src/utils.js': '',
    });
    const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() };
    model = new ProjectModel({ documents: new DocumentStore({ logger: log }), logger: log });
    await model.addFolders([{ uri: fixture.uri('') }]);
    projectChanges = [];
    fileChanges = [];
    model.onDidChangeProject((change) => projectChanges.push(change));
    model.onDidChangeFile((path) => fileChanges.push(path));
  });
  afterEach(() => fixture.dispose());

  const events = (type, ...relatives) => relatives.map((relative) => ({ uri: fixture.uri(relative), type }));
  const send = (...lists) => model.handleWatchedFiles(lists.flat());
  const shop = () => model.projectFor(fixture.uri('apps/shop/avenx.config.json'));

  it('drops 1 000 creates below node_modules without touching a registry', async () => {
    const before = shop().registry.all().length;
    const paths = Array.from({ length: 1000 }, (_, i) => `node_modules/pkg-${i}/src/x-${i}.component.js`);
    // Below a project too, and with content changes, which some clients send regardless of the patterns.
    paths.push('apps/shop/node_modules/lib/a.component.js', 'apps/shop/.git/HEAD');
    await send(events(FileChangeType.Created, ...paths), events(FileChangeType.Changed, ...paths));
    expect(projectChanges).toEqual([]);
    expect(fileChanges).toEqual([]);
    expect(shop().registry.all()).toHaveLength(before);
  });

  it('passes created and deleted paths on, but not ignored ones', async () => {
    const created = [];
    const deleted = [];
    model.onDidCreatePath((path) => created.push(path));
    model.onDidDeletePath((path) => deleted.push(path));
    fixture.write('apps/shop/src/logo.svg', '<svg/>');
    await send(events(FileChangeType.Created, 'apps/shop/src/logo.svg', 'node_modules/pkg/x.js'));
    fixture.remove('apps/shop/src/logo.svg');
    await send(events(FileChangeType.Deleted, 'apps/shop/src/logo.svg'));
    expect(created).toEqual([fixture.path('apps/shop/src/logo.svg')]);
    expect(deleted).toEqual([fixture.path('apps/shop/src/logo.svg')]);
  });

  it("drops events in a project's distDir", async () => {
    fixture.write('apps/shop/dist/bundle.component.js', '');
    fixture.write('apps/admin/app/build/new.component.js', '');
    await send(
      events(FileChangeType.Created, 'apps/shop/dist/bundle.component.js', 'apps/admin/app/build/new.component.js'),
      events(FileChangeType.Changed, 'apps/shop/dist/bundle.component.js'),
    );
    expect(projectChanges).toEqual([]);
    expect(fileChanges).toEqual([]);
  });

  it('announces a registry change once per project and batch', async () => {
    const created = Array.from({ length: 200 }, (_, i) => `apps/shop/src/components/gen/c${i}.component.js`);
    for (const relative of created) {
      fixture.write(relative, '<p></p>');
    }
    // One notification per file, as some clients send them on a branch switch.
    await Promise.all(created.map((relative) => send(events(FileChangeType.Created, relative))));
    expect(projectChanges.map(({ project, reason }) => [project, reason])).toEqual([[shop(), 'registry']]);
    expect(shop().registry.entryForPath(fixture.path(created[199]))).toBeTruthy();
  });

  it('passes on content changes of bridges, guards, app files, components and stylesheets once each', async () => {
    const files = [
      'apps/shop/src/global/session.bridge.js',
      'apps/shop/src/guards/auth.guard.js',
      'apps/shop/main.app.js',
      'apps/shop/src/components/product-card.component.js',
      'apps/shop/src/components/product-card.component.css',
    ];
    await send(events(FileChangeType.Changed, ...files, ...files));
    expect(fileChanges).toEqual(files.map((relative) => fixture.path(relative)));
  });

  it('passes on no content change of other files', async () => {
    await send(events(FileChangeType.Changed, 'apps/shop/src/utils.js', 'apps/shop/package.json'));
    expect(fileChanges).toEqual([]);
  });

  it('passes on bridges, guards and app files that appear or vanish', async () => {
    fixture.write('apps/shop/src/global/prefs.bridge.js', '');
    fixture.remove('apps/shop/src/guards/auth.guard.js');
    await send(
      events(FileChangeType.Created, 'apps/shop/src/global/prefs.bridge.js'),
      events(FileChangeType.Deleted, 'apps/shop/src/guards/auth.guard.js'),
      events(FileChangeType.Created, 'apps/shop/src/new-helper.js'),
    );
    expect(fileChanges).toEqual([
      fixture.path('apps/shop/src/global/prefs.bridge.js'),
      fixture.path('apps/shop/src/guards/auth.guard.js'),
    ]);
  });

  it('does not pass on a component that changed and was then deleted in the same batch', async () => {
    const card = 'apps/shop/src/components/product-card.component.js';
    fixture.remove(card);
    await send(events(FileChangeType.Changed, card), events(FileChangeType.Deleted, card));
    expect(fileChanges).toEqual([]);
    expect(projectChanges.map(({ reason }) => reason)).toEqual(['registry']);
  });

  it('still applies a renamed folder, delete then create, in order', async () => {
    fixture.write('apps/shop/src/widgets/tile.component.js', '<p></p>');
    await send(events(FileChangeType.Created, 'apps/shop/src/widgets'));
    expect(shop().registry.entryForPath(fixture.path('apps/shop/src/widgets/tile.component.js'))).toBeTruthy();
    projectChanges = [];

    fixture.write('apps/shop/src/tiles/tile.component.js', '<p></p>');
    fixture.remove('apps/shop/src/widgets');
    await send(
      events(FileChangeType.Deleted, 'apps/shop/src/widgets'),
      events(FileChangeType.Created, 'apps/shop/src/tiles'),
    );
    expect(shop().registry.entryForPath(fixture.path('apps/shop/src/widgets/tile.component.js'))).toBeFalsy();
    expect(shop().registry.entryForPath(fixture.path('apps/shop/src/tiles/tile.component.js'))).toBeTruthy();
    expect(projectChanges).toHaveLength(1);
  });
});
