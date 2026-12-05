// The binary an editor starts (bin/avenx-language-server.js --stdio) in a
// child process, on test/fixtures/basic-project.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { HoverRequest } from 'vscode-languageserver/node';
import { startProject } from '../helpers/project.js';

let session;

beforeAll(async () => {
  session = await startProject({ transport: 'child-process' });
}, 30000);
afterAll(() => session?.close());

it('reports a fixture diagnostic', async () => {
  const { uri } = await session.openFixture('undeclared.component.js');
  const diagnostics = await session.diagnostics(uri);
  expect(diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.range.start.line])).toEqual([['AVX_W03', 3]]);
});

it('answers requests on a fixture document', async () => {
  const { textDocument, position } = await session.openFixture('counter.component.js', {
    at: 'Current count: {{ cou|nt }}',
  });
  const hover = await session.request(HoverRequest.type, { textDocument, position });
  expect(hover.contents.value).toContain('count: number');
});
