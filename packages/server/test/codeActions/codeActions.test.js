import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { CodeActionKind } from 'vscode-languageserver/node';
import { AvenxCoreResolver, loadAvenxCore, loadLanguageMetadata } from '../../src/avenx/adapter.js';
import { quickFixes } from '../../src/codeActions/quickFixes.js';
import { refactorings } from '../../src/codeActions/refactors.js';
import { EditSupport } from '../../src/codeActions/workspaceEdit.js';
import { toDiagnostic } from '../../src/diagnostics/convert.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { wanted } from '../../src/features/codeActions.js';
import { getRegions } from '../../src/regions/model.js';
import { applyTextEdits } from '../helpers/workspaceEdit.js';

const ROOT = resolve('/p');
const uriOf = (relative) => pathToFileURL(resolve(ROOT, relative)).href;
const CARD_URI = uriOf('src/components/card/card.component.js');
const CSS_URI = uriOf('src/components/card/card.component.css');
const CONFIG_URI = uriOf('avenx.config.json');
const FULL = new EditSupport({
  workspace: { workspaceEdit: { documentChanges: true, resourceOperations: ['create'] } },
});

let parser;
let hooks;

beforeAll(async () => {
  parser = (await new AvenxCoreResolver({ preferWorkspace: false }).bundled()).markupParser;
  hooks = (await loadLanguageMetadata('/nowhere')).lifecycleHooks;
});

/** A component (and optionally its stylesheet) and what code actions need of the server. */
function setup(text, { css = null, registry = [] } = {}) {
  const document = new AvenxDocument({ uri: CARD_URI, text, version: 1 });
  const stylesheet = css === null ? null : new AvenxDocument({ uri: CSS_URI, text: css, version: 1 });
  const project = {
    root: ROOT,
    srcPath: resolve(ROOT, 'src'),
    configUri: CONFIG_URI,
    configPath: resolve(ROOT, 'avenx.config.json'),
    registry: { all: () => registry.map((name) => ({ name, kind: 'component' })) },
  };
  const config = new AvenxDocument({ uri: CONFIG_URI, text: '{}\n', version: null });
  const files = new Map([
    [CSS_URI, stylesheet],
    [CONFIG_URI, config],
  ]);
  const documents = { read: async (uri) => files.get(uri) ?? null };
  const context = { document, map: getRegions(document, parser), project, documents, support: FULL };
  return { document, context };
}

/** The new text of the component after an action's edits. */
function applied(document, action) {
  const change = action.edit.documentChanges.find((entry) => entry.textDocument?.uri === document.uri);
  return applyTextEdits(document.text, change.edits);
}

const diagnostic = (document, code, message, offset, length = 1) => ({
  code,
  message,
  source: 'avenx',
  range: document.rangeAt(offset, offset + length),
});

