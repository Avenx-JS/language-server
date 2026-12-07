// Fuzz test (#24): random edits of real components never crash the server and
// never make a request fail with an internal error.
//
// Runs a few cases with the unit tests; the nightly workflow runs many more:
//
//   FUZZ_RUNS=500 npx vitest run fuzz
//
// A failure prints the fast-check seed and path; reproduce it with
// FUZZ_SEED=<seed> FUZZ_PATH=<path>.
import { readdirSync, readFileSync } from 'node:fs';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CodeActionRequest,
  CompletionRequest,
  ConfigurationRequest,
  DefinitionRequest,
  DidChangeTextDocumentNotification,
  DidOpenTextDocumentNotification,
  DocumentFormattingRequest,
  DocumentHighlightRequest,
  DocumentOnTypeFormattingRequest,
  DocumentSymbolRequest,
  ErrorCodes,
  FoldingRangeRequest,
  HoverRequest,
  ImplementationRequest,
  MessageType,
  PrepareRenameRequest,
  PublishDiagnosticsNotification,
  ReferencesRequest,
  RenameRequest,
  SelectionRangeRequest,
  SemanticTokensRangeRequest,
  SemanticTokensRequest,
} from 'vscode-languageserver/node';
import { largeComponent } from '../../../../benches/support/project.js';
import { bundledAvenxCore, loadMarkupParser } from '../../src/avenx/adapter.js';
import { detectFileKind } from '../../src/documents/fileKind.js';
import { generateVirtualFile } from '../../src/javascript/virtualFile.js';
import { computeRegions } from '../../src/regions/model.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';

const RUNS = Number(process.env.FUZZ_RUNS ?? 15);
const markupParser = await loadMarkupParser(bundledAvenxCore().dir);
const CORPUS = new URL('./corpus/', import.meta.url);

/** Where each corpus file goes in the project, as `avenx generate` lays it out. */
function placeOf(file) {
  if (file.endsWith('.bridge.js')) {
    return `src/bridges/${file}`;
  }
  const name = file.replace(/\.component\.(js|css)$/, '');
  return `src/components/${name}/${file}`;
}

/** Fragments an Avenx author types: half tags, blocks, expressions, comments. */
const FRAGMENTS = [
  '<',
  '>',
  '</',
  '/>',
  '{{',
  '}}',
  '{{ ',
  ' }}',
  '"',
  "'",
  '=',
  '@',
  '(',
  ')',
  '{',
  '}',
  ';',
  '\n',
  '  ',
  '\r\n',
  '<@if (a)>',
  '</@if>',
  '<@elseif (b)>',
  '<@else>',
  '<@for x in xs>',
  '</@for>',
  '<@empty>',
  '<@css />',
  '<@suspense>',
  '<@fallback>',
  '</@fallback>',
  '<@defer>',
  '<slot>',
  '<state ',
  '<state a="1" />',
  '<action name="go">',
  '</action>',
  '<computed name="c" value="a + 1" />',
  '<resource name="r">',
  '</resource>',
  '@css ',
  '@click="go()"',
  'data-ax-bind="a"',
  'data-ax-ref="el"',
  '$refs.',
  'this.state.',
  'props.',
  'state.',
  '<!--',
  '-->',
  '<@css>',
  '</@css>',
  '<@global>',
  'box { color: red; }',
  '<UserList />',
  '<Ticker>',
  '</Ticker>',
  "import x from './x.bridge.js';\n",
  'é',
  '😀',
  '\u0000',
  '\t',
];

const fragment = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...FRAGMENTS) },
  { weight: 1, arbitrary: fc.string({ maxLength: 12, unit: 'binary' }) },
);

/** An edit at a relative position, so it applies to any text. */
const edit = fc.record({
  at: fc.double({ min: 0, max: 1, noNaN: true }),
  remove: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 40 })),
  insert: fc.oneof(fc.constant(''), fragment),
});

const REQUESTS = [
  'completion',
  'hover',
  'definition',
  'implementation',
  'references',
  'highlight',
  'symbols',
  'folding',
  'selection',
  'tokens',
  'tokensRange',
  'codeAction',
  'prepareRename',
  'rename',
  'onType',
  'format',
];

const step = fc.record({ edit, request: fc.constantFrom(...REQUESTS), at: fc.double({ min: 0, max: 1, noNaN: true }) });

/** UTF-16 offset → LSP position. */
function positionAt(text, offset) {
  const before = text.slice(0, offset);
  const line = before.split('\n').length - 1;
  return { line, character: offset - (before.lastIndexOf('\n') + 1) };
}

let fixture;
let session;
let files;
const versions = new Map();
const diagnostics = new Map();

