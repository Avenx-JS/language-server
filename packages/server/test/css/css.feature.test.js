// CSS language features in stylesheets and `style` attributes, on a copy of
// the basic fixture project.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ColorPresentationRequest,
  CompletionRequest,
  DocumentColorRequest,
  HoverRequest,
} from 'vscode-languageserver/node';
import { CSS_SOURCE } from '../../src/css/features.js';
import { startProject } from '../helpers/project.js';

const COUNTER_CSS = 'src/components/counter/counter.component.css';
// Declares the same tokens as counter and crlf-counter and comes last in build order: its declarations win.
const USER_CARD_CSS = 'src/components/user-card/user-card.component.css';
const COUNTER = 'src/components/counter/counter.component.js';
const HOME_CSS = 'src/pages/home.page.css';

let project;
afterEach(async () => {
  await project?.close();
  project = undefined;
});

/** The file of the project copy, with `from` replaced by `to` (which may hold the cursor `|`). */
const edited = (file, from, to) => {
  const text = readFileSync(project.fixture.path(file), 'utf8');
  expect(text).toContain(from);
  return text.replace(from, to);
};

const labels = (list) => list.items.map((item) => item.label);

/** Offsets in `text` of a range. */
function slice(text, range) {
  const lines = text.split('\n');
  const offset = ({ line, character }) => lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0) + character;
  return text.slice(offset(range.start), offset(range.end));
}

const cssDiagnostics = async (uri) =>
  (await project.diagnostics(uri)).filter((diagnostic) => diagnostic.source === CSS_SOURCE);

