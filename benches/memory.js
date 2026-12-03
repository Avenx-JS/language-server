// Heap growth of the server over 1000 edits. Runs the server in this process
// (so the heap can be measured) and must be started with --expose-gc;
// benches/run.js does that and reads the JSON line this prints.
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import {
  CompletionRequest,
  ConfigurationRequest,
  createProtocolConnection,
  DidChangeTextDocumentNotification,
  DidOpenTextDocumentNotification,
  DocumentSymbolRequest,
  HoverRequest,
  InitializedNotification,
  InitializeRequest,
  PublishDiagnosticsNotification,
  SemanticTokensRequest,
  StreamMessageReader,
  StreamMessageWriter,
} from 'vscode-languageserver/node';
import { startServer } from '../packages/server/src/start.js';
import { createProject } from './support/project.js';
import { uriOf } from './support/client.js';

const EDITS = Number(process.env.MEMORY_EDITS ?? 1000);
const BASELINE_AFTER = Math.min(100, Math.floor(EDITS / 10));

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

const project = createProject({ components: 20 });
const clientToServer = new PassThrough();
const serverToClient = new PassThrough();
const noop = () => {};
const proc = { on: () => proc, off: () => proc, exit: noop, pid: process.pid };
startServer({ kind: 'stdio' }, { stdin: clientToServer, stdout: serverToClient, proc, exit: noop, console: {} });
const client = createProtocolConnection(
  new StreamMessageReader(serverToClient),
  new StreamMessageWriter(clientToServer),
);
client.onRequest(ConfigurationRequest.type, ({ items }) => items.map(() => ({ diagnostics: { debounceMs: 0 } })));
const waiting = new Map();
client.onNotification(PublishDiagnosticsNotification.type, ({ uri, version }) => {
  const key = `${uri}@${version}`;
  waiting.get(key)?.();
  waiting.delete(key);
});
client.listen();

await client.sendRequest(InitializeRequest.type, {
  processId: null,
  rootUri: uriOf(project.root),
  workspaceFolders: [{ uri: uriOf(project.root), name: 'memory' }],
  capabilities: { workspace: { configuration: true } },
});
await client.sendNotification(InitializedNotification.type, {});

const path = project.componentPath(3);
const uri = uriOf(path);
const original = readFileSync(path, 'utf8');
await client.sendNotification(DidOpenTextDocumentNotification.type, {
  textDocument: { uri, languageId: 'avenx', version: 1, text: original },
});

// Each edit types into the template and then does what an editor does
// after a keystroke: waits for diagnostics, asks for completion, hover,
// the outline and semantic tokens.
const anchor = original.indexOf('<p>Closed</p>');
const line = original.slice(0, anchor).split('\n').length - 1;
let before = 0;
for (let version = 2; version <= EDITS + 1; version++) {
  const text = `${original.slice(0, anchor)}<p>{{ count }} ${version % 50}</p>${original.slice(anchor + 13)}`;
  const published = new Promise((resolve) => waiting.set(`${uri}@${version}`, resolve));
  await client.sendNotification(DidChangeTextDocumentNotification.type, {
    textDocument: { uri, version },
    contentChanges: [{ text }],
  });
  const position = { line, character: 9 };
  await Promise.all([
    published,
    client.sendRequest(CompletionRequest.type, { textDocument: { uri }, position }),
    client.sendRequest(HoverRequest.type, { textDocument: { uri }, position }),
    client.sendRequest(DocumentSymbolRequest.type, { textDocument: { uri } }),
    client.sendRequest(SemanticTokensRequest.type, { textDocument: { uri } }),
  ]);
  if (version - 1 === BASELINE_AFTER) {
    before = await heapMB();
  }
}
const after = await heapMB();

client.dispose();
project.dispose();
console.log(JSON.stringify({ edits: EDITS, baselineAfter: BASELINE_AFTER, before, after, growth: after - before }));
process.exit(0);
