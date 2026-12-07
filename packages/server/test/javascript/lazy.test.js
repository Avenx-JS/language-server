// The whole server answers everything outside JavaScript without importing
// TypeScript (#36): only a JavaScript request loads it, and does not wait for
// it (#37).
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  CompletionRequest,
  DocumentFormattingRequest,
  DocumentSymbolRequest,
  HoverRequest,
  SemanticTokensRequest,
} from 'vscode-languageserver/node';
import { afterEach, expect, it } from 'vitest';
import { waitFor } from '../helpers/lsp.js';
import { startProject } from '../helpers/project.js';
import { typescriptLoaded } from './helpers.js';

// `avenx/status`; StatusRequest is not imported, since importing features/status.js before the server
// closes an import cycle (status.js -> server.js -> features/index.js -> status.js).
const STATUS = 'avenx/status';
const BUNDLED_VERSION = createRequire(import.meta.url)('typescript/package.json').version;

let session;
afterEach(() => session?.close());

it('never imports TypeScript without a JavaScript request', async () => {
  // Nothing before this test may have loaded it (Vitest runs each test file in its own process).
  expect(typescriptLoaded()).toBe(false);

  session = await startProject();
  const [counter] = await Promise.all([
    // Markup, not JavaScript: a tag name.
    session.openFixture('counter.component.js', { at: '<bu|tton @css button @click="count++">' }),
    session.openAll(),
  ]);
  const { textDocument, position } = counter;
  await session.diagnostics(counter.uri);
  await session.request(HoverRequest.type, { textDocument, position });
  await session.request(CompletionRequest.type, { textDocument, position });
  await session.request(SemanticTokensRequest.type, { textDocument });
  await session.request(DocumentSymbolRequest.type, { textDocument });
  await session.request(DocumentFormattingRequest.type, { textDocument, options: { tabSize: 4, insertSpaces: true } });
  const status = await session.request(STATUS, { uri: counter.uri });

  expect(status.project.typescript).toEqual({ version: BUNDLED_VERSION, source: 'bundled', loaded: false });
  expect(typescriptLoaded()).toBe(false);
});

it('answers the first JavaScript request without waiting for TypeScript, and loads it', async () => {
  session = await startProject();
  const { textDocument, position, uri } = await session.openFixture('counter.component.js', { at: '{{ co|unt }}' });
  const { items } = await session.request(CompletionRequest.type, { textDocument, position });
  // The Avenx items, at once; TypeScript loads in the background.
  expect(items.map((item) => item.label)).toContain('count');
  await waitFor(async () => (await session.request(STATUS, { uri })).project.typescript.loaded, 15000);
  expect(typescriptLoaded()).toBe(true);
}, 30000);

it('reports a workspace TypeScript only in a trusted workspace', async () => {
  for (const [initializationOptions, source] of [
    [{}, 'workspace'],
    [{ useWorkspaceAvenxCore: false }, 'bundled'],
  ]) {
    session = await startProject({ initializationOptions });
    const { fixture } = session;
    mkdirSync(fixture.path('node_modules/typescript/lib'), { recursive: true });
    writeFileSync(
      fixture.path('node_modules/typescript/package.json'),
      '{ "name": "typescript", "version": "99.0.0" }',
    );
    writeFileSync(fixture.path('node_modules/typescript/lib/typescript.js'), 'throw new Error("must not run");\n');
    const status = await session.request(STATUS, {});
    expect(status.projects[0].typescript).toMatchObject({ source, loaded: false });
    await session.close();
    session = undefined;
  }
});
