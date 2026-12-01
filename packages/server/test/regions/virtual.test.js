import { describe, expect, it } from 'vitest';
import { computeRegions } from '../../src/regions/model.js';
import { readForHeader } from '../../src/regions/virtual.js';
import { fixtures, invariantViolations, parser, regionsOf } from './helpers.js';

/** The virtual documents of every JavaScript region in `text`. */
function virtuals(text) {
  const map = computeRegions(text, 'component', parser);
  return map
    .all()
    .map((region) => ({ region, virtual: map.virtualDocument(region) }))
    .filter(({ virtual }) => virtual);
}

const only = (text) => virtuals(text)[0].virtual.text;

describe('virtual documents', () => {
  it('frames each region kind as JavaScript', () => {
    expect(only('<action name="a">count++;</action>')).toBe('(async function (...args) {\ncount++;\n});\n');
    expect(only('<p @click="go(event)"></p>')).toBe('(async function (event) {\ngo(event)\n});\n');
    expect(only('<p>{{ a + b }}</p>')).toBe('(\n a + b \n);\n');
    expect(only('<@if (open)></@if>')).toBe('(\n (open)\n);\n');
    expect(only('<@for item in items key="item.id"></@for>')).toBe(
      'for (const item  of ( items )) {\n(item.id\n);\n}\n',
    );
    expect(only('<@for (row of rows)></@for>')).toBe('for (const row  of ( rows)) {\n}\n');
    expect(only('<@for in="users" item="user"></@for>')).toBe('for (const user of (users)) {\n}\n');
    expect(only('<@for in="users"></@for>')).toBe('for (const item of (users)) {\n}\n');
    expect(only('<@for items></@for>')).toBe('(\n items\n);\n');
  });

  it('is null for regions that are not JavaScript, and cached per region', () => {
    const map = computeRegions('<state a="1" />\n<p>{{ a }}</p>', 'component', parser);
    const [state, template] = map.regions;
    expect(map.virtualDocument(state)).toBeNull();
    expect(map.virtualDocument(template)).toBeNull();
    expect(map.virtualDocument(template.children[0])).toBe(map.virtualDocument(template.children[0]));
  });

  it('maps offsets in both directions and nothing in the frame', () => {
    const text = '<p>{{ count }}</p>';
    const [{ virtual }] = virtuals(text);
    const at = virtual.text.indexOf('count');
    expect(virtual.toSource(at)).toBe(text.indexOf('count'));
    expect(virtual.toGenerated(text.indexOf('count'))).toBe(at);
    expect(virtual.toSource(0)).toBeNull();
    expect(virtual.toGenerated(0)).toBeNull();
    expect(virtual.languageId).toBe('javascript');
  });
});

describe('readForHeader', () => {
  const read = (header) => {
    const loop = readForHeader(header, 0, header.length);
    return loop && Object.fromEntries(Object.entries(loop).map(([k, s]) => [k, s && header.slice(s.start, s.end)]));
  };

  it('reads both spellings', () => {
    expect(read('[k, v] in Object.entries(map) key="k"')).toEqual({
      item: '[k, v] ',
      list: ' Object.entries(map) ',
      key: 'k',
    });
    expect(read('r in rows.filter((x) => x.key === \'in\') key="r.id"')).toEqual({
      item: 'r ',
      list: " rows.filter((x) => x.key === 'in') ",
      key: 'r.id',
    });
    expect(read(' item="u" in=\'users\' key="u.id"')).toEqual({ item: 'u', list: 'users', key: 'u.id' });
    expect(read('x in xs key')).toEqual({ item: 'x ', list: ' xs key', key: null }); // no value: not a key
    expect(read('x in "a\\"b"')).toEqual({ item: 'x ', list: ' "a\\"b"', key: null });
    expect(read('(a, b)')).toBeNull();
    expect(read('(x in xs')).toEqual({ item: 'x ', list: ' xs', key: null });
  });
});

