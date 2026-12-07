// Protocol-test helpers: the real server, a fixture project from
// test/fixtures/ and an LSP client that opens its files. See CONTRIBUTING.md.
import { spawn } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createProtocolConnection,
  DidOpenTextDocumentNotification,
  DocumentDiagnosticRequest,
  ExitNotification,
  InitializedNotification,
  InitializeRequest,
  LogMessageNotification,
  ShutdownRequest,
  StreamMessageReader,
  StreamMessageWriter,
  ConfigurationRequest,
} from 'vscode-languageserver/node';
import { startInProcess, waitFor } from './lsp.js';

/** test/fixtures/, the checked-in fixture projects. */
export const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));

const BIN = fileURLToPath(new URL('../../bin/avenx-language-server.js', import.meta.url));

/** The cursor marker of {@link parseCursor} and `openFixture(..., { at })`. */
export const CURSOR = '|';

/**
 * Client capabilities of the protocol tests: pulled diagnostics (answered on
 * request, so no waiting for a publish), snippets and markdown hovers.
 */
export const CLIENT_CAPABILITIES = {
  textDocument: {
    diagnostic: { dynamicRegistration: false },
    completion: { completionItem: { snippetSupport: true } },
    hover: { contentFormat: ['markdown', 'plaintext'] },
  },
  workspace: { configuration: true, workspaceFolders: true },
};

/**
 * Splits a text with one cursor marker into the text without it and the
 * marker's position.
 * @param {string} source Text with exactly one `|`.
 * @param {string} [marker]
 * @returns {{ text: string, offset: number, position: { line: number, character: number } }}
 */
export function parseCursor(source, marker = CURSOR) {
  const offset = source.indexOf(marker);
  if (offset < 0) {
    throw new Error(`No cursor marker "${marker}" in ${JSON.stringify(source)}`);
  }
  if (source.indexOf(marker, offset + marker.length) >= 0) {
    throw new Error(`More than one cursor marker "${marker}" in ${JSON.stringify(source)}`);
  }
  const text = source.slice(0, offset) + source.slice(offset + marker.length);
  return { text, offset, position: positionAt(text, offset) };
}

/**
 * The LSP position (UTF-16) of an offset.
 * @param {string} text
 * @param {number} offset
 */
export function positionAt(text, offset) {
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines.at(-1).length };
}

/**
 * Finds a cursor in a file: `at` is a snippet of the file with `|` where the
 * cursor goes. The snippet without the marker must occur exactly once.
 * @param {string} text The file.
 * @param {string} at
 * @param {string} [name] For error messages.
 */
export function cursorIn(text, at, name = 'the file') {
  const { text: snippet, offset } = parseCursor(at);
  const start = text.indexOf(snippet);
  if (start < 0) {
    throw new Error(`${JSON.stringify(snippet)} is not in ${name}`);
  }
  if (text.indexOf(snippet, start + 1) >= 0) {
    throw new Error(`${JSON.stringify(snippet)} occurs more than once in ${name}; make it longer`);
  }
  return positionAt(text, start + offset);
}

/**
 * An avenx-core package directory to install into every copied fixture
 * project, so the server loads it as the workspace's avenx-core instead of
 * its bundled one. The nightly compatibility workflow sets it to the newest
 * published avenx-core.
 */
export const AVENX_CORE_DIR = process.env.AVENX_CORE_DIR ? resolve(process.env.AVENX_CORE_DIR) : null;

/**
 * Copies a fixture project to a temporary directory, so a test may change
 * files and the project resolves no avenx-core from this repository's
 * node_modules (it gets the server's bundled one, or {@link AVENX_CORE_DIR}).
 * @param {string} [name] A directory below test/fixtures/.
 */