describe('accessibility remedies', () => {
  const cases = [
    {
      code: 'AVX_W65',
      before: '<div>\n  <img src="x.png">\n</div>\n',
      message: '<img> element is missing an alt attribute (in component <Card>).',
      at: '<img',
      title: 'Add alt="" (decorative image)',
      after: '<div>\n  <img src="x.png" alt="">\n</div>\n',
    },
    {
      code: 'AVX_W70',
      before: '<div tabindex="3">x</div>\n',
      message: 'Positive tabindex "3" disrupts document navigation order (in component <Card>).',
      at: '<div',
      title: 'Set tabindex="0"',
      after: '<div tabindex="0">x</div>\n',
    },
    {
      code: 'AVX_W72',
      before: '<div role="buton">x</div>\n',
      message:
        'Unknown ARIA role "buton" on element <div> (in component <Card>). Did you mean "button"? Specify a valid role.',
      at: '<div',
      title: 'Change role to "button"',
      after: '<div role="button">x</div>\n',
    },
    {
      code: 'AVX_W73',
      before: '<div aria-lable="Close">x</div>\n',
      message: 'Unknown ARIA attribute "aria-lable" on element <div> (in component <Card>). Did you mean "aria-label"?',
      at: '<div',
      title: 'Rename to aria-label',
      after: '<div aria-label="Close">x</div>\n',
    },
  ];

  for (const { code, before, message, at, title, after } of cases) {
    it(`${code}: ${title}`, async () => {
      const { document, context } = setup(before);
      const actions = await quickFixes(context, [diagnostic(document, code, message, before.indexOf(at), at.length)]);
      const action = actions.find((candidate) => candidate.title === title);
      expect(action.kind).toBe(CodeActionKind.QuickFix);
      expect(applied(document, action)).toBe(after);
    });
  }

  it('offers nothing where the remedy is not mechanical', async () => {
    const { document, context } = setup('<div role="zzz">x</div>\n');
    const message = 'Unknown ARIA role "zzz" on element <div> (in component <Card>). Specify a valid role.';
    const actions = await quickFixes(context, [diagnostic(document, 'AVX_W72', message, 0, 4)]);
    expect(actions.map((action) => action.title)).toEqual(['Disable AVX_W72 in avenx.config.json']);
  });

  // The real rules, from an avenx-js checkout (opt-in, like the parity test):
  // each fix is applied and the file checked again.
  const AVENX_JS_DIR = process.env.AVENX_JS_DIR && resolve(process.env.AVENX_JS_DIR);
  describe.skipIf(!AVENX_JS_DIR)('with avenx-js main', () => {
    const TEMPLATE = (element) => `<state a="1" />\n\n<div>\n  ${element}\n  <p>{{ a }}</p>\n</div>\n`;
    const FIXED = [
      ['AVX_W65', '<img src="x.png">'],
      ['AVX_W70', '<button tabindex="2">Go</button>'],
      ['AVX_W72', '<div role="buton">x</div>'],
      ['AVX_W73', '<button aria-lable="Close">x</button>'],
    ];
    let main;
    beforeAll(async () => {
      main = await loadAvenxCore({ dir: AVENX_JS_DIR, version: 'checkout', source: 'workspace' });
    }, 60000);

    const check = (document) =>
      (main.accessibilityIssues(document.text, { fileName: 'card.component.js' }) ?? []).map((issue) =>
        toDiagnostic({ ...issue, severity: 'warning', file: null }, document),
      );

    for (const [code, element] of FIXED) {
      it(`${code} is gone after the fix`, async () => {
        const { document, context } = setup(TEMPLATE(element));
        const found = check(document).filter((d) => d.code === code);
        expect(found).toHaveLength(1);
        const [fix] = (await quickFixes(context, found)).filter((action) => !action.title.startsWith('Disable'));
        const fixed = new AvenxDocument({ uri: CARD_URI, text: applied(document, fix), version: 2 });
        expect(check(fixed).filter((d) => d.code === code)).toEqual([]);
      });
    }
  });
});

describe('quick fixes on multi-line tags', () => {
  it('puts a new state key on its own line when the keys are', async () => {
    const text = '<state\n  count="0"\n  name="x"\n/>\n<p>{{ total }}</p>\n';
    const { document, context } = setup(text);
    const message = 'Undeclared variable or method "total" referenced in template of card.component.js.';
    const [add] = await quickFixes(context, [diagnostic(document, 'AVX_W03', message, 0)]);
    expect(applied(document, add)).toBe('<state\n  count="0"\n  name="x"\n  total=""\n/>\n<p>{{ total }}</p>\n');
  });

  it('merges every later <state> and removes their lines', async () => {
    const text = '<state a="1" />\n<p>x</p>\n<state b="2" />\n<state a="9" c="3"></state>\n';
    const { document, context } = setup(text);
    const [merge] = await quickFixes(context, [diagnostic(document, 'AVX_W28', 'Multiple <state> tags found', 16)]);
    expect(applied(document, merge)).toBe('<state a="1" b="2" c="3" />\n<p>x</p>\n');
  });
});