/** A small seeded PRNG (mulberry32), so failures reproduce. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  '<state count="0" items="[1, 2]" />\n',
  '<computed name="double" value="count * 2" />\n',
  '<action name="inc">\n  if (count < 10) { count++; }\n</action>\n',
  '<resource name="users">\n  return fetch(`/api/${id}`);\n</resource>\n',
  "import { x } from './x.js';\n",
  '<div class="card" @click="select(item.id, event)">\n',
  '<p data-ax-show="open && count > 1">{{ count }} of {{{ raw }}}</p>\n',
  '<@for item in items key="item.id">\n<li :title="item.name">{{ item }}</li>\n</@for>\n',
  '<@for item="u" in="users">{{ u }}</@for>\n',
  '<@if (a > 1)>A<@elseif b>B<@else>C</@if>\n',
  '<@defer when="visible"><Chart data="{{ data }}" /></@defer>\n',
  '<span :[name]="value">😀 {% p %}</span>\n',
  '<!-- comment {{ not }} -->\n',
  '</div>\n',
  '<script>if (a < b) {}</script>\n',
];

/** A component built from pieces, then cut and spliced at random to break it. */
function generate(next) {
  let text = '';
  const count = 1 + Math.floor(next() * 10);
  for (let i = 0; i < count; i++) text += PIECES[Math.floor(next() * PIECES.length)];
  const damage = Math.floor(next() * 4);
  for (let i = 0; i < damage; i++) {
    const at = Math.floor(next() * text.length);
    const length = Math.floor(next() * 6);
    text = text.slice(0, at) + text.slice(at + length);
  }
  return text;
}

describe('offset mapping (property)', () => {
  /** Every mapping property, for one text; returns the first violation. */
  function violation(text) {
    const problems = invariantViolations(computeRegions(text, 'component', parser));
    if (problems.length > 0) return problems[0];
    for (const { region, virtual } of virtuals(text)) {
      let covered = 0;
      for (const s of virtual.segments) {
        if (s.sourceStart < region.start || s.sourceStart + s.length > region.end) return 'segment outside its region';
        covered += s.length;
        for (let k = 0; k <= s.length; k++) {
          const g = s.generatedStart + k;
          const o = s.sourceStart + k;
          if (k < s.length && virtual.text[g] !== text[o]) return `text differs at ${g} / ${o}`;
          if (virtual.toSource(g) !== o) return `toSource(${g}) !== ${o}`;
          if (virtual.toGenerated(o) !== g) return `toGenerated(${o}) !== ${g}`;
        }
      }
      // Every character outside the segments belongs to the frame.
      const frame = virtual.text.length - covered;
      const unmapped = [...virtual.text].reduce((n, _, g) => n + (virtual.toSource(g) === null ? 1 : 0), 0);
      if (unmapped > frame) return 'frame size mismatch';
      if (region.kind !== 'forHeader' && covered !== region.end - region.start) return 'region not copied whole';
    }
    return null;
  }

  it('is exact for generated and broken components', () => {
    const next = random(7);
    for (let run = 0; run < 400; run++) {
      const text = generate(next);
      expect([run, violation(text)], text).toEqual([run, null]);
    }
  });

  it('is exact for every fixture', () => {
    for (const dir of ['docs', 'broken']) {
      for (const [name, text] of fixtures(dir)) {
        if (name.endsWith('.js')) expect([name, violation(text)]).toEqual([name, null]);
      }
    }
  });

  it('never throws and always tiles, for arbitrary text', () => {
    const next = random(42);
    const alphabet = '<>/="\'{}%@!- \nabc:[]()';
    for (let run = 0; run < 300; run++) {
      let text = '';
      const length = Math.floor(next() * 60);
      for (let i = 0; i < length; i++) text += alphabet[Math.floor(next() * alphabet.length)];
      const map = regionsOf('x.component.js', text);
      expect([text, invariantViolations(map)]).toEqual([text, []]);
      for (let o = 0; o <= text.length; o++) map.at(o);
      for (const r of map.all()) map.virtualDocument(r);
    }
  });
});
