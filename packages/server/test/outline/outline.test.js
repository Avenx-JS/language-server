import { beforeAll, describe, expect, it } from 'vitest';
import { SymbolKind } from 'vscode-languageserver/node';
import { AvenxCoreResolver, loadLanguageMetadata } from '../../src/avenx/adapter.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { matchesQuery } from '../../src/features/outline.js';
import { documentSymbols, flattenSymbols, foldingRanges, selectionRange } from '../../src/outline/outline.js';
import { getRegions } from '../../src/regions/model.js';

/** avenx-js templates/component/component.js.template, `{{name}}` filled in. */
const DEFAULT_COMPONENT = `<state count="0" />

<action name="reset">
    count = 0;
</action>

<action name="notify">
    $emit('notify', { count });
</action>

<div>
  <@css container />
  <h1 @css title>{{ name }} Component</h1>
  <p @css text>Current count: {{ count }}</p>
  <button @css button @click="count++">Increment</button>
  <button @css button @click="reset()">Reset</button>
  <button @css button @click="notify()">Notify Parent</button>
</div>
`;

const STYLESHEET = `<@global>
  @def primary #6366f1;
</@global>

<@css>
  container {
    padding: 2rem;
  }

  title {
    color: @dark;
  }
</@css>
`;

let parser;
let hooks;

beforeAll(async () => {
  parser = (await new AvenxCoreResolver({ preferWorkspace: false }).bundled()).markupParser;
  hooks = (await loadLanguageMetadata('/nowhere')).lifecycleHooks;
});

const open = (text, name = 'card.component.js') =>
  new AvenxDocument({ uri: `file:///p/src/components/${name}`, text, version: 1 });

/** Name and kind of each symbol, children nested. */
const tree = (symbols) =>
  symbols.map((symbol) =>
    symbol.children ? [symbol.name, symbol.kind, tree(symbol.children)] : [symbol.name, symbol.kind],
  );

const outline = (text, name) => {
  const document = open(text, name);
  return documentSymbols(document, getRegions(document, parser), hooks);
};

/** `startLine-endLine` of each folding range. */
const folds = (text, name) => {
  const document = open(text, name);
  return foldingRanges(document, getRegions(document, parser)).map((range) => `${range.startLine}-${range.endLine}`);
};

describe('document symbols', () => {
  it('outlines the default component template', () => {
    expect(tree(outline(DEFAULT_COMPONENT))).toEqual([
      ['State', SymbolKind.Struct, [['count', SymbolKind.Field]]],
      ['reset', SymbolKind.Method],
      ['notify', SymbolKind.Method],
      ['Template', SymbolKind.Module, []],
    ]);
    const [state, reset, , template] = outline(DEFAULT_COMPONENT);
    expect(state.children[0].detail).toBe('0');
    expect(reset.range).toEqual({ start: { line: 2, character: 0 }, end: { line: 4, character: 9 } });
    expect(reset.selectionRange).toEqual({ start: { line: 2, character: 1 }, end: { line: 2, character: 7 } });
    expect(template.range).toEqual({ start: { line: 10, character: 0 }, end: { line: 17, character: 6 } });
  });

  it('shows computed values, resources, the contract, lifecycle actions and nested blocks and components', () => {
    const source = [
      '<state a="1" b="2" />',
      '<computed name="double" value="a * 2" />',
      '<resource name="posts" pollInterval="5000">return load();</resource>',
      '<action name="onMount">init();</action>',
      '<contract pure />',
      '<@if user.loggedIn && user.roles.includes("administrator")>',
      '  <@for item in items>',
      '    <UserCard />',
      '  </@for>',
      '<@else>',
      '  <slot />',
      '</@if>',
    ].join('\n');
    const symbols = outline(source);
    expect(tree(symbols)).toEqual([
      [
        'State',
        SymbolKind.Struct,
        [
          ['a', SymbolKind.Field],
          ['b', SymbolKind.Field],
        ],
      ],
      ['double', SymbolKind.Property],
      ['posts', SymbolKind.Variable],
      ['onMount', SymbolKind.Event],
      ['Contract', SymbolKind.Interface],
      [
        'Template',
        SymbolKind.Module,
        [
          [
            '@if user.loggedIn && user.roles.includes("a…',
            SymbolKind.Namespace,
            [['@for item in items', SymbolKind.Array, [['<UserCard>', SymbolKind.Class]]]],
          ],
          ['@else', SymbolKind.Namespace, [['<slot>', SymbolKind.Namespace]]],
        ],
      ],
    ]);
    expect(symbols[1].detail).toBe('computed: a * 2');
    expect(symbols[2].detail).toBe('resource, every 5000 ms');
    expect(symbols[4].detail).toBe('pure');
  });

  it('outlines a stylesheet: one symbol per section, blocks inside <@css>', () => {
    expect(tree(outline(STYLESHEET, 'card.component.css'))).toEqual([
      ['<@global>', SymbolKind.Namespace],
      [
        '<@css>',
        SymbolKind.Namespace,
        [
          ['container', SymbolKind.Class],
          ['title', SymbolKind.Class],
        ],
      ],
    ]);
  });

  it('flattens for clients without hierarchy', () => {
    const flat = flattenSymbols('file:///x', outline(DEFAULT_COMPONENT));
    expect(flat.map((s) => `${s.containerName ?? ''}/${s.name}`)).toEqual([
      '/State',
      'State/count',
      '/reset',
      '/notify',
      '/Template',
    ]);
  });
});

describe('folding ranges', () => {
  it('folds every action body and the template, keeping closing tags visible', () => {
    expect(folds(DEFAULT_COMPONENT)).toEqual(['2-3', '6-7', '10-16']);
  });

  it('folds a multi-line <state>, blocks and their arms, comments and long tags', () => {
    const source = [
      '<state', // 0
      '  a="1"',
      '  b="2"',
      '/>',
      '<!--', // 4
      '  notes',
      '-->',
      '<@if ok>', // 7
      '  x',
      '<@else>', // 9
      '  y',
      '</@if>',
      '<UserCard', // 12
      '  name="a"',
      '/>',
      '<action name="a">one(); </action>',
    ].join('\n');
    expect(folds(source)).toEqual(['0-2', '4-5', '7-8', '9-10', '12-13']);
  });

  it('folds the sections and blocks of a stylesheet', () => {
    expect(folds(STYLESHEET, 'card.component.css')).toEqual(['0-1', '4-11', '5-6', '9-10']);
  });
});

describe('selection ranges', () => {
  it('expands from the word to the expression, tag, elements and document', () => {
    const text = '<div>\n  <p @click="reset()">x</p>\n</div>';
    const document = open(text);
    const map = getRegions(document, parser);
    const ranges = [];
    for (let node = selectionRange(document, map, text.indexOf('reset') + 2); node; node = node.parent) {
      const start = document.offsetAt(node.range.start);
      ranges.push(text.slice(start, document.offsetAt(node.range.end)));
    }
    expect(ranges).toEqual([
      'reset',
      'reset()',
      '@click="reset()"',
      '<p @click="reset()">',
      '<p @click="reset()">x</p>',
      '<div>\n  <p @click="reset()">x</p>\n</div>',
    ]);
  });
});

describe('matchesQuery', () => {
  it('matches a case-insensitive subsequence', () => {
    expect(matchesQuery('UserCard', 'uc')).toBe(true);
    expect(matchesQuery('UserCard', '')).toBe(true);
    expect(matchesQuery('UserCard', 'cu')).toBe(false);
  });
});
