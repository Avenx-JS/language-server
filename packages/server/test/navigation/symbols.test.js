import { beforeAll, describe, expect, it } from 'vitest';
import { AvenxCoreResolver, loadLanguageMetadata } from '../../src/avenx/adapter.js';
import { occurrencesIn, scanIdentifiers, symbolAt } from '../../src/navigation/symbols.js';
import { computeRegions } from '../../src/regions/model.js';

let parser;
let hooks;

beforeAll(async () => {
  parser = (await new AvenxCoreResolver({ preferWorkspace: false }).bundled()).markupParser;
  hooks = (await loadLanguageMetadata('/nowhere')).lifecycleHooks;
});

/**
 * The symbol at the `^` and the text of every occurrence (`*` marks declarations).
 * @param {string} source
 * @param {import('../../src/documents/fileKind.js').FileKind} [kind]
 */
function navigate(source, kind = 'component') {
  const offset = source.indexOf('^');
  const text = source.replace('^', '');
  const map = computeRegions(text, kind, parser);
  const symbol = symbolAt(map, kind, offset, hooks);
  const occurrences = symbol ? occurrencesIn(map, kind, symbol, hooks) : [];
  return {
    symbol: symbol && { kind: symbol.kind, name: symbol.name, text: text.slice(symbol.start, symbol.end) },
    // line:column of each occurrence, `*` for declarations
    at: occurrences.map((o) => {
      const before = text.slice(0, o.start).split('\n');
      return `${before.length - 1}:${before.at(-1).length}${o.declaration ? '*' : ''}`;
    }),
  };
}

const COUNTER = [
  '<state count="0" step="1" />', // 0
  '<computed name="double" value="count * 2" />', // 1
  '<action name="inc">', // 2
  '  state.count += state.step; this.state.count++;', // 3
  '  const count = 1; // bare: JavaScript', // 4
  '</action>', // 5
  '<p>{{ count }} {{ double }} {{ "count" }} {{ other.count }}</p>', // 6
  '<button @click="inc()" data-ax-ref="btn">+</button>', // 7
  '<action name="focus">this.$refs.btn.focus(); this.inc();</action>', // 8
].join('\n');

const at = (marker) => {
  const [line, column] = marker.split(':').map(Number);
  const lines = COUNTER.split('\n');
  return lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0) + column;
};
const cursor = (marker) => COUNTER.slice(0, at(marker)) + '^' + COUNTER.slice(at(marker));

describe('symbols of a component', () => {
  it('finds a state key from a use and from its declaration', () => {
    const expected = ['0:7*', '1:31', '3:8', '3:40', '6:6'];
    expect(navigate(cursor('6:7'))).toEqual({ symbol: { kind: 'state', name: 'count', text: 'count' }, at: expected });
    expect(navigate(cursor('0:8')).at).toEqual(expected);
    expect(navigate(cursor('3:41')).at).toEqual(expected);
  });

  it('skips strings, members of other objects and bare names in actions', () => {
    expect(navigate(cursor('4:9')).symbol).toBeNull();
    expect(navigate(cursor('6:51')).symbol).toBeNull();
  });

  it('finds computed values, actions and refs', () => {
    expect(navigate(cursor('6:20'))).toEqual({
      symbol: { kind: 'computed', name: 'double', text: 'double' },
      at: ['1:16*', '6:18'],
    });
    expect(navigate(cursor('7:17'))).toEqual({
      symbol: { kind: 'action', name: 'inc', text: 'inc' },
      at: ['2:14*', '7:16', '8:50'],
    });
    expect(navigate(cursor('8:33')).at).toEqual(['7:36*', '8:32']);
    expect(navigate(cursor('7:38')).symbol.kind).toBe('ref');
  });

  it('scopes loop variables to their <@for>, inner ones shadowing', () => {
    const source = [
      '<state item="x" />',
      '<@for item in rows>',
      '  {{ item }}',
      '  <@for item in item.children>{{ ite^m }}</@for>',
      '</@for>',
      '{{ item }}',
    ].join('\n');
    expect(navigate(source).at).toEqual(['3:8*', '3:33']);
    expect(navigate(source.replace('^', '').replace('  {{ item }}', '  {{ it^em }}')).at).toEqual([
      '1:6*',
      '2:5',
      '3:16',
    ]);
    expect(navigate(source.replace('^', '').replace('\n{{ item }}', '\n{{ it^em }}')).symbol.kind).toBe('state');
  });

  it('finds style block uses in the template and the declaration in the stylesheet', () => {
    const template = '<h1 @css title>x</h1>\n<@css ti^tle />\n<action name="a">"@css title"</action>';
    expect(navigate(template)).toEqual({
      symbol: { kind: 'styleBlock', name: 'title', text: 'title' },
      at: ['0:9', '1:6'],
    });
    const css = '<@css>\n  card {}\n  tit^le { a {} }\n</@css>';
    expect(navigate(css, 'componentCss')).toEqual({
      symbol: { kind: 'styleBlock', name: 'title', text: 'title' },
      at: ['2:2*'],
    });
  });

  it('finds component tags, open and closing, only in the template', () => {
    const source =
      '<User^Card name="a" />\n<UserCard>\n</UserCard>\n<UserCards />\n<p>"<UserCard"</p>\n' +
      '<action name="a">const html = "<UserCard />";</action>';
    const { symbol, at: places } = navigate(source);
    expect(symbol).toEqual({ kind: 'component', name: 'UserCard', text: 'UserCard' });
    expect(places).toEqual(['0:1', '1:1', '2:2']);
  });
});

describe('scanIdentifiers', () => {
  it('skips strings and comments but reads template literal expressions', () => {
    const code = 'a + "b" + \'c\' /* d */ // e\n + `f ${g + `${h}`} i` + j.k + 1e5';
    expect(scanIdentifiers(code, 0, code.length).map((t) => t.name)).toEqual(['a', 'g', 'h', 'j', 'k']);
  });
});
