// The JavaScript services of a workspace: created on demand, one per project,
// sharing one DocumentRegistry, disposed when idle or gone (#36).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadTypeScript } from '../../src/javascript/typescript.js';
import { waitFor } from '../helpers/lsp.js';
import { COUNTER, createWorkspace } from './helpers.js';

const COUNTER_FILE = 'src/components/counter/counter.component.js';
const OTHER_FILE = 'other/src/components/other.component.js';

let workspace;
afterEach(() => workspace?.dispose());

/** A `load` that counts loads and `createDocumentRegistry` calls. */
function countingLoad() {
  const counts = { loads: 0, registries: 0 };
  const load = (location) => {
    counts.loads++;
    const ts = loadTypeScript(location);
    return Object.create(ts, {
      createDocumentRegistry: {
        value: (...args) => {
          counts.registries++;
          return ts.createDocumentRegistry(...args);
        },
      },
    });
  };
  return { counts, load };
}

describe('JavaScriptRegistry', () => {
  it('loads TypeScript on the first request only, once for all projects', async () => {
    const { counts, load } = countingLoad();
    const onLoad = vi.fn();
    workspace = await createWorkspace(
      { [COUNTER_FILE]: COUNTER, 'other/avenx.config.json': {}, [OTHER_FILE]: '<p>{{ 1 }}</p>\n' },
      { load, onLoad },
    );
    const { registry, projects } = workspace;
    const project = workspace.project();
    expect(registry.status(project)).toMatchObject({ source: 'bundled', loaded: false });
    expect(counts.loads).toBe(0);

    const [first, again] = await Promise.all([
      registry.serviceFor(workspace.uri(COUNTER_FILE)),
      registry.serviceFor(workspace.uri(COUNTER_FILE)),
    ]);
    expect(first).toBe(again);
    expect(registry.status(project).loaded).toBe(true);
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(workspace.logs).toContainEqual({ level: 'info', message: expect.stringMatching(/^Loaded TypeScript /) });

    const other = await registry.serviceFor(workspace.uri(OTHER_FILE));
    expect(other).not.toBe(first);
    expect(other.project).toBe(projects.projectFor(workspace.uri(OTHER_FILE)));
    expect(registry.size).toBe(2);
    expect(counts).toEqual({ loads: 1, registries: 1 });
  });

  it('has no service outside a project', async () => {
    workspace = await createWorkspace({});
    expect(await workspace.registry.serviceFor('untitled:Untitled-1')).toBeNull();
    expect(workspace.registry.size).toBe(0);
  });

  it('disposes a service whose project has no open document, and makes a new one on the next request', async () => {
    workspace = await createWorkspace({ [COUNTER_FILE]: COUNTER }, { idleMs: 30 });
    const { registry } = workspace;
    workspace.open(COUNTER_FILE);
    const service = await registry.serviceFor(workspace.uri(COUNTER_FILE));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(service.disposed).toBe(false);

    workspace.close(COUNTER_FILE);
    await waitFor(() => service.disposed, 2000);
    expect(registry.size).toBe(0);

    workspace.open(COUNTER_FILE);
    const recreated = await registry.serviceFor(workspace.uri(COUNTER_FILE));
    expect(recreated).not.toBe(service);
    expect(await workspace.quickInfo(COUNTER_FILE, 'count = 0;')).toBe('let count: number');
  });

  it('keeps the service when a document is reopened before the timeout', async () => {
    workspace = await createWorkspace({ [COUNTER_FILE]: COUNTER }, { idleMs: 50 });
    workspace.open(COUNTER_FILE);
    const service = await workspace.registry.serviceFor(workspace.uri(COUNTER_FILE));
    workspace.close(COUNTER_FILE);
    workspace.open(COUNTER_FILE);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(service.disposed).toBe(false);
  });

  it('starts the idle timer for a service asked about a closed file', async () => {
    workspace = await createWorkspace({ [COUNTER_FILE]: COUNTER }, { idleMs: 30 });
    expect(await workspace.quickInfo(COUNTER_FILE, 'count = 0;')).toBe('let count: number');
    const service = await workspace.registry.serviceOf(workspace.project());
    await waitFor(() => service.disposed, 2000);
  });

  it('disposes the service of a removed project', async () => {
    workspace = await createWorkspace({ [COUNTER_FILE]: COUNTER });
    const service = await workspace.registry.serviceOf(workspace.project());
    await workspace.projects.removeFolders([{ uri: workspace.uri('') }]);
    await waitFor(() => service.disposed, 2000);
    expect(workspace.registry.size).toBe(0);
  });

  it('replaces a broken service', async () => {
    workspace = await createWorkspace({ [COUNTER_FILE]: COUNTER });
    const uri = workspace.open(COUNTER_FILE);
    const service = await workspace.registry.serviceFor(uri);
    await service
      .request(uri, 'crash', null, () => {
        throw new Error('boom');
      })
      .catch(() => {});
    const replacement = await workspace.registry.serviceFor(uri);
    expect(replacement).not.toBe(service);
    expect(service.disposed).toBe(true);
  });

  it('retries a TypeScript that failed to load', async () => {
    let fail = true;
    workspace = await createWorkspace(
      { [COUNTER_FILE]: COUNTER },
      {
        load: (location) => {
          if (fail) throw new Error('cannot load');
          return loadTypeScript(location);
        },
      },
    );
    await expect(workspace.registry.serviceOf(workspace.project())).rejects.toThrow('cannot load');
    expect(workspace.logs).toContainEqual({
      level: 'error',
      message: expect.stringMatching(/^Could not load TypeScript/),
    });
    expect(workspace.registry.size).toBe(0);
    fail = false;
    await expect(workspace.registry.serviceOf(workspace.project())).resolves.toBeTruthy();
  });

  it('disposes every service on dispose and refuses new ones', async () => {
    workspace = await createWorkspace({ [COUNTER_FILE]: COUNTER });
    const service = await workspace.registry.serviceOf(workspace.project());
    workspace.registry.dispose();
    await waitFor(() => service.disposed, 2000);
    await expect(workspace.registry.serviceOf(workspace.project())).rejects.toThrow(/disposed/);
  });

  it('reports a trusted workspace TypeScript, and never an untrusted one', async () => {
    const files = {
      'node_modules/typescript/package.json': { name: 'typescript', version: '99.0.0' },
      'node_modules/typescript/lib/typescript.js': 'throw new Error("must not run");\n',
    };
    workspace = await createWorkspace(files);
    expect(workspace.registry.status(workspace.project())).toEqual({
      version: '99.0.0',
      source: 'workspace',
      loaded: false,
    });
    workspace.dispose();

    workspace = await createWorkspace({ ...files, [COUNTER_FILE]: COUNTER }, { trusted: false });
    expect(workspace.registry.status(workspace.project())).toMatchObject({ source: 'bundled' });
    expect(await workspace.quickInfo(COUNTER_FILE, 'count = 0;')).toBe('let count: number');
  });
});

