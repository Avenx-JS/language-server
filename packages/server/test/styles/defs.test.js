import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CompletionItemKind } from 'vscode-languageserver/node';
import { AvenxDocument } from '../../src/documents/document.js';
import { computeTokens } from '../../src/highlighting/tokens.js';
import { computeRegions } from '../../src/regions/model.js';
import { toPlainText } from '../../src/hover/hover.js';
import { placeUnitRecords } from '../../src/diagnostics/place.js';
import {
  declaredDefs,
  defAt,
  defCompletionItems,
  defHover,
  defOccurrences,
  defUses,
  isColor,
  isStandardAtRule,
  styleBodies,
} from '../../src/styles/defs.js';

const CSS = [
  '<@global>',
  '  @def primary  #6366f1 ;',
  '  @def primary-hover #4f46e5;',
  '  @def gap 1rem;',
  '  @media (max-width: 600px) { body { margin: @gap; } }',
  '</ @global>',
  '<@css>',
  '  button {',
  '    background: @primary;',
  '    border-color: @primary-hover;',
  '    margin: @gap @gapp;',
  '  }',
  '  @keyframes spin { from { color: @primary; } }',
  '  @font-face { font-family: x; }',
  '</@css>',
  '',
].join('\n');

const map = (text) => computeRegions(text, 'componentCss', null);
const named = (text, list) => list.map(({ start, end }) => text.slice(start, end));

describe('@def declarations', () => {
  it('reads the declarations of the first <@global>, values trimmed, as avenx-core does', () => {
    const defs = declaredDefs(CSS);
    expect(defs.map((def) => [def.name, def.value])).toEqual([
      ['primary', '#6366f1'],
      ['primary-hover', '#4f46e5'],
      ['gap', '1rem'],
    ]);
    expect(named(CSS, defs)).toEqual(['primary', 'primary-hover', 'gap']);
    // The whole declaration and the value, for the virtual CSS and color swatches.
    expect(defs.map((def) => CSS.slice(def.at, def.stop))).toEqual([
      '@def primary  #6366f1 ;',
      '@def primary-hover #4f46e5;',
      '@def gap 1rem;',
    ]);
    expect(defs.map((def) => CSS.slice(def.valueStart, def.valueEnd))).toEqual(['#6366f1', '#4f46e5', '1rem']);
  });

  it('gives the value range without trailing blanks', () => {
    const text = '<@global>\n  @def gap   2rem  ;\n</@global>';
    const [def] = declaredDefs(text);
    expect(text.slice(def.valueStart, def.valueEnd)).toBe('2rem');
    expect(text.slice(def.at, def.stop)).toBe('@def gap   2rem  ;');
  });

  it('ignores @def outside the first <@global> and declarations without a value', () => {
    const text =
      '<@css>\n  @def nope red;\n</@css>\n<@GLOBAL>\n  @def a red;\n  @def b;\n</@global>\n<@global>\n  @def c blue;\n</@global>\n';
    expect(declaredDefs(text).map((def) => def.name)).toEqual(['a']);
    expect(declaredDefs('<@global>\n  @def a red;\n')).toEqual([]); // unterminated: avenx-core reads nothing
  });
});

describe('@def references', () => {
  it('finds every @name in the sections, never a standard at-rule or the @def keyword', () => {
    const uses = defUses(CSS, styleBodies(map(CSS)));
    expect(uses.map((use) => use.name)).toEqual(['gap', 'primary', 'primary-hover', 'gap', 'gapp', 'primary']);
    expect(named(CSS, uses)).toEqual(uses.map((use) => use.name));
    expect(CSS[uses[0].at]).toBe('@');
  });

  it('knows the standard at-rules of avenx-core', () => {
    for (const rule of [
      'media',
      'keyframes',
      '-webkit-keyframes',
      'font-face',
      'supports',
      'layer',
      'container',
      'MEDIA',
    ]) {
      expect(isStandardAtRule(rule)).toBe(true);
    }
    expect(isStandardAtRule('primary')).toBe(false);
  });

  it('finds the token at the cursor: on the @, the name, a declaration', () => {
    const m = map(CSS);
    const use = CSS.indexOf('@primary;');
    expect(defAt(m, use)).toMatchObject({ name: 'primary', start: use + 1, declaration: false });
    expect(defAt(m, use + 4)).toMatchObject({ name: 'primary' });
    expect(defAt(m, CSS.indexOf('primary-hover #'))).toMatchObject({ name: 'primary-hover', declaration: true });
    expect(defAt(m, CSS.indexOf('@media') + 2)).toBeNull();
    expect(defAt(m, CSS.indexOf('background'))).toBeNull();
  });

  it('lists a token’s declaration and uses, not those of a longer name', () => {
    expect(defOccurrences(map(CSS), 'primary').map((o) => o.declaration)).toEqual([true, false, false]);
    expect(defOccurrences(map(CSS), 'gap')).toHaveLength(3);
  });
});