export function copyFixtureProject(name = 'basic-project') {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), `avenx-ls-${name}-`)));
  cpSync(join(FIXTURES_DIR, name), root, { recursive: true });
  if (AVENX_CORE_DIR) {
    // A link, not a copy: avenx-core's own dependencies resolve next to the
    // real directory. `junction` works without rights on Windows; elsewhere it is ignored.
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    symlinkSync(AVENX_CORE_DIR, join(root, 'node_modules', 'avenx-core'), 'junction');
  }
  return {
    root,
    path: (file) => join(root, ...file.split('/')),
    uri: (file) => pathToFileURL(join(root, ...file.split('/'))).href,
    /** The path relative to the project, with forward slashes, of a URI in it. */
    file: (uri) => relative(root, fileURLToPath(uri)).split(sep).join('/'),
    /** Every file of the project, relative with forward slashes. */
    files: () => listFiles(root).map((path) => relative(root, path).split(sep).join('/')),
    dispose: () => {
      if (AVENX_CORE_DIR) {
        // Remove the link itself first, so nothing can follow it into the linked avenx-core.
        unlinkSync(join(root, 'node_modules', 'avenx-core'));
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** @param {string} dir */
function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? entry.name === 'node_modules'
          ? []
          : listFiles(join(dir, entry.name))
        : [join(dir, entry.name)],
    )
    .sort();
}

/**
 * Starts the real server on a copy of a fixture project, initialized with the
 * project as the workspace folder, and waits until the server has found it.
 * @param {object} [options]
 * @param {string} [options.project] A directory below test/fixtures/.
 * @param {'in-process' | 'child-process'} [options.transport] `in-process` (the
 *   default) runs the server's stdio transport over in-memory streams, so its
 *   coverage counts; `child-process` spawns bin/avenx-language-server.js --stdio.
 * @param {ReadonlyArray<object>} [options.features] Only these features (in-process only).
 * @param {object} [options.settings] What the client answers for the `avenx` settings section.
 * @param {object} [options.capabilities] Client capabilities, instead of {@link CLIENT_CAPABILITIES}.
 * @param {object} [options.initializationOptions]
 */
export async function startProject({
  project = 'basic-project',
  transport = 'in-process',
  features,
  settings = {},
  capabilities = CLIENT_CAPABILITIES,
  initializationOptions,
} = {}) {
  const fixture = copyFixtureProject(project);
  const connection = transport === 'child-process' ? spawnServer() : inProcessServer(features);
  const { client, logs } = connection;
  client.onRequest(ConfigurationRequest.type, ({ items }) =>
    items.map(({ section }) => (section === 'avenx' ? settings : null)),
  );

  const opened = new Map();
  const session = {
    client,
    logs,
    fixture,
    /** The `initialize` result. */
    initializeResult: null,

    /**
     * Opens a file of the project with its text on disk (or `text`) and
     * returns its URI, text and the cursor position.
     * @param {string} name A path relative to the project, or a file name
     *   that occurs once in it (`counter.component.js`).
     * @param {object} [options]
     * @param {string} [options.at] A snippet of the file with `|` at the cursor.
     * @param {string} [options.text] Contents instead of the file on disk; a `|` in it is the cursor.
     */
    async openFixture(name, { at, text } = {}) {
      const file = resolveFile(fixture, name);
      const uri = fixture.uri(file);
      let content = text ?? readFileSync(fixture.path(file), 'utf8');
      let position = null;
      if (text !== undefined && text.includes(CURSOR)) {
        ({ text: content, position } = parseCursor(text));
      } else if (at !== undefined) {
        position = cursorIn(content, at, file);
      }
      const version = (opened.get(uri)?.version ?? 0) + 1;
      opened.set(uri, { text: content, version });
      await client.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: { uri, languageId: 'avenx', version, text: content },
      });
      return { uri, file, text: content, position, textDocument: { uri } };
    },

    /** Opens every source file of the project, as an editor with all of them open would. */
    async openAll() {
      const sources = fixture.files().filter((file) => /^src\/.*\.(js|css)$/.test(file));
      return Promise.all(sources.map((file) => session.openFixture(file)));
    },

    /**
     * Sends a request.
     * @param {string | { method: string }} type
     * @param {object} params
     */
    request: (type, params) => client.sendRequest(type, params),

    /**
     * The diagnostics of an open document (`textDocument/diagnostic`).
     * @param {string} uri
     */
    async diagnostics(uri) {
      const report = await client.sendRequest(DocumentDiagnosticRequest.type, { textDocument: { uri } });
      return report.items;
    },

    /** Shuts the server down and deletes the project copy. */
    async close() {
      try {
        await connection.close();
      } finally {
        fixture.dispose();
      }
    },
  };

  try {
    session.initializeResult = await client.sendRequest(InitializeRequest.type, {
      processId: process.pid,
      rootUri: null,
      capabilities,
      initializationOptions,
      workspaceFolders: [{ uri: fixture.uri(''), name: project }],
    });
    await client.sendNotification(InitializedNotification.type, {});
    await waitFor(() => logs.some((log) => /Found \d+ Avenx project/.test(log.message)), 10000);
  } catch (error) {
    await session.close();
    throw error;
  }
  return session;
}

/**
 * @param {ReturnType<typeof copyFixtureProject>} fixture
 * @param {string} name
 */
function resolveFile(fixture, name) {
  const files = fixture.files();
  if (files.includes(name)) {
    return name;
  }
  const matches = files.filter((file) => file === name || file.endsWith(`/${name}`));
  if (matches.length !== 1) {
    throw new Error(
      matches.length ? `${name} is ambiguous: ${matches.join(', ')}` : `${name} is not in the fixture project`,
    );
  }
  return matches[0];
}

/** @param {ReadonlyArray<object>} [features] */
function inProcessServer(features) {
  const session = startInProcess({ features });
  return {
    client: session.client,
    logs: session.logs,
    async close() {
      await session.client.sendRequest(ShutdownRequest.type).catch(() => {});
      // No "exit" in-process: vscode-languageserver answers it with process.exit().
      session.dispose();
    },
  };
}

function spawnServer() {
  const child = spawn(process.execPath, [BIN, '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const client = createProtocolConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
  const logs = [];
  client.onNotification(LogMessageNotification.type, (params) => logs.push(params));
  client.listen();
  const exited = new Promise((resolve) => child.once('exit', resolve));
  return {
    client,
    logs,
    async close() {
      if (child.exitCode === null) {
        await client.sendRequest(ShutdownRequest.type).catch(() => {});
        await client.sendNotification(ExitNotification.type).catch(() => {});
        const timer = setTimeout(() => child.kill(), 2000);
        await exited;
        clearTimeout(timer);
      }
      client.dispose();
    },
  };
}