describe('in a stylesheet', () => {
  it('completes properties in a rule, with ranges in the file', async () => {
    project = await startProject();
    const { textDocument, position, text } = await project.openFixture(COUNTER_CSS, {
      text: edited(COUNTER_CSS, 'padding: 2rem;', 'disp|'),
    });
    const list = await project.request(CompletionRequest.type, { textDocument, position });
    const display = list.items.find((item) => item.label === 'display');
    expect(display).toBeDefined();
    expect(slice(text, display.textEdit.range ?? display.textEdit.replace)).toBe('disp');
  });

  it('completes the values of a property', async () => {
    project = await startProject();
    const { textDocument, position } = await project.openFixture(COUNTER_CSS, {
      text: edited(COUNTER_CSS, 'padding: 2rem;', 'display: |'),
    });
    const list = await project.request(CompletionRequest.type, { textDocument, position });
    expect(labels(list)).toEqual(expect.arrayContaining(['flex', 'grid', 'block']));
  });

  it('offers only tokens and at-rules after @', async () => {
    project = await startProject();
    const value = await project.openFixture(COUNTER_CSS, { text: edited(COUNTER_CSS, 'padding: 2rem;', 'color: @|') });
    const inValue = await project.request(CompletionRequest.type, value);
    expect(labels(inValue)).toEqual(['@dark', '@primary', '@white']);

    const rule = await project.openFixture(COUNTER_CSS, {
      text: edited(COUNTER_CSS, '    title {', '    @me|\n    title {'),
    });
    const atRule = await project.request(CompletionRequest.type, rule);
    expect(labels(atRule)).toEqual(expect.arrayContaining(['@dark', '@media']));
    expect(labels(atRule).every((label) => label.startsWith('@'))).toBe(true);
  });

  it('gives plain text items without snippet support', async () => {
    project = await startProject({ settings: { completion: { snippets: false } } });
    const { textDocument, position } = await project.openFixture(COUNTER_CSS, {
      text: edited(COUNTER_CSS, 'padding: 2rem;', 'disp|'),
    });
    const list = await project.request(CompletionRequest.type, { textDocument, position });
    const display = list.items.find((item) => item.label === 'display');
    expect(display.insertTextFormat).toBe(1); // PlainText
    expect(display.textEdit.newText).not.toMatch(/\$\d|\$\{/);
  });

  it('shows the documentation of a property on hover', async () => {
    project = await startProject();
    const { textDocument, position } = await project.openFixture(COUNTER_CSS, { at: 'border-ra|dius: 1rem' });
    const hover = await project.request(HoverRequest.type, { textDocument, position });
    expect(hover.contents.value).toMatch(/radii of the outer border edge/);
  });

  it('keeps the Avenx hover of a token', async () => {
    project = await startProject();
    const { textDocument, position } = await project.openFixture(COUNTER_CSS, { at: 'background: @prim|ary' });
    const hover = await project.request(HoverRequest.type, { textDocument, position });
    expect(hover.contents.value).toMatch(/@def primary/);
  });

  it('shows swatches for literals, @def values and token references', async () => {
    project = await startProject();
    const { textDocument, text } = await project.openFixture(COUNTER_CSS);
    const colors = await project.request(DocumentColorRequest.type, { textDocument });
    // Not Object.groupBy: CI runs on Node 20, which does not have it.
    const byText = {};
    for (const info of colors) {
      (byText[slice(text, info.range)] ??= []).push(info);
    }
    expect(Object.keys(byText).sort()).toEqual([
      '#1e1b4b',
      '#6366f1',
      '#ffffff',
      '@dark',
      '@primary',
      '@white',
      'white',
    ]);
    // A reference shows the color of the value that wins.
    expect(byText['@primary'][0].color).toEqual(byText['#6366f1'][0].color);
    expect(byText['@primary'][0].color.blue).toBeCloseTo(0xf1 / 255);
  });

  it('changes the declaration that wins, never the reference, when a color is picked on a token', async () => {
    project = await startProject();
    const { textDocument, text } = await project.openFixture(USER_CARD_CSS);
    const colors = await project.request(DocumentColorRequest.type, { textDocument });
    const reference = colors.find((info) => slice(text, info.range) === '@primary');
    const red = { red: 1, green: 0, blue: 0, alpha: 1 };

    const [presentation, ...more] = await project.request(ColorPresentationRequest.type, {
      textDocument,
      color: red,
      range: reference.range,
    });
    expect(more).toEqual([]);
    expect(presentation.label).toBe('@primary');
    expect(presentation.textEdit).toEqual({ range: reference.range, newText: '@primary' });
    expect(presentation.additionalTextEdits).toHaveLength(1);
    expect(slice(text, presentation.additionalTextEdits[0].range)).toBe('#6366f1');
    expect(presentation.additionalTextEdits[0].newText).toBe('#ff0000'); // the notation it is written in

    const declaration = colors.find((info) => slice(text, info.range) === '#6366f1');
    const literal = await project.request(ColorPresentationRequest.type, {
      textDocument,
      color: red,
      range: declaration.range,
    });
    expect(literal.map((p) => p.label)).toContain('#ff0000');
    expect(literal.every((p) => slice(text, p.textEdit.range) === '#6366f1')).toBe(true);
  });

  it('changes nothing when a color is picked on a token whose winning declaration is in another stylesheet', async () => {
    project = await startProject();
    // counter.component.css declares @primary too, but user-card.component.css wins.
    for (const [file, from] of [
      [HOME_CSS, 'padding: 20px;'],
      [COUNTER_CSS, 'padding: 2rem;'],
    ]) {
      const { textDocument, text } = await project.openFixture(file, { text: edited(file, from, 'color: @primary;') });
      const colors = await project.request(DocumentColorRequest.type, { textDocument });
      const reference = colors.find((info) => slice(text, info.range) === '@primary');
      expect(reference).toBeDefined();
      const presentations = await project.request(ColorPresentationRequest.type, {
        textDocument,
        color: { red: 1, green: 0, blue: 0, alpha: 1 },
        range: reference.range,
      });
      expect(presentations).toEqual([{ label: '@primary', textEdit: { range: reference.range, newText: '@primary' } }]);
    }
  });

  it('offers the notations of a picked color on a CSS literal', async () => {
    project = await startProject();
    const { textDocument, text } = await project.openFixture(COUNTER_CSS);
    const colors = await project.request(DocumentColorRequest.type, { textDocument });
    const literal = colors.find((info) => slice(text, info.range) === 'white');
    const presentations = await project.request(ColorPresentationRequest.type, {
      textDocument,
      color: { red: 0, green: 0, blue: 1, alpha: 1 },
      range: literal.range,
    });
    expect(presentations.map((p) => p.label)).toEqual(expect.arrayContaining(['#0000ff', 'rgb(0, 0, 255)']));
    expect(presentations.every((p) => slice(text, p.textEdit.range) === 'white')).toBe(true);
  });

  it('reports CSS problems with source avenx(css)', async () => {
    project = await startProject();
    const { uri, text } = await project.openFixture(COUNTER_CSS, {
      text: edited(COUNTER_CSS, 'padding: 2rem;', 'paddin: 2rem;'),
    });
    const diagnostics = await cssDiagnostics(uri);
    expect(diagnostics.map((d) => [slice(text, d.range), d.message])).toEqual([
      ['paddin', expect.stringMatching(/Unknown property/)],
    ]);
  });

  it('reports none with avenx.diagnostics.css off', async () => {
    project = await startProject({ settings: { diagnostics: { css: false } } });
    const { uri } = await project.openFixture(COUNTER_CSS, {
      text: edited(COUNTER_CSS, 'padding: 2rem;', 'paddin: 2rem;'),
    });
    expect(await cssDiagnostics(uri)).toEqual([]);
  });

  it('reports nothing on @def lines, token references or block selectors of the fixture stylesheets', async () => {
    project = await startProject();
    const stylesheets = project.fixture.files().filter((file) => /\.(component|page)\.css$/.test(file));
    expect(stylesheets.length).toBeGreaterThanOrEqual(5);
    const found = {};
    for (const file of stylesheets) {
      const { uri, text } = await project.openFixture(file);
      found[file] = (await cssDiagnostics(uri)).map(
        (d) => `${d.range.start.line}: ${d.message} (${slice(text, d.range)})`,
      );
    }
    expect(found).toEqual({
      ...Object.fromEntries(stylesheets.map((file) => [file, []])),
      // An unclosed rule, which no other check reports: at the section's close tag.
      'src/components/broken/unknown-block.component.css': ['4: } expected ()'],
    });
  });
});

describe('in a style attribute', () => {
  const STYLED = '<h1 @css title style="color: red">Counter Component</h1>';

  it('completes properties and shows swatches', async () => {
    project = await startProject();
    const text = edited(COUNTER, '<h1 @css title>Counter Component</h1>', STYLED.replace('color: red', 'col|or: red'));
    const { textDocument, position } = await project.openFixture(COUNTER, { text });
    const list = await project.request(CompletionRequest.type, { textDocument, position });
    expect(labels(list)).toEqual(expect.arrayContaining(['color', 'background-color']));

    const opened = await project.openFixture(COUNTER, {
      text: edited(COUNTER, '<h1 @css title>Counter Component</h1>', STYLED),
    });
    const colors = await project.request(DocumentColorRequest.type, { textDocument: opened.textDocument });
    expect(colors.map((info) => slice(opened.text, info.range))).toEqual(['red']);
  });

  it('shows the documentation of a property on hover', async () => {
    project = await startProject();
    const text = edited(COUNTER, '<h1 @css title>Counter Component</h1>', STYLED);
    const { textDocument } = await project.openFixture(COUNTER, { text });
    const offset = text.indexOf('color: red') + 2;
    const line = text.slice(0, offset).split('\n').length - 1;
    const character = offset - (text.lastIndexOf('\n', offset - 1) + 1);
    const hover = await project.request(HoverRequest.type, { textDocument, position: { line, character } });
    expect(hover.contents.value).toMatch(/color of an element's text/i);
  });

  it('reports CSS problems, but not an empty style', async () => {
    project = await startProject();
    const text = edited(
      COUNTER,
      '<h1 @css title>Counter Component</h1>',
      '<h1 @css title style="colr: red">Counter Component</h1>\n    <p style="">x</p>',
    );
    const { uri } = await project.openFixture(COUNTER, { text });
    const diagnostics = await cssDiagnostics(uri);
    expect(diagnostics.map((d) => [slice(text, d.range), d.message])).toEqual([
      ['colr', expect.stringMatching(/Unknown property/)],
    ]);
  });

  it('gives nothing for a dynamic value', async () => {
    project = await startProject();
    const text = edited(COUNTER, '<h1 @css title>Counter Component</h1>', '<h1 @css title style="{{ cou|nt }}">x</h1>');
    const { textDocument, position } = await project.openFixture(COUNTER, { text });
    const list = await project.request(CompletionRequest.type, { textDocument, position });
    expect(labels(list)).not.toContain('background-color');
    expect(await project.request(DocumentColorRequest.type, { textDocument })).toEqual([]);
  });
});
