import { describe, expect, it } from 'vitest';
import { AvenxDocument } from '../../src/documents/document.js';
import {
  attributeExpressionKind,
  computeRegions,
  findRecoveryPoint,
  getRegionAt,
  getRegions,
} from '../../src/regions/model.js';
import { invariantViolations, parser } from './helpers.js';

const doc = (text, name = 'card.component.js', version = 1) =>
  new AvenxDocument({ uri: `file:///app/src/${name}`, text, version, languageId: 'avenx' });

/** The hit at the `|` in `marked`, which is removed from the text. */
function at(marked, name) {
  const offset = marked.indexOf('|');
  const document = doc(marked.slice(0, offset) + marked.slice(offset + 1), name);
  const hit = getRegionAt(document, offset, parser);
  return { ...hit, text: document.text.slice(hit.start, hit.end) };
}

describe('getRegionAt', () => {
  it('finds declarations, action bodies, template and expressions', () => {
    expect(at('<sta|te count="0" />\n<p></p>')).toMatchObject({ type: 'declaration', kind: 'state' });
    expect(at('<action name="a">co|unt++</action>')).toMatchObject({
      type: 'actionBody',
      kind: 'action',
      text: 'count++',
    });
    expect(at('<state a="1" />\n<p>he|llo</p>')).toMatchObject({ type: 'template', parent: null });
    expect(at('<p>{{ co|unt }}</p>')).toMatchObject({ type: 'expression', kind: 'interpolation', text: ' count ' });
  });

  it('returns the LSP range of the region', () => {
    const hit = at('<p>\n  {{ a| }}</p>');
    expect(hit.range).toEqual({ start: { line: 1, character: 4 }, end: { line: 1, character: 7 } });
  });

  it('includes both ends of an expression, so the cursor can sit right after it', () => {
    expect(at('<p>{{|count}}</p>')).toMatchObject({ type: 'expression', text: 'count' });
    expect(at('<p>{{count|}}</p>')).toMatchObject({ type: 'expression', text: 'count' });
    expect(at('<p>{|{count}}</p>')).toMatchObject({ type: 'template' });
    expect(at('<p @click="|">x</p>')).toMatchObject({ type: 'expression', kind: 'event', text: '' });
  });

  it('gives an expression its element and attribute', () => {
    const hit = at('<button class="b" @click="sa|ve()">x</button>');
    expect(hit).toMatchObject({ type: 'expression', kind: 'event', inOpenTag: true });
    expect(hit.element).toMatchObject({ name: 'button', declaration: false });
    expect(hit.attribute).toMatchObject({ name: '@click' });
    expect(hit.parent).toMatchObject({ type: 'template' });
  });

  it('gives an interpolation in text its enclosing element', () => {
    expect(at('<ul><li>{{ i|tem }}</li></ul>').element).toMatchObject({ name: 'li' });
    expect(at('{{ to|p }}').element).toBeNull();
  });

  it('tells where in the template the cursor is', () => {
    expect(at('<div class="a|"><p></p></div>')).toMatchObject({
      type: 'template',
      inOpenTag: true,
      element: { name: 'div' },
      attribute: { name: 'class' },
    });
    expect(at('<div><p>|</p></div>')).toMatchObject({ inOpenTag: false, element: { name: 'p' }, attribute: null });
    expect(at('<div><p></p>|</div>')).toMatchObject({ element: { name: 'div' } });
    expect(at('<div></div>|')).toMatchObject({ element: null });
    expect(at('<div><br>|</div>')).toMatchObject({ element: { name: 'div' } }); // void elements do not open
    expect(at('<div><img />|</div>')).toMatchObject({ element: { name: 'div' } });
  });

  it('closes <@if> arms at the next arm and at </@if>', () => {
    const text = '<@if (a)>A<@elseif b>B<@else>C</@if>D';
    expect(at(text.replace('A', 'A|')).element).toMatchObject({ name: '@if' });
    expect(at(text.replace('B', '|B')).element).toMatchObject({ name: '@elseif' });
    expect(at(text.replace('C', '|C')).element).toMatchObject({ name: '@else' });
    expect(at(text.replace('D', '|D')).element).toBeNull();
  });

  it('gives declaration expressions their declaration tag', () => {
    const hit = at('<computed name="d" value="cou|nt * 2" />');
    expect(hit).toMatchObject({ type: 'expression', kind: 'computed', text: 'count * 2' });
    expect(hit.element).toMatchObject({ name: 'computed', declaration: true });
    expect(hit.attribute).toMatchObject({ name: 'value' });
    expect(hit.parent).toMatchObject({ type: 'declaration', kind: 'computed' });
  });

  it('gives a declaration tag its element and attribute', () => {
    const hit = at('<state count="|0" />');
    expect(hit).toMatchObject({ type: 'declaration', inOpenTag: true, attribute: { name: 'count' } });
  });

  it('clamps offsets', () => {
    const document = doc('<p>{{ a }}</p>');
    expect(getRegionAt(document, -5, parser).type).toBe('template');
    expect(getRegionAt(document, 999, parser)).toMatchObject({ type: 'template', end: 14 });
    expect(getRegionAt(document, Number.NaN, parser).start).toBe(0);
  });

  it('handles an empty document', () => {
    const map = getRegions(doc(''), parser);
    expect(map.regions).toMatchObject([{ type: 'template', start: 0, end: 0 }]);
    expect(map.at(0).type).toBe('template');
  });
});

