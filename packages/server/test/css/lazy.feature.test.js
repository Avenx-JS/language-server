// The CSS language service is imported on the first CSS request, never at
// startup. In a file of its own: whether it was imported is module state.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { CompletionRequest } from 'vscode-languageserver/node';
import { isCssLanguageServiceLoaded } from '../../src/css/registry.js';
import { startProject } from '../helpers/project.js';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

let project;
afterEach(async () => {
  await project?.close();
  project = undefined;
});

it('is not imported during initialize, only by the first CSS request', async () => {
  project = await startProject();
  expect(isCssLanguageServiceLoaded()).toBe(false);

  const { textDocument, position } = await project.openFixture('counter.component.css', { at: 'pad|ding: 2rem' });
  const list = await project.request(CompletionRequest.type, { textDocument, position });
  expect(isCssLanguageServiceLoaded()).toBe(true);
  expect(list.items.map((item) => item.label)).toContain('padding');
});

it('is imported in one place only, dynamically', () => {
  const files = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith('.js') ? [join(dir, entry.name)] : [],
    );
  const importers = files(SRC)
    .filter((file) => readFileSync(file, 'utf8').includes("'vscode-css-languageservice'"))
    .map((file) => relative(SRC, file).split(sep).join('/'));
  expect(importers).toEqual(['css/registry.js']);
  expect(readFileSync(join(SRC, 'css/registry.js'), 'utf8')).not.toMatch(/^import .*vscode-css-languageservice/m);
});
