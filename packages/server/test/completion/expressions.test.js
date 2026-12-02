import { beforeAll, describe, expect, it } from 'vitest';
import { CompletionItemKind } from 'vscode-languageserver/node';
import { AvenxCoreResolver, loadLanguageMetadata } from '../../src/avenx/adapter.js';
import { forVariables } from '../../src/completion/symbols.js';
import { complete } from '../../src/completion/tags.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { getRegions } from '../../src/regions/model.js';

// templates/component/component.js.template of avenx-core.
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

const RICH = `<state count="0" label="'Hi'" items="[]" />
<state ignored="1" />
<computed name="double" value="count * 2" />
<resource name="users" handler="fetchUsers()" />
<action name="onMount">
  load();
</action>
<action name="add">
  ^ACTION
</action>
<div data-ax-ref="panel">
  <input data-ax-ref="field" data-ax-bind="^BIND" />
  <ul>
    <@for (item of items)>
      <li @click="^LOOP">{{ item }}</li>
    </@for>
  </ul>
  <p>{{ ^OUTSIDE }}</p>
</div>
`;

let parser;
let metadata;

beforeAll(async () => {
  parser = (await new AvenxCoreResolver({ preferWorkspace: false }).bundled()).markupParser;
  metadata = await loadLanguageMetadata('/nowhere');
});

/**
 * Completions with the cursor at `marker` (removed), the other markers removed too.
 * @param {string} source
 * @param {string} marker
 * @param {string} [insert] Text typed at the marker before completing.
 */
function completeAt(source, marker, insert = '') {
  const cleaned = source.replace(/\^[A-Z]+/g, (found) => (found === marker ? found : ''));
  const offset = cleaned.indexOf(marker) + insert.length;
  const text = cleaned.replace(marker, insert);
  const document = new AvenxDocument({ uri: 'file:///p/src/components/card.component.js', text, version: 1 });
  const map = getRegions(document, parser);
  return complete({
    document,
    offset,
    regionAt: (o) => map.at(o),
    regions: map.regions,
    map,
    metadata,
    snippets: true,
  });
}

/** Completions at the `|` in `source`. */
const at = (source) => completeAt(source.replace('|', '^HERE'), '^HERE');
const labels = (items) => items.map((item) => item.label);

describe('symbols in expressions', () => {
  it('suggests count in {{ c| }} of the default component', () => {
    const source = DEFAULT_COMPONENT.replace('Current count: {{ count }}', 'Current count: {{ c| }}');
    const count = at(source).find((item) => item.label === 'count');
    expect(count).toMatchObject({
      kind: CompletionItemKind.Variable,
      detail: 'state = 0',
      documentation: { kind: 'markdown', value: 'State key, initially `0`.' },
      textEdit: { newText: 'count' },
    });
    expect(count.textEdit.range.end.character - count.textEdit.range.start.character).toBe(1);
  });

  it('suggests reset() in @click="r|"', () => {
    const source = DEFAULT_COMPONENT.replace('@click="reset()"', '@click="r|"');
    const reset = at(source).find((item) => item.label === 'reset()');
    expect(reset).toMatchObject({ kind: CompletionItemKind.Function, filterText: 'reset', detail: 'action' });
    expect(reset.textEdit.newText).toBe('reset($1)');
  });

  it('offers state, computed, actions, resources and helpers, without lifecycle actions or later <state>s', () => {
    const items = completeAt(RICH, '^OUTSIDE');
    expect(labels(items)).toEqual(
      expect.arrayContaining(['count', 'label', 'items', 'double', 'add()', 'users', '$emit', '$refs', '$element']),
    );
    expect(labels(items)).not.toEqual(expect.arrayContaining(['onMount()']));
    expect(labels(items)).not.toContain('ignored');
    expect(items.find((item) => item.label === 'double')).toMatchObject({
      kind: CompletionItemKind.Property,
      detail: 'computed: count * 2',
    });
    expect(items.find((item) => item.label === 'label').detail).toBe("state = 'Hi'");
  });

  it('suggests the loop variable only inside its <@for>', () => {
    expect(labels(completeAt(RICH, '^LOOP'))).toEqual(expect.arrayContaining(['item', 'index', 'event']));
    expect(labels(completeAt(RICH, '^OUTSIDE'))).not.toContain('item');
    expect(labels(completeAt(RICH, '^OUTSIDE'))).not.toContain('event');
  });

  it('suggests only state keys in data-ax-bind', () => {
    expect(labels(completeAt(RICH, '^BIND'))).toEqual(['count', 'label', 'items']);
  });

  it('suggests data-ax-ref names after $refs. and this.$refs.', () => {
    expect(labels(completeAt(RICH, '^OUTSIDE', '$refs.'))).toEqual(['panel', 'field']);
    expect(labels(completeAt(RICH, '^OUTSIDE', 'this.$refs.f'))).toEqual(['panel', 'field']);
  });

  it('suggests members after state. and this.', () => {
    expect(labels(completeAt(RICH, '^OUTSIDE', 'state.'))).toEqual(['count', 'label', 'items', 'double']);
    const members = labels(completeAt(RICH, '^OUTSIDE', 'this.'));
    expect(members).toEqual(expect.arrayContaining(['state', 'el', 'add()', '$element', '$destroy']));
  });

  it('suggests nothing after other members or inside strings', () => {
    expect(completeAt(RICH, '^OUTSIDE', 'user.')).toEqual([]);
    expect(completeAt(RICH, '^OUTSIDE', "'co")).toEqual([]);
  });

  it('works in computed values and block headers', () => {
    expect(labels(at('<state count="0" />\n<computed name="d" value="c|" />'))).toContain('count');
    expect(labels(at('<state ok="1" />\n<@if (o|)>\n</@if>'))).toContain('ok');
  });
});

