// Code actions over a real LSP connection (in-process), with the bundled
// avenx-core: each quick fix is applied, then the file is checked again.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CodeActionKind,
  CodeActionRequest,
  ConfigurationRequest,
  DidOpenTextDocumentNotification,
  DocumentDiagnosticRequest,
} from 'vscode-languageserver/node';
import { codeActionsFeature } from '../../src/features/codeActions.js';
import { diagnosticsFeature } from '../../src/features/diagnostics.js';
import { documentsFeature } from '../../src/features/documents.js';
import { projectsFeature } from '../../src/features/projects.js';
import { settingsFeature } from '../../src/features/settings.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';
import { applyWorkspaceEdit } from '../helpers/workspaceEdit.js';

const CARD = 'src/components/card.component.js';
const CARD_CSS = 'src/components/card.component.css';
const TIMEOUT = 15000;

let fixture;
let session;
/** @type {Map<string, { text: string, version: number }>} */
let open;

beforeEach(() => {
  fixture = createFixture({
    'avenx.config.json': {},
    [CARD_CSS]: '<@css>\n  box {\n    color: red;\n  }\n</@css>\n',
    'src/components/user-card.component.js': '<p>card</p>\n',
    'src/pages/home.page.js': '<h1>Home</h1>\n',
  });
  open = new Map();
});
afterEach(() => {
  session?.dispose();
  fixture.dispose();
});

async function start(text, workspaceEdit = { documentChanges: true, resourceOperations: ['create', 'rename'] }) {
  fixture.write(CARD, text);
  session = startInProcess({
    features: [documentsFeature, projectsFeature, settingsFeature, diagnosticsFeature, codeActionsFeature],
  });
  session.client.onRequest(ConfigurationRequest.type, ({ items }) => items.map(() => ({})));
  await session.initialize({
    capabilities: { textDocument: { diagnostic: {} }, workspace: { configuration: true, workspaceEdit } },
    workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }],
  });
  await waitFor(() => session.logs.some((l) => /Found \d+ Avenx project/.test(l.message)), 4000);
  await openFile(CARD, text);
}

async function openFile(file, text) {
  open.set(fixture.uri(file), { text, version: 1 });
  await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
    textDocument: { uri: fixture.uri(file), languageId: 'avenx', version: 1, text },
  });
}

const diagnostics = async (file = CARD) =>
  (await session.client.sendRequest(DocumentDiagnosticRequest.type, { textDocument: { uri: fixture.uri(file) } }))
    .items;

const actionsFor = (diagnostic, file = CARD) =>
  session.client.sendRequest(CodeActionRequest.type, {
    textDocument: { uri: fixture.uri(file) },
    range: diagnostic.range,
    context: { diagnostics: [diagnostic] },
  });

/**
 * Finds the diagnostic, applies the fix titled `title`, and returns the
 * diagnostics after it.
 */
async function fix(match, title, file = CARD) {
  const before = await diagnostics(file);
  const diagnostic = before.find(match);
  expect(diagnostic, `diagnostic in ${JSON.stringify(before.map((d) => d.message))}`).toBeDefined();
  const actions = await actionsFor(diagnostic, file);
  const action = actions.find((candidate) => candidate.title === title);
  expect(action, `"${title}" in ${JSON.stringify(actions.map((a) => a.title))}`).toBeDefined();
  expect(action.kind).toBe(CodeActionKind.QuickFix);
  const touched = await applyWorkspaceEdit(session, open, action.edit);
  // Files that are not open reach the server as watched-file events, and it
  // re-checks after them (an editor pulls again on diagnostic/refresh): ask
  // until the answer changes.
  const onDisk = [...touched.keys()].some((uri) => !open.has(uri));
  let after = await diagnostics(file);
  const started = Date.now();
  while (onDisk && after.some(match) && Date.now() - started < 5000) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    after = await diagnostics(file);
  }
  return after;
}

const text = (file) => open.get(fixture.uri(file))?.text ?? readFileSync(fixture.path(file), 'utf8');
const byCode = (code, name) => (d) => d.code === code && (!name || d.message.includes(`"${name}"`));