describe('JavaScriptRegistry#readyServiceFor', () => {
  it('answers null while the service is made, starting it, and the service once it is ready', async () => {
    workspace = await createWorkspace({ [COUNTER_FILE]: COUNTER });
    const uri = workspace.open(COUNTER_FILE);
    expect(workspace.registry.readyServiceFor(uri)).toBeNull();
    expect(workspace.registry.size).toBe(1);
    const service = await workspace.registry.serviceFor(uri);
    expect(workspace.registry.readyServiceFor(uri)).toBe(service);
    expect(workspace.registry.readyServiceFor('untitled:Untitled-1')).toBeNull();
  });

  it('does not retry a failed service on every request', async () => {
    let loads = 0;
    workspace = await createWorkspace(
      { [COUNTER_FILE]: COUNTER },
      {
        load: () => {
          loads++;
          throw new Error('cannot load');
        },
      },
    );
    const uri = workspace.open(COUNTER_FILE);
    expect(workspace.registry.readyServiceFor(uri)).toBeNull();
    await waitFor(() => workspace.registry.size === 0, 2000);
    expect(workspace.registry.readyServiceFor(uri)).toBeNull();
    expect(workspace.registry.readyServiceFor(uri)).toBeNull();
    expect(loads).toBe(1);
  });

  it('answers null once disposed', async () => {
    workspace = await createWorkspace({ [COUNTER_FILE]: COUNTER });
    const uri = workspace.open(COUNTER_FILE);
    workspace.registry.dispose();
    expect(workspace.registry.readyServiceFor(uri)).toBeNull();
  });
});
