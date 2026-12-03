// A minimal LSP client for the benchmarks: starts the real server binary over
// stdio, as an editor does.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CompletionRequest,
  ConfigurationRequest,
  createProtocolConnection,
  DidChangeTextDocumentNotification,
  DidOpenTextDocumentNotification,
  ExitNotification,
  InitializedNotification,
  InitializeRequest,
  LogMessageNotification,
  PublishDiagnosticsNotification,
  ShutdownRequest,
  StreamMessageReader,
  StreamMessageWriter,
} from 'vscode-languageserver/node';

const BIN = fileURLToPath(new URL('../../packages/server/bin/avenx-language-server.js', import.meta.url));

export const uriOf = (path) => pathToFileURL(path).href;

/**
 * Starts the server on a project and initializes it.
 * @param {string} root Project root, opened as the only workspace folder.
 * @param {object} [options]
 * @param {object} [options.settings] What the client answers for the `avenx` section.
 * @param {string[]} [options.nodeArgs]
 * @param {object} [options.initializationOptions]
 * @param {(message: string) => void} [options.onLog] Receives the server's log messages.
 */
export async function startServer(root, { settings = {}, nodeArgs = [], initializationOptions = {}, onLog } = {}) {
  const started = performance.now();
  const child = spawn(process.execPath, [...nodeArgs, BIN, '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const connection = createProtocolConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin),
  );
  connection.onRequest(ConfigurationRequest.type, ({ items }) => items.map(() => settings));
  /** @type {Array<(params: import('vscode-languageserver/node').PublishDiagnosticsParams) => void>} */
  const diagnosticsListeners = [];
  connection.onNotification(PublishDiagnosticsNotification.type, (params) => {
    for (const listener of [...diagnosticsListeners]) {
      listener(params);
    }
  });
  if (onLog) {
    connection.onNotification(LogMessageNotification.type, ({ message }) => onLog(message));
  }
  connection.listen();

  await connection.sendRequest(InitializeRequest.type, {
    processId: process.pid,
    rootUri: uriOf(root),
    workspaceFolders: [{ uri: uriOf(root), name: 'bench' }],
    initializationOptions,
    capabilities: {
      workspace: { configuration: true },
      textDocument: { completion: { completionItem: { snippetSupport: true } } },
    },
  });
  await connection.sendNotification(InitializedNotification.type, {});

  const versions = new Map();

  return {
    started,
    connection,

    /**
     * Resolves with the first diagnostics for `uri` (of `version`, when given).
     * @param {string} uri
     * @param {number} [version]
     */
    nextDiagnostics(uri, version) {
      return new Promise((resolve) => {
        const listener = (params) => {
          if (params.uri === uri && (version === undefined || params.version === version)) {
            diagnosticsListeners.splice(diagnosticsListeners.indexOf(listener), 1);
            resolve(params);
          }
        };
        diagnosticsListeners.push(listener);
      });
    },

    /**
     * Opens a file, with its text on disk unless `text` is given.
     * @param {string} path
     * @param {string} [text]
     */
    async open(path, text = readFileSync(path, 'utf8')) {
      const uri = uriOf(path);
      versions.set(uri, 1);
      await connection.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: { uri, languageId: 'avenx', version: 1, text },
      });
      return uri;
    },

    /**
     * Replaces the whole text and returns the new version.
     * @param {string} uri
     * @param {string} text
     */
    async change(uri, text) {
      const version = (versions.get(uri) ?? 1) + 1;
      versions.set(uri, version);
      await connection.sendNotification(DidChangeTextDocumentNotification.type, {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
      return version;
    },

    /**
     * @param {string} uri
     * @param {{ line: number, character: number }} position
     */
    completion(uri, position) {
      return connection.sendRequest(CompletionRequest.type, { textDocument: { uri }, position });
    },

    async stop() {
      try {
        await connection.sendRequest(ShutdownRequest.type);
        await connection.sendNotification(ExitNotification.type);
      } catch {
        // already gone
      }
      // Let the server exit by itself (it writes --cpu-prof output on exit), then make sure.
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((r) => setTimeout(r, 3000)),
      ]);
      connection.dispose();
      child.kill();
    },
  };
}