describe(
  'quick fixes',
  () => {
    it('creates a missing style block in the stylesheet', async () => {
      await start('<div @css box>\n  <p @css title>Hi</p>\n</div>\n');
      const after = await fix(byCode('AVX_W49', 'title'), 'Create block title in card.component.css');
      expect(after.filter(byCode('AVX_W49'))).toEqual([]);
      expect(text(CARD_CSS)).toBe(
        '<@css>\n  box {\n    color: red;\n  }\n  title {\n    --title: initial;\n  }\n</@css>\n',
      );
    });

    it('creates the stylesheet when there is none', async () => {
      fixture.remove(CARD_CSS);
      await start('<div @css box></div>\n');
      const after = await fix(byCode('AVX_W49', 'box'), 'Create block box in card.component.css');
      expect(after.filter(byCode('AVX_W49'))).toEqual([]);
      expect(text(CARD_CSS)).toBe('<@css>\n  box {\n    --box: initial;\n  }\n</@css>\n');
    });

    it('renames a component tag to its expected casing', async () => {
      await start('<div @css box>\n  <userCard></userCard>\n</div>\n');
      const after = await fix(byCode('component-tag-naming'), 'Rename to <UserCard>');
      expect(after.filter(byCode('component-tag-naming'))).toEqual([]);
      expect(text(CARD)).toBe('<div @css box>\n  <UserCard></UserCard>\n</div>\n');
    });

    it('adds an unknown name to <state>', async () => {
      await start('<state count="0" />\n\n<div @css box>{{ count }} {{ total }}</div>\n');
      const after = await fix(byCode('AVX_W03', 'total'), 'Add total to <state>');
      expect(after.filter(byCode('AVX_W03'))).toEqual([]);
      expect(text(CARD)).toBe('<state count="0" total="" />\n\n<div @css box>{{ count }} {{ total }}</div>\n');
    });

    it('creates <state> for an unknown name when there is none', async () => {
      await start('<div @css box>{{ total }}</div>\n');
      const after = await fix(byCode('AVX_W03', 'total'), 'Add total to <state>');
      expect(after.filter(byCode('AVX_W03'))).toEqual([]);
      expect(text(CARD)).toBe('<state total="" />\n\n<div @css box>{{ total }}</div>\n');
    });

    it('creates an action for an unknown called name', async () => {
      await start('<state count="0" />\n\n<div @css box>\n  <button @click="save()">Save</button>\n</div>\n');
      const after = await fix(byCode('AVX_W03', 'save'), 'Create <action name="save">');
      expect(after.filter(byCode('AVX_W03'))).toEqual([]);
      expect(text(CARD)).toBe(
        '<state count="0" />\n\n<action name="save">\n</action>\n\n<div @css box>\n  <button @click="save()">Save</button>\n</div>\n',
      );
    });

    it('merges a second <state> into the first', async () => {
      await start(
        '<state count="0" />\n<state other="1" count="5" />\n\n<div @css box>{{ count }} {{ other }}</div>\n',
      );
      const after = await fix(byCode('AVX_W28'), 'Merge into first <state>');
      expect(after.filter((d) => d.code === 'AVX_W28' || d.code === 'AVX_W03')).toEqual([]);
      expect(text(CARD)).toBe('<state count="0" other="1" />\n\n<div @css box>{{ count }} {{ other }}</div>\n');
    });

    it('disables a warning in avenx.config.json', async () => {
      await start('<div @css box>{{ total }}</div>\n');
      const after = await fix(byCode('AVX_W03', 'total'), 'Disable AVX_W03 in avenx.config.json');
      expect(after.filter(byCode('AVX_W03'))).toEqual([]);
      expect(JSON.parse(text('avenx.config.json'))).toEqual({ warnings: { AVX_W03: 'off' } });
    });

    it('offers disabling only for warnings', async () => {
      await start('<div @css box>\n  <userCard></userCard>\n</div>\n');
      const diagnostic = (await diagnostics()).find(byCode('component-tag-naming'));
      const titles = (await actionsFor(diagnostic)).map((action) => action.title);
      expect(titles).toEqual(['Rename to <UserCard>']);
    });

    it('falls back to plain changes, and skips new files, for clients without documentChanges', async () => {
      fixture.remove(CARD_CSS);
      await start('<state count="0" />\n<div @css box>{{ total }}</div>\n', {});
      const all = await diagnostics();
      const total = await actionsFor(all.find(byCode('AVX_W03', 'total')));
      expect(total[0].edit.changes[fixture.uri(CARD)]).toHaveLength(1);
      expect(await actionsFor(all.find(byCode('AVX_W49', 'box')))).toEqual([
        expect.objectContaining({ title: 'Disable AVX_W49 in avenx.config.json' }),
      ]);
    });
  },
  TIMEOUT,
);

describe(
  'refactorings',
  () => {
    const refactor = async (selected, title) => {
      const source = open.get(fixture.uri(CARD)).text;
      const start = source.indexOf(selected);
      const lines = source.slice(0, start).split('\n');
      const end = source.slice(0, start + selected.length).split('\n');
      const actions = await session.client.sendRequest(CodeActionRequest.type, {
        textDocument: { uri: fixture.uri(CARD) },
        range: {
          start: { line: lines.length - 1, character: lines.at(-1).length },
          end: { line: end.length - 1, character: end.at(-1).length },
        },
        context: { diagnostics: [], only: [CodeActionKind.RefactorExtract] },
      });
      const action = actions.find((candidate) => candidate.title === title);
      expect(action, JSON.stringify(actions.map((a) => a.title))).toBeDefined();
      return applyWorkspaceEdit(session, open, action.edit);
    };

    it('extracts a component that checks clean, as does what is left', async () => {
      fixture.write(CARD_CSS, '<@css>\n  box {\n    color: red;\n  }\n  head {\n    color: blue;\n  }\n</@css>\n');
      await start('<state title="Hi" />\n\n<div @css box>\n  <h1 @css head>{{ title }}</h1>\n</div>\n');
      expect(await diagnostics()).toEqual([]);
      const touched = await refactor('<h1 @css head>{{ title }}</h1>', 'Extract into component <ExtractedPart>');

      // Next to the card, which is not in a folder of its own.
      const child = 'src/components/extracted-part.component.js';
      expect(touched.get(fixture.uri(child))).toBe('<h1 @css head>{{ props.title }}</h1>\n');
      await openFile(child, touched.get(fixture.uri(child)));
      expect(await diagnostics(child)).toEqual([]);
      expect(text(CARD)).toBe(
        '<state title="Hi" />\n\n<div @css box>\n  <ExtractedPart title="{{ title }}" />\n</div>\n',
      );
      expect(text(CARD_CSS)).toBe('<@css>\n  box {\n    color: red;\n  }\n</@css>\n');
      expect((await diagnostics()).map((d) => d.code)).toEqual([]);
    });

    it('extracts an expression into a <computed> that checks clean', async () => {
      await start('<state count="2" />\n\n<p @css box>{{ count * 2 }}</p>\n');
      await refactor('count * 2', 'Extract into <computed>');
      expect(text(CARD)).toBe(
        '<state count="2" />\n<computed name="extractedValue" value="count * 2" />\n\n<p @css box>{{ extractedValue }}</p>\n',
      );
      expect(await diagnostics()).toEqual([]);
    });
  },
  TIMEOUT,
);