beforeAll(async () => {
  const corpus = Object.fromEntries(
    readdirSync(CORPUS).map((file) => [placeOf(file), readFileSync(new URL(file, CORPUS), 'utf8')]),
  );
  corpus['src/components/large/large.component.js'] = largeComponent(300);
  fixture = createFixture({
    'avenx.config.json': { srcDir: 'src', distDir: 'dist' },
    'src/pages/home/home.page.js': '<main>\n  <StatCard label="a" value="1" />\n  <Large />\n</main>\n',
    ...corpus,
  });
  files = Object.keys(corpus).filter((path) => !path.endsWith('.bridge.js'));

  session = startInProcess();
  session.client.onRequest(ConfigurationRequest.type, ({ items }) =>
    items.map(() => ({ diagnostics: { debounceMs: 0 } })),
  );
  session.client.onNotification(PublishDiagnosticsNotification.type, ({ uri, version }) =>
    diagnostics.set(uri, version),
  );
  await session.initialize({
    workspaceFolders: [{ uri: fixture.uri(''), name: 'fuzz' }],
    capabilities: {
      workspace: {
        configuration: true,
        workspaceEdit: { documentChanges: true, resourceOperations: ['create', 'rename', 'delete'] },
      },
      textDocument: {
        completion: { completionItem: { snippetSupport: true } },
        documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        publishDiagnostics: { relatedInformation: true },
      },
    },
  });
  await waitFor(() => session.logs.some((log) => /Found \d+ Avenx project/.test(log.message)), 10_000);

  for (const relative of files) {
    const uri = fixture.uri(relative);
    versions.set(uri, 1);
    await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
      textDocument: { uri, languageId: 'avenx', version: 1, text: readFileSync(fixture.path(relative), 'utf8') },
    });
  }
}, 30_000);

afterAll(() => {
  session?.dispose();
  fixture?.dispose();
});

/**
 * Sends one request; an LSP error other than an internal one (a refused
 * rename, a cancelled request) is an answer, not a failure.
 */
async function send(name, uri, position, range) {
  const textDocument = { uri };
  const requests = {
    completion: () => session.client.sendRequest(CompletionRequest.type, { textDocument, position }),
    hover: () => session.client.sendRequest(HoverRequest.type, { textDocument, position }),
    definition: () => session.client.sendRequest(DefinitionRequest.type, { textDocument, position }),
    implementation: () => session.client.sendRequest(ImplementationRequest.type, { textDocument, position }),
    references: () =>
      session.client.sendRequest(ReferencesRequest.type, {
        textDocument,
        position,
        context: { includeDeclaration: true },
      }),
    highlight: () => session.client.sendRequest(DocumentHighlightRequest.type, { textDocument, position }),
    symbols: () => session.client.sendRequest(DocumentSymbolRequest.type, { textDocument }),
    folding: () => session.client.sendRequest(FoldingRangeRequest.type, { textDocument }),
    selection: () => session.client.sendRequest(SelectionRangeRequest.type, { textDocument, positions: [position] }),
    tokens: () => session.client.sendRequest(SemanticTokensRequest.type, { textDocument }),
    tokensRange: () => session.client.sendRequest(SemanticTokensRangeRequest.type, { textDocument, range }),
    codeAction: () =>
      session.client.sendRequest(CodeActionRequest.type, { textDocument, range, context: { diagnostics: [] } }),
    prepareRename: () => session.client.sendRequest(PrepareRenameRequest.type, { textDocument, position }),
    rename: () => session.client.sendRequest(RenameRequest.type, { textDocument, position, newName: 'renamed' }),
    onType: () =>
      session.client.sendRequest(DocumentOnTypeFormattingRequest.type, {
        textDocument,
        position,
        ch: '>',
        options: { tabSize: 2, insertSpaces: true },
      }),
    format: () =>
      session.client.sendRequest(DocumentFormattingRequest.type, {
        textDocument,
        options: { tabSize: 2, insertSpaces: true },
      }),
  };
  try {
    await requests[name]();
  } catch (error) {
    if (error?.code === ErrorCodes.InternalError || !Number.isInteger(error?.code)) {
      throw new Error(`${name} at ${JSON.stringify(position)} failed: ${error?.message ?? error}`, { cause: error });
    }
  }
}

describe('fuzz: random edits of real components', () => {
  it(
    'never crash the server or fail a request',
    async () => {
      const errorsBefore = () => session.logs.filter((log) => log.type === MessageType.Error);
      const property = fc.asyncProperty(
        fc.constantFrom(...files),
        fc.array(step, { minLength: 1, maxLength: 12 }),
        async (relative, steps) => {
          const uri = fixture.uri(relative);
          let text = readFileSync(fixture.path(relative), 'utf8');
          // Start every case from the file as written.
          let version = versions.get(uri) + 1;
          await session.client.sendNotification(DidChangeTextDocumentNotification.type, {
            textDocument: { uri, version },
            contentChanges: [{ text }],
          });
          for (const { edit: change, request, at } of steps) {
            const start = Math.floor(change.at * text.length);
            const end = Math.min(text.length, start + change.remove);
            const range = { start: positionAt(text, start), end: positionAt(text, end) };
            text = text.slice(0, start) + change.insert + text.slice(end);
            version++;
            await session.client.sendNotification(DidChangeTextDocumentNotification.type, {
              textDocument: { uri, version },
              contentChanges: [{ range, text: change.insert }],
            });
            // The virtual JavaScript file (not wired into a request yet) is generated from every version.
            const kind = detectFileKind(uri);
            if (kind === 'component' || kind === 'page') {
              const regions = computeRegions(text, kind, markupParser);
              expect(() => generateVirtualFile(regions, { readStateValue: markupParser.readStateValue })).not.toThrow();
            }
            const offset = Math.floor(at * text.length);
            const position = positionAt(text, offset);
            await send(request, uri, position, { start: positionAt(text, Math.max(0, offset - 20)), end: position });
          }
          versions.set(uri, version);
          // The checks of the last version ran and were published.
          await waitFor(() => diagnostics.get(uri) === version, 10_000);
          expect(errorsBefore()).toEqual([]);
        },
      );
      await fc.assert(property, {
        numRuns: RUNS,
        ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED), path: process.env.FUZZ_PATH } : {}),
      });
    },
    Math.max(60_000, RUNS * 2_000),
  );
});