describe('refactorings', () => {
  const extract = async (text, selected, options) => {
    const { document, context } = setup(text, options);
    const start = text.indexOf(selected);
    const actions = await refactorings(
      { ...context, lifecycleHooks: hooks },
      document.rangeAt(start, start + selected.length),
    );
    return { document, actions };
  };

  it('extracts an expression into a <computed>', async () => {
    const text = '<state count="0" />\n\n<p>{{ count * 2 + 1 }}</p>\n';
    const { document, actions } = await extract(text, 'count * 2');
    const action = actions.find((candidate) => candidate.title === 'Extract into <computed>');
    expect(action.kind).toBe(CodeActionKind.RefactorExtract);
    expect(applied(document, action)).toBe(
      '<state count="0" />\n<computed name="extractedValue" value="count * 2" />\n\n<p>{{ extractedValue + 1 }}</p>\n',
    );
  });

  it('does not extract half a name, an unbalanced part, an event handler or a loop variable', async () => {
    const titles = async (text, selected) => (await extract(text, selected)).actions.map((action) => action.title);
    expect(await titles('<state count="0" />\n<p>{{ count * 2 }}</p>\n', 'ount * 2')).toEqual([]);
    expect(await titles('<state count="0" />\n<p>{{ (count + 1) * 2 }}</p>\n', '(count + 1')).toEqual([]);
    expect(await titles('<state count="0" />\n<button @click="count + 1">x</button>\n', 'count + 1')).toEqual([]);
    expect(await titles('<state items="[]" />\n<@for item in items>{{ item.a + 1 }}</@for>\n', 'item.a + 1')).toEqual(
      [],
    );
  });

  it('extracts template elements into a new component with props and its style blocks', async () => {
    const text = [
      '<state title="Hi" count="0" />',
      '',
      '<div>',
      '  <header @css head>',
      '    <h1>{{ title }}</h1>',
      '    <p>{{ state.count }}</p>',
      '  </header>',
      '  <p @css head>rest</p>',
      '</div>',
      '',
    ].join('\n');
    const css = '<@css>\n  head {\n    color: red;\n  }\n</@css>\n';
    const selected = text.slice(text.indexOf('<header'), text.indexOf('</header>') + '</header>'.length);
    const { document, actions } = await extract(text, selected, { css, registry: ['Card'] });
    const action = actions.find((candidate) => candidate.title === 'Extract into component <ExtractedPart>');
    expect(action.kind).toBe(CodeActionKind.RefactorExtract);
    expect(applied(document, action)).toBe(
      '<state title="Hi" count="0" />\n\n<div>\n  <ExtractedPart title="{{ title }}" count="{{ count }}" />\n  <p @css head>rest</p>\n</div>\n',
    );
    const created = Object.fromEntries(
      action.edit.documentChanges
        .filter((entry) => entry.textDocument?.version === null)
        .map((entry) => [entry.textDocument.uri.replace(/^.*\/src\//, 'src/'), entry.edits[0].newText]),
    );
    expect(created).toEqual({
      'src/components/extracted-part/extracted-part.component.js':
        '<header @css head>\n  <h1>{{ props.title }}</h1>\n  <p>{{ props.count }}</p>\n</header>\n',
      'src/components/extracted-part/extracted-part.component.css': '<@css>\n  head {\n    color: red;\n  }\n</@css>\n',
    });
    // `head` is still used by the rest, so it stays in the stylesheet.
    expect(action.edit.documentChanges.some((entry) => entry.textDocument?.uri === CSS_URI)).toBe(false);
  });

  it('moves a style block the rest no longer uses', async () => {
    const text = '<div>\n  <p @css note>x</p>\n</div>\n';
    const css = '<@css>\n  note {\n    color: red;\n  }\n</@css>\n';
    const { actions } = await extract(text, '<p @css note>x</p>', { css });
    const change = actions[0].edit.documentChanges.find((entry) => entry.textDocument?.uri === CSS_URI);
    expect(applyTextEdits(css, change.edits)).toBe('<@css>\n</@css>\n');
  });

  it('does not extract a part that calls actions, declares refs or is not whole elements', async () => {
    const titles = async (text, selected) => (await extract(text, selected)).actions.map((action) => action.title);
    const withAction = '<action name="go">x();</action>\n<div>\n  <button @click="go()">Go</button>\n</div>\n';
    expect(await titles(withAction, '<button @click="go()">Go</button>')).toEqual([]);
    expect(await titles('<div>\n  <input data-ax-ref="field">\n</div>\n', '<input data-ax-ref="field">')).toEqual([]);
    expect(await titles('<div>\n  <p>a</p>\n  <p>b</p>\n</div>\n', '<p>a</p>\n  <p>')).toEqual([]);
  });

  it('needs a client that can create files', async () => {
    const { document, context } = setup('<div>\n  <p>a</p>\n</div>\n');
    const start = document.text.indexOf('<p>');
    const actions = await refactorings(
      { ...context, support: new EditSupport({}), lifecycleHooks: hooks },
      document.rangeAt(start, start + '<p>a</p>'.length),
    );
    expect(actions).toEqual([]);
  });
});

describe('wanted', () => {
  it('matches a kind and its sub-kinds', () => {
    expect(wanted('quickfix', undefined)).toBe(true);
    expect(wanted('refactor.extract', ['refactor'])).toBe(true);
    expect(wanted('quickfix', ['refactor'])).toBe(false);
    expect(wanted('refactor', ['refactor.extract'])).toBe(false);
  });
});