describe('presentation', () => {
  const ROOT = resolve('/p');
  const doc = (name, text) =>
    new AvenxDocument({ uri: pathToFileURL(resolve(ROOT, 'src', name)).href, text, version: 1 });
  const located = (document) => declaredDefs(document.text).map((def) => ({ ...def, document }));

  it('recognizes color literals', () => {
    for (const value of ['#fff', '#6366f1', '#6366f1cc', 'rgb(0, 0, 0)', 'rgba(0 0 0 / 50%)', 'hsl(240 50% 50%)']) {
      expect(isColor(value)).toBe(true);
    }
    for (const value of ['1rem', 'red', '#ggg', 'rgb(var(--x))', 'url("x")']) {
      expect(isColor(value)).toBe(false);
    }
  });

  it('hovers the value that wins and every declaring stylesheet', () => {
    const a = doc('a.component.css', '<@global>\n  @def primary #111111;\n</@global>\n');
    const b = doc('b.component.css', '<@global>\n  @def primary #222222;\n</@global>\n');
    const markdown = defHover('primary', [...located(a), ...located(b)], ROOT);
    expect(markdown).toContain('`#222222`');
    expect(markdown).toContain('Declared in 2 stylesheets: `src/a.component.css`, `src/b.component.css`');
    expect(markdown).toContain('data:image/svg+xml;base64,');
    expect(toPlainText(markdown)).not.toContain('data:');
    expect(defHover('nope', undefined, ROOT)).toContain('Not declared');
    expect(defHover('gap', located(doc('c.component.css', '<@global>@def gap 1rem;</@global>')), ROOT)).not.toContain(
      'svg',
    );
  });

  it('completes tokens as colors or variables, with value and file', () => {
    const a = doc('a.component.css', '<@global>\n  @def primary #111111;\n  @def gap 1rem;\n</@global>\n');
    const defs = new Map(located(a).map((def) => [def.name, [def]]));
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
    const items = defCompletionItems(defs, range, '/p', CompletionItemKind);
    expect(items.map((item) => [item.label, item.kind, item.detail])).toEqual([
      ['@gap', CompletionItemKind.Variable, '1rem'],
      ['@primary', CompletionItemKind.Color, '#111111'],
    ]);
    expect(items[1]).toMatchObject({
      documentation: '#111111',
      labelDetails: { description: 'src/a.component.css' },
      textEdit: { range, newText: '@primary' },
    });
  });
});

describe('semantic tokens', () => {
  it('marks declarations and the uses of known tokens as readonly variables', () => {
    const tokens = computeTokens(map(CSS), 'componentCss', { lifecycleHooks: [], builtins: new Set() }).map(
      (token) => `${CSS.slice(token.start, token.end)}:${token.type}:${token.modifiers.join('.')}`,
    );
    expect(tokens).toContain('primary:variable:declaration.readonly');
    expect(tokens).toContain('@primary:variable:readonly');
    expect(tokens).toContain('@primary-hover:variable:readonly');
    expect(tokens).not.toContain('@gapp:variable:readonly');
    expect(tokens.some((token) => token.startsWith('@media') || token.startsWith('@keyframes'))).toBe(false);
  });

  it('uses the project’s tokens when given', () => {
    const text = '<@css>\n  a { color: @brand; }\n</@css>\n';
    const options = { lifecycleHooks: [], builtins: new Set() };
    const variables = (found) => found.filter((token) => token.type === 'variable');
    expect(variables(computeTokens(map(text), 'componentCss', options))).toEqual([]);
    expect(
      variables(computeTokens(map(text), 'componentCss', { ...options, defNames: new Set(['brand']) })),
    ).toHaveLength(1);
  });
});

describe('AVX_W58 placement', () => {
  it('puts each report on the n-th use of its token in the stylesheet', () => {
    const css = '<@css>\n  a { color: @brnad; }\n  b { color: @brnad; }\n</@css>\n';
    const record = {
      file: '/elsewhere/x.css',
      code: 'AVX_W58',
      severity: 'warning',
      message: 'Unresolved @def variable "@brnad" in stylesheet "src/x.component.css". Did you mean "@brand"?',
      line: 9,
      column: 9,
    };
    const placed = placeUnitRecords([record, record], {
      codes: { COMPILER_UNRESOLVED_DEF_REFERENCE: 'AVX_W58' },
      jsPath: '/p/x.component.js',
      cssPath: '/p/x.component.css',
      jsText: '',
      cssText: css,
    });
    expect(placed.map((r) => [r.file, r.line, r.column, r.length])).toEqual([
      ['/p/x.component.css', 2, 14, 6],
      ['/p/x.component.css', 3, 14, 6],
    ]);
  });
});