describe('expressions in the template', () => {
  const kinds = (text) =>
    computeRegions(text, 'component', parser)
      .all()
      .filter((r) => r.type === 'expression')
      .map((r) => [r.kind, text.slice(r.start, r.end)]);

  it('reads every expression kind', () => {
    expect(
      kinds(
        '<p :title="t" data-props-x="x" data-ax-show="s" data-ax-ref="r" @css card>{{{ raw }}} {% p %}</p>' +
          '<@for item in items>{{ item }}</@for><@defer when="w"></@defer><div {{ attrs }}></div>',
      ),
    ).toEqual([
      ['binding', 't'],
      ['binding', 'x'],
      ['directive', 's'],
      ['rawInterpolation', ' raw '],
      ['percentInterpolation', ' p '],
      ['forHeader', ' item in items'],
      ['interpolation', ' item '],
      ['deferTrigger', 'w'],
      ['interpolation', ' attrs '],
    ]);
  });

  it('reads interpolations in plain attribute values', () => {
    expect(kinds('<a href="/u/{{ id }}/{{ tab }}" class="x">')).toEqual([
      ['interpolation', ' id '],
      ['interpolation', ' tab '],
    ]);
  });

  it('does not read script or style contents, or comments', () => {
    expect(kinds('<script>const a = "{{ x";</script><style>{{ y</style><!-- {{ z }} --><p>{{ ok }}</p>')).toEqual([
      ['interpolation', ' ok '],
    ]);
  });

  it('classifies attributes like avenx-core outline()', () => {
    expect(attributeExpressionKind('div', '@css')).toBeNull();
    expect(attributeExpressionKind('div', '@click.prevent')).toBe('event');
    expect(attributeExpressionKind('@defer', ':when')).toBe('deferTrigger');
    expect(attributeExpressionKind('div', 'data-ax-validate')).toBeNull();
    expect(attributeExpressionKind('div', 'class')).toBeNull();
  });
});

describe('declarations', () => {
  const regions = (text) => computeRegions(text, 'component', parser).regions.map((r) => [r.type, r.kind]);

  it('reads imports, contracts and resources', () => {
    const text =
      'import { x } from \'./x.js\';\n<contract pure />\n<resource name="r" :handler="load()" />\n<p>import y from \'y\';</p>';
    expect(regions(text)).toEqual([
      ['declaration', 'import'],
      ['template', undefined],
      ['declaration', 'contract'],
      ['template', undefined],
      ['declaration', 'resource'],
      ['template', undefined],
    ]);
    const resource = computeRegions(text, 'component', parser).regions[4];
    expect(resource.children).toMatchObject([{ type: 'expression', kind: 'handler' }]);
    expect(resource.element.attributes.map((a) => a.name)).toEqual(['name', ':handler']);
  });

  it('keeps `>` and `<` in quoted declaration values and in action bodies', () => {
    const text = '<state html="<b>x</b>" />\n<action name="a">if (a < b && c > d) {}</action>\n<p></p>';
    const map = computeRegions(text, 'component', parser);
    expect(map.regions.map((r) => r.type)).toEqual(['declaration', 'template', 'declaration', 'template']);
    expect(text.slice(map.regions[2].children[0].start, map.regions[2].children[0].end)).toBe('if (a < b && c > d) {}');
  });

  it('reads valueless declaration attributes', () => {
    const [action] = computeRegions('<action name="a" atomic>x</action>', 'component', parser).regions;
    expect(action.element.attributes.find((a) => a.name === 'atomic')).toMatchObject({ valueStart: -1, valueEnd: -1 });
  });

  it('does not treat an import inside a line as a declaration', () => {
    expect(regions("<p>x</p> import a from 'a';")).toEqual([['template', undefined]]);
  });
});