describe('members in action bodies', () => {
  it('completes state., this.state. and this.$refs.', () => {
    expect(labels(completeAt(RICH, '^ACTION', 'state.'))).toEqual(['count', 'label', 'items', 'double']);
    expect(labels(completeAt(RICH, '^ACTION', 'this.state.c'))).toEqual(['count', 'label', 'items', 'double']);
    expect(labels(completeAt(RICH, '^ACTION', 'this.$refs.'))).toEqual(['panel', 'field']);
  });

  it('leaves bare names to JavaScript completion', () => {
    expect(completeAt(RICH, '^ACTION', 'co')).toEqual([]);
  });
});

describe('attribute names on template elements', () => {
  it('offers events and directives, data-ax-ref included', () => {
    const items = at('<div>\n  <button |>x</button>\n</div>');
    expect(labels(items)).toEqual(
      expect.arrayContaining(['@click', '@input', '@keydown', 'data-ax-show', 'data-ax-class', 'data-ax-ref']),
    );
    expect(items.find((item) => item.label === '@click')).toMatchObject({
      kind: CompletionItemKind.Event,
      textEdit: { newText: '@click="$1"' },
    });
  });

  it('leaves out attributes already written', () => {
    expect(labels(at('<button @click="go()" |>x</button>'))).not.toContain('@click');
  });

  it('offers nothing in values or on blocks', () => {
    expect(at('<div title="|"></div>')).toEqual([]);
    expect(at('<@defer |>\n</@defer>')).toEqual([]);
  });
});

describe('forVariables', () => {
  const variables = (header) => {
    const document = new AvenxDocument({ uri: 'file:///p/a.component.js', text: `${header}</@for>`, version: 1 });
    const element = getRegions(document, parser).elements.find((e) => e.name === '@for');
    return forVariables(header, element);
  };

  it('reads every header form', () => {
    expect(variables('<@for item in items>')).toEqual(['item']);
    expect(variables('<@for (item of items)>')).toEqual(['item']);
    expect(variables('<@for (row, i) in rows key="row.id">')).toEqual(['row', 'i']);
    expect(variables('<@for [key, value] in settings>')).toEqual(['key', 'value']);
    expect(variables('<@for { id, name: label } in rows>')).toEqual(['id', 'label']);
    expect(variables('<@for item="user" in="group.users">')).toEqual(['user']);
    expect(variables('<@for 5>')).toEqual([]);
  });
});
