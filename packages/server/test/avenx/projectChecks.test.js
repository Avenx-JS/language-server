import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AvenxCoreResolver } from '../../src/avenx/adapter.js';
import { ProjectChecks } from '../../src/avenx/projectChecks.js';
import { pathKey } from '../../src/project/paths.js';
import { createFixture } from '../helpers/fixture.js';

const CONFIG = { srcDir: 'src', distDir: 'dist' };

let core;
let fixture;
let checks;

beforeAll(async () => {
  core = await new AvenxCoreResolver({ preferWorkspace: false }).bundled();
});
afterEach(() => {
  checks?.dispose();
  fixture?.dispose();
});

/** A core whose checker answers `checkProject` with `records(options)`. */
function fakeCore(records = () => [], { dir = '/nowhere/avenx-core' } = {}) {
  const checkProject = vi.fn((options) => records(options));
  return { dir, checker: async () => ({ checkProject }), checkProject };
}

describe('ProjectChecks', () => {
  it('reports in the worker what the main thread reports', async () => {
    fixture = createFixture({
      'avenx.config.json': CONFIG,
      'src/components/card/card.component.js': '<state a="1" />\n<p>{{ missing }}</p>\n',
      'src/pages/home/home.page.js': '<main><Card /></main>\n',
    });
    const job = { key: 'p', core, root: fixture.root, config: CONFIG, overlay: new Map() };
    checks = new ProjectChecks();
    const inWorker = await checks.run(job);
    const onMain = (await core.checker()).checkProject(job);

    expect(inWorker.map((record) => record.code)).toContain('AVX_W03');
    expect(inWorker).toEqual(onMain);
  });

  it('checks the open text in the worker, not the file on disk', async () => {
    fixture = createFixture({
      'avenx.config.json': CONFIG,
      'src/components/card/card.component.js': '<state a="1" />\n<p>{{ a }}</p>\n',
    });
    const overlay = new Map([
      [pathKey(fixture.path('src/components/card/card.component.js')), '<state a="1" />\n<p>{{ typo }}</p>\n'],
    ]);
    checks = new ProjectChecks();
    const records = await checks.run({ key: 'p', core, root: fixture.root, config: CONFIG, overlay });
    expect(records.map((record) => record.message).join('\n')).toMatch(/typo/);
  });

  it('runs one check at a time and drops checks a newer one of the same project supersedes', async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const order = [];
    const fake = fakeCore((options) => {
      order.push(options.root);
      return [{ code: options.root }];
    });
    // The first check waits on the gate, so the others queue up behind it.
    const blocking = { dir: fake.dir, checker: async () => (await gate, { checkProject: fake.checkProject }) };
    checks = new ProjectChecks({ useWorker: false });

    const first = checks.run({ key: 'a', core: blocking, root: 'a1', config: {}, overlay: new Map() });
    const queued = checks.run({ key: 'a', core: fake, root: 'a2', config: {}, overlay: new Map() });
    const other = checks.run({ key: 'b', core: fake, root: 'b1', config: {}, overlay: new Map() });
    const latest = checks.run({ key: 'a', core: fake, root: 'a3', config: {}, overlay: new Map() });
    release();

    expect(await queued).toBeNull(); // replaced while waiting, never run
    expect(await first).toBeNull(); // ran, but a3 is newer
    expect(await other).toEqual([{ code: 'b1' }]);
    expect(await latest).toEqual([{ code: 'a3' }]);
    expect(order).toEqual(['a1', 'b1', 'a3']);
  });

  it('drops the running and the queued check of a cancelled project', async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const fake = fakeCore((options) => [{ code: options.root }]);
    const blocking = { dir: fake.dir, checker: async () => (await gate, { checkProject: fake.checkProject }) };
    checks = new ProjectChecks({ useWorker: false });

    const running = checks.run({ key: 'a', core: blocking, root: 'a1', config: {}, overlay: new Map() });
    const queued = checks.run({ key: 'b', core: fake, root: 'b1', config: {}, overlay: new Map() });
    const kept = checks.run({ key: 'c', core: fake, root: 'c1', config: {}, overlay: new Map() });
    checks.cancel('a');
    checks.cancel('b');
    release();

    expect(await running).toBeNull();
    expect(await queued).toBeNull();
    expect(await kept).toEqual([{ code: 'c1' }]);
    expect(fake.checkProject).toHaveBeenCalledTimes(2); // a1 ran, its result is dropped; b1 never ran
  });

  it('checks on the main thread when the worker cannot load avenx-core', async () => {
    const warn = vi.fn();
    const fake = fakeCore(() => [{ code: 'AVX_W01' }]);
    checks = new ProjectChecks({ logger: { warn } });
    const job = { key: 'p', core: fake, root: '/x', config: {}, overlay: new Map() };

    expect(await checks.run(job)).toEqual([{ code: 'AVX_W01' }]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/main thread/));
    // And stays there.
    expect(await checks.run(job)).toEqual([{ code: 'AVX_W01' }]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('returns no records when avenx-core has no checker', async () => {
    checks = new ProjectChecks({ useWorker: false });
    const job = { key: 'p', core: { checker: async () => null }, root: '/x', config: {}, overlay: new Map() };
    expect(await checks.run(job)).toEqual([]);
  });

  it('resolves pending checks with null on dispose', async () => {
    const never = { checker: () => new Promise(() => {}) };
    checks = new ProjectChecks({ useWorker: false });
    const running = checks.run({ key: 'a', core: never, root: '/a', config: {}, overlay: new Map() });
    const waiting = checks.run({ key: 'b', core: never, root: '/b', config: {}, overlay: new Map() });
    checks.dispose();
    expect(await running).toBeNull();
    expect(await waiting).toBeNull();
  });
});