describe('broken input', () => {
  const check = (text) => {
    const map = computeRegions(text, 'component', parser);
    expect(invariantViolations(map)).toEqual([]);
    return map;
  };

  it('ends an unclosed <action> at the next tag line', () => {
    const map = check('<action name="a">\n  x++;\n<p>{{ x }}</p>');
    expect(map.regions.map((r) => [r.type, r.unterminated ?? false])).toEqual([
      ['declaration', true],
      ['template', false],
    ]);
    expect(map.regions[1].children).toHaveLength(1);
  });

  it('runs an unclosed <action> to the end without a later tag line', () => {
    const map = check('<action name="a">\n  x++;\n  if (a < b) {}');
    expect(map.regions).toHaveLength(1);
    expect(map.regions[0].children[0]).toMatchObject({ type: 'actionBody', end: map.text.length, unterminated: true });
  });

  it('ends a declaration tag without `>` at the next tag line, or at the end', () => {
    expect(check('<state a="1"\n<p></p>').regions[0]).toMatchObject({ end: 13, unterminated: true });
    expect(check('<computed name="c" value="a +').regions[0].children[0]).toMatchObject({
      kind: 'computed',
      unterminated: true,
    });
  });

  it('ends an open tag without `>` at the next tag line, or at the end', () => {
    const map = check('<div class="a\n<p>{{ x }}</p>');
    expect(map.elements.map((e) => [e.name, e.unterminated])).toEqual([
      ['div', true],
      ['p', false],
    ]);
    expect(
      check('<@if (a')
        .all()
        .find((r) => r.type === 'expression'),
    ).toMatchObject({ kind: 'blockHeader' });
    expect(
      check('<div @click="go(')
        .all()
        .find((r) => r.type === 'expression'),
    ).toMatchObject({ kind: 'event' });
  });

  it('cuts a dynamic attribute value at the next tag line', () => {
    const map = check('<p :[n]="v\n<i></i>');
    expect(
      map
        .all()
        .filter((r) => r.type === 'expression')
        .map((r) => [r.kind, r.unterminated ?? false]),
    ).toEqual([
      ['dynamicAttributeName', false],
      ['dynamicAttributeValue', true],
    ]);
  });

  it('resumes after an unterminated comment and close tag', () => {
    expect(
      check('<!-- x\n<p>{{ a }}</p>')
        .all()
        .filter((r) => r.type === 'expression'),
    ).toHaveLength(1);
    expect(check('<!-- never closed').regions).toHaveLength(1);
    expect(
      check('<p></p\n<i @click="a"></i>')
        .all()
        .filter((r) => r.type === 'expression'),
    ).toHaveLength(1);
    expect(check('<p>x</p').regions).toHaveLength(1);
  });

  it('ignores a close tag without an open tag', () => {
    expect(check('</div><p>|</p>').elements.map((e) => e.name)).toEqual(['p']);
  });

  it('stops an unclosed {{ at the next opener', () => {
    const map = check("{{ a\nimport b from 'b';\n<p>");
    expect(map.regions.map((r) => r.type)).toEqual(['template', 'declaration', 'template']);
    expect(map.regions[0].children[0]).toMatchObject({ unterminated: true, end: map.regions[0].end });
  });
});

describe('findRecoveryPoint', () => {
  it('finds the first line starting with a tag', () => {
    const text = 'a\n  b < c\n  <p>\n</p>';
    expect(findRecoveryPoint(text, 0)).toBe(text.indexOf('<p>'));
    expect(findRecoveryPoint(text, 0, text.indexOf('<p>'))).toBe(-1);
    expect(findRecoveryPoint('a\r\n\t</x>', 0)).toBe(4);
    expect(findRecoveryPoint('a\n<', 0)).toBe(-1);
  });
});

describe('stylesheets and other files', () => {
  it('splits a stylesheet into <@css> / <@global> blocks', () => {
    const text = 'x\n<@css>a{}</@css><@global>b{}</ @global>\n';
    const map = computeRegions(text, 'pageCss', parser);
    expect(map.regions.map((r) => [r.type, text.slice(r.start, r.end)])).toEqual([
      ['other', 'x\n'],
      ['cssBlock', '<@css>a{}</@css>'],
      ['globalBlock', '<@global>b{}</ @global>'],
      ['other', '\n'],
    ]);
    expect(text.slice(map.regions[1].body.start, map.regions[1].body.end)).toBe('a{}');
  });

  it('runs an unclosed block to the end', () => {
    const map = computeRegions('<@css>a{}', 'componentCss', null);
    expect(map.regions).toMatchObject([{ type: 'cssBlock', unterminated: true, body: { start: 6, end: 9 } }]);
  });

  it('is one `other` region for a stylesheet without blocks', () => {
    expect(computeRegions('', 'componentCss', null).regions).toMatchObject([{ type: 'other', start: 0, end: 0 }]);
  });

  it('is one `other` region for other files, and for components without a parser', () => {
    for (const [kind, p] of [
      ['app', parser],
      ['component', null],
    ]) {
      const map = computeRegions('<p>{{ a }}</p>', kind, p);
      expect(map.regions).toMatchObject([{ type: 'other', language: 'plaintext', start: 0, end: 14, children: [] }]);
      expect(map.at(5)).toMatchObject({ type: 'other', element: null, inOpenTag: false });
    }
  });
});

describe('caching', () => {
  it('computes the regions of a document version once', () => {
    const v1 = doc('<p>{{ a }}</p>');
    const map = getRegions(v1, parser);
    expect(getRegions(v1, parser)).toBe(map);
    expect(Object.isFrozen(map)).toBe(true);
    expect(Object.isFrozen(map.regions[0].children[0])).toBe(true);

    const v2 = v1.withChanges([{ text: '<p>{{ b }}</p>' }], 2);
    expect(getRegions(v2, parser)).not.toBe(map);
  });

  it('recomputes for another parser', () => {
    const d = doc('<p>{{ a }}</p>');
    const withParser = getRegions(d, parser);
    expect(getRegions(d, null)).not.toBe(withParser);
    expect(getRegions(d, null).regions[0].type).toBe('other');
  });
});
