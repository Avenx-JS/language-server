// The TypeScript language service of #36: its first answer (TypeScript cold),
// answers after an edit, and the heap one project's service holds. Runs the
// JavaScript registry in this process, which must be fresh (nothing loaded
// TypeScript yet) and started with --expose-gc; benches/run.js does that and
// reads the JSON line this prints.
import { readFileSync } from 'node:fs';
import { AvenxCoreResolver } from '../packages/server/src/avenx/adapter.js';
import { DocumentStore } from '../packages/server/src/documents/store.js';
import { JavaScriptRegistry } from '../packages/server/src/javascript/registry.js';
import { ProjectModel } from '../packages/server/src/project/model.js';
import { uriOf } from './support/client.js';
import { createProject } from './support/project.js';

const EDITS = 40;
const COMPONENTS = 20;

if (typeof globalThis.gc !== 'function') {
  throw new Error('Run with --expose-gc.');
}

/** Heap in use after full collections, in MB. */
async function heapMB() {
  for (let i = 0; i < 3; i++) {
    globalThis.gc();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return process.memoryUsage().heapUsed / 1024 / 1024;
}

const project = createProject({ components: COMPONENTS, largeLines: 300 });
const silent = () => {};
const logger = { error: silent, warn: silent, info: silent, debug: silent, log: silent };
const documents = new DocumentStore({ logger });
const cores = new AvenxCoreResolver({ logger });
const projects = new ProjectModel({ documents, logger, cores });
await projects.addFolders([{ uri: uriOf(project.root) }]);
const registry = new JavaScriptRegistry({ documents, projects, cores, logger });

/**
 * Quick info at the first `{{ ` of a file: what a hover asks.
 * @param {string} uri
 */
async function quickInfo(uri) {
  const service = await registry.serviceFor(uri);
  return service.request(uri, 'quickInfo', null, ({ languageService, fileName, file, document }) =>
    languageService.getQuickInfoAtPosition(fileName, file.toGenerated(document.text.indexOf('{{ ') + 3)),
  );
}

const before = await heapMB();

// Cold: the server's first JavaScript request loads TypeScript, makes the
// service and type-checks the libraries.
const uri = uriOf(project.large);
const original = readFileSync(project.large, 'utf8');
documents.open({ uri, languageId: 'avenx', version: 1, text: original });
let started = performance.now();
if (!(await quickInfo(uri))) {
  throw new Error('No quick info in the large component.');
}
const cold = performance.now() - started;

// Edits: typing in an action body, then the same request.
const anchor = original.indexOf('</action>');
const edits = [];
for (let version = 2; version <= EDITS + 1; version++) {
  const text = `${original.slice(0, anchor)}  void ${version};\n${original.slice(anchor)}`;
  documents.change({ uri, version }, [{ text }]);
  started = performance.now();
  await quickInfo(uri);
  edits.push(performance.now() - started);
}

// Heap: every component of the project in the program.
for (let i = 0; i < COMPONENTS; i++) {
  const path = project.componentPath(i);
  documents.open({ uri: uriOf(path), languageId: 'avenx', version: 1, text: readFileSync(path, 'utf8') });
  await quickInfo(uriOf(path));
}
const after = await heapMB();

registry.dispose();
project.dispose();
console.log(JSON.stringify({ cold, edits, heap: after - before }));
process.exit(0);
