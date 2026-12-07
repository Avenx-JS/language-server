// avenx/status and avenx/statusChanged over a real LSP connection (in-process).
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bundledAvenxCore } from '../src/avenx/adapter.js';
import { documentsFeature } from '../src/features/documents.js';
import { projectsFeature } from '../src/features/projects.js';
import { StatusChangedNotification, StatusRequest, statusFeature } from '../src/features/status.js';
import { version } from '../src/version.js';
import { createFixture } from './helpers/fixture.js';
import { startInProcess, waitFor } from './helpers/lsp.js';

const BUNDLED = bundledAvenxCore();

let fixture;
let session;

beforeEach(() => {
  fixture = createFixture({
    'avenx.config.json': {},
    'src/components/card.component.js': '<p>card</p>\n',
  });
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start() {
  session = startInProcess({ features: [documentsFeature, projectsFeature, statusFeature] });
  await session.initialize({ capabilities: {}, workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }] });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
}

describe('avenx/status', () => {
  it('names the server and the avenx-core of each project', async () => {
    await start();
    const status = await session.client.sendRequest(StatusRequest.method, {});
    expect(status.server).toEqual({ name: 'avenx-language-server', version });
    expect(status.projects).toEqual([
      {
        rootUri: fixture.uri('').replace(/\/$/, ''),
        avenxCore: {
          version: BUNDLED.version,
          source: 'bundled',
          supported: true,
          uri: pathToFileURL(BUNDLED.dir).href,
        },
        // Without the javascript feature.
        typescript: null,
      },
    ]);
    expect(status).not.toHaveProperty('project');
  });

  it('answers the project of a file, or null', async () => {
    await start();
    const inside = await session.client.sendRequest(StatusRequest.method, {
      uri: fixture.uri('src/components/card.component.js'),
    });
    expect(inside.project.avenxCore.source).toBe('bundled');
    const outside = await session.client.sendRequest(StatusRequest.method, { uri: 'untitled:Untitled-1' });
    expect(outside.project).toBeNull();
  });

  it('tells the client when projects change', async () => {
    await start();
    let changes = 0;
    session.client.onNotification(StatusChangedNotification.method, () => changes++);
    fixture.write('other/avenx.config.json', {});
    fixture.write('other/src/pages/home.page.js', '<h1>Home</h1>\n');
    await session.client.sendNotification('workspace/didChangeWatchedFiles', {
      changes: [{ uri: fixture.uri('other/avenx.config.json'), type: 1 }],
    });
    await waitFor(() => changes > 0, 4000);
    const status = await session.client.sendRequest(StatusRequest.method, {});
    expect(status.projects).toHaveLength(2);
  });
});
