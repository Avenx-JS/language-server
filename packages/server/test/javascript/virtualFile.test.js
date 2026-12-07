// The virtual JavaScript file of a component (#40, follow-up 2 of #20).
import { readdirSync, readFileSync } from 'node:fs';
import fc from 'fast-check';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { FRAME_PREFIX, generateVirtualFile, getVirtualFile } from '../../src/javascript/virtualFile.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { computeRegions } from '../../src/regions/model.js';
import { fixtures, parser } from '../regions/helpers.js';

const CORPUS = new URL('../fuzz/corpus/', import.meta.url);
const kindOf = (name) => (name.endsWith('.page.js') ? 'page' : 'component');
const generate = (text, name = 'x.component.js') =>
  generateVirtualFile(computeRegions(text, kindOf(name), parser), { readStateValue: parser.readStateValue });

/** Every component the tests have: the docs and broken region fixtures and the fuzz corpus. */
const ALL = [
  ...fixtures('docs'),
  ...fixtures('broken').filter(([name]) => name.endsWith('.js')),
  ...readdirSync(CORPUS)
    .filter((name) => /\.(component|page)\.js$/.test(name))
    .map((name) => [name, readFileSync(new URL(name, CORPUS), 'utf8')]),
];

/** TypeScript's syntax errors in a generated file, at their place in the component. */
function syntaxErrors(file) {
  const source = ts.createSourceFile('virtual.js', file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return source.parseDiagnostics.map((d) => ({
    source: file.offsets.toSourceNear(d.start),
    message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
  }));
}

/** The generated text with each copied span listed below it, for snapshots. */
function describeFile(file, text) {
  const spans = file.mappings.map(
    (m) =>
      `${m.generatedStart} ← ${m.sourceStart} (${m.length}) ${JSON.stringify(text.slice(m.sourceStart, m.sourceStart + m.length))}`,
  );
  return `${file.text}\n---- mappings (generated ← source) ----\n${spans.join('\n')}\n`;
}

describe('the doc fixtures', () => {
  it.each(fixtures('docs'))('%s', (name, text) => {
    expect(describeFile(generate(text, name), text)).toMatchSnapshot();
  });

  it.each(fixtures('docs'))('%s parses with TypeScript', (name, text) => {
    const errors = syntaxErrors(generate(text, name));
    if (name === 'chart-card.component.js') {
      // The docs write `new Chart(…, { ... })`: a placeholder, not JavaScript.
      const placeholder = text.indexOf('{ ... }');
      expect(errors).toEqual([{ source: expect.any(Number), message: 'Expression expected.' }]);
      expect(errors[0].source).toBeGreaterThan(placeholder);
      expect(errors[0].source).toBeLessThan(placeholder + '{ ... }'.length);
    } else {
      expect(errors).toEqual([]);
    }
  });
});

describe('every component', () => {
  it.each(ALL)('%s: each copied character maps back to itself', (name, text) => {
    const file = generate(text, name);
    for (const { sourceStart, generatedStart, length } of file.mappings) {
      expect(file.text.slice(generatedStart, generatedStart + length)).toBe(
        text.slice(sourceStart, sourceStart + length),
      );
      for (let x = sourceStart; x <= sourceStart + length; x++) {
        expect(file.toSource(file.toGenerated(x))).toBe(x);
      }
    }
  });

  it('never throws on random edits', () => {
    const corpus = ALL.map(([, text]) => text);
    const fragment = fc.constantFrom(
      '<',
      '>',
      '"',
      '{{',
      '}}',
      '<@for x in xs>',
      '</@for>',
      '<action name="a">',
      '</action>',
      '<state a="1" ',
      '\n',
      '😀',
      ',',
      '(',
      ')',
    );
    fc.assert(
      fc.property(
        fc.constantFrom(...corpus),
        fc.array(fc.record({ at: fc.double({ min: 0, max: 1, noNaN: true }), remove: fc.nat(30), insert: fragment })),
        (start, edits) => {
          let text = start;
          for (const { at, remove, insert } of edits) {
            const offset = Math.floor(at * text.length);
            text = text.slice(0, offset) + insert + text.slice(offset + remove);
          }
          expect(() => generate(text)).not.toThrow();
        },
      ),
      { numRuns: 200 },
    );
  });

  it('is fast: under 2 ms per fixture component', () => {
    for (const [name, text] of fixtures('docs')) {
      const map = computeRegions(text, kindOf(name), parser);
      const samples = Array.from({ length: 30 }, () => {
        const started = performance.now();
        generateVirtualFile(map, { readStateValue: parser.readStateValue });
        return performance.now() - started;
      }).sort((a, b) => a - b);
      expect(samples[15], name).toBeLessThan(2);
    }
  });
});

describe('what the file expresses', () => {
  const lines = (file) => file.text.split('\n');

  it('gives each state key the value the compiler reads, and `state` over all of them', () => {
    const file = generate('<state count="0" open="false" items="[1, 2]" label="hi" />\n');
    expect(lines(file)).toEqual(
      expect.arrayContaining([
        'let count = 0;',
        'let open = false;',
        'let items = [1, 2];',
        'let label = "hi";',
        'const state = { count, open, items, label };',
      ]),
    );
  });

  it('types empty arrays and objects loosely, at any depth', () => {
    const file = generate(`<state items="[]" config="{}" nested="{ list: [], meta: {} }" />\n`);
    expect(lines(file)).toEqual(
      expect.arrayContaining([
        'let items = /** @type {any[]} */ ([]);',
        'let config = /** @type {Record<string, any>} */ ({});',
        'let nested = { "list": /** @type {any[]} */ ([]), "meta": /** @type {Record<string, any>} */ ({}) };',
      ]),
    );
    expect(syntaxErrors(file)).toEqual([]);
  });

  it('types state keys as any without readStateValue', () => {
    const file = generateVirtualFile(computeRegions('<state count="0" />', 'component', parser));
    expect(file.text).toContain('let count = /** @type {any} */ (undefined);');
  });

  it('declares a name once and skips what is no identifier, but keeps every body', () => {
    const text =
      '<state count="0" data-x="1" class="2" />\n<computed name="count" value="1" />\n' +
      '<action name="count">a();</action>\n<action name="go-on">b();</action>\n<action>c();</action>\n';
    const file = generate(text);
    expect(file.text.match(/\bcount\b = /g)).toHaveLength(1);
    expect(file.text).not.toMatch(/let (data-x|class)/);
    for (const body of ['a();', 'b();', 'c();']) {
      expect(file.text).toContain(body);
    }
    expect(file.text).toMatch(new RegExp(`async function ${FRAME_PREFIX}action_\\d+\\(event\\)`));
    expect(syntaxErrors(file)).toEqual([]);
  });

  it('copies the import lines to the top', () => {
    const text = "import session from '../global/session.bridge.js';\n<p>{{ session.user }}</p>\n";
    const file = generate(text);
    expect(file.text.startsWith("import session from '../global/session.bridge.js';\n")).toBe(true);
    expect(file.toGenerated(0)).toBe(0);
  });

  it('makes actions and resources functions whose `this` is the component', () => {
    const file = generate('<action name="inc">count++;</action>\n<resource name="users">return load();</resource>\n');
    expect(file.text).toContain('/** @this {__ax_Component} */\nasync function inc(event) {\ncount++;\n}');
    expect(file.text).toContain('async function users() {\nreturn load();\n}');
    expect(file.text).toMatch(/inc: typeof inc; users: typeof users \} & Record<string, any>\} __ax_Component/);
  });

  it('declares the loop variables of every <@for> form', () => {
    const text = [
      '<@for item in items key="item.id">{{ item }}</@for>',
      '<@for [key, value] in settings>{{ key }}</@for>',
      '<@for (row, i) in rows>{{ i }}</@for>',
      '<@for n in 5>{{ n }}</@for>',
      '<@for item="user" in="users">{{ user }}</@for>',
      '<@for index in list>{{ index }}</@for>',
      '',
    ].join('\n');
    const file = generate(text);
    const code = file.text.replace(/\s+/g, ' ');
    expect(code).toContain('for (const item of __ax_each( items )) { const index = 0; void (item.id );');
    expect(code).toContain('for (const [key, value] of __ax_each( settings )) { const index = 0;');
    expect(code).toContain('for (const row of __ax_each( rows )) { const i = 0; const index = 0;');
    expect(code).toContain('for (const n of __ax_each( 5 )) {');
    expect(code).toContain('for (const user of __ax_each(users )) {');
    // A loop variable named `index` replaces the implicit one.
    expect(code).toContain('for (const index of __ax_each( list )) { void ( index );');
    expect(syntaxErrors(file)).toEqual([]);
  });

  it('nests expressions in their loops and closes each loop where its element ends', () => {
    const file = generate('<@for a in as><@for b in a.bs>{{ b }}</@for>{{ a }}</@for>{{ after }}');
    const body = file.text.slice(file.text.indexOf('function __ax_template_0'));
    expect(body.indexOf('b \n);')).toBeLessThan(body.indexOf('}\nvoid ( a'));
    expect(body.indexOf('void ( a')).toBeLessThan(body.indexOf('}\nvoid ( after'));
    expect(syntaxErrors(file)).toEqual([]);
  });

  it('turns events into handlers and an empty expression into `undefined`', () => {
    const file = generate('<button @click="busy = true; save()">{{ }}</button>');
    expect(file.text).toContain('(async (event) => {\nbusy = true; save()\n});');
    expect(file.text).toContain('void ( undefined\n);');
    const empty = file.mappings.find((m) => m.length === 1 && file.text[m.generatedStart] === ' ');
    expect(empty).toBeDefined();
    expect(syntaxErrors(file)).toEqual([]);
  });

  it('puts the frame names under the reserved prefix', () => {
    const file = generate(readFileSync(new URL('async-panel.component.js', CORPUS), 'utf8'));
    const declaredNames = [...file.text.matchAll(/(?:function|const|let) ([\w$]+)/g)].map((m) => m[1]);
    const own = new Set(['label', 'state', 'props', 'quote', 'index']);
    expect(declaredNames.filter((n) => !own.has(n) && !n.startsWith(FRAME_PREFIX))).toEqual([]);
  });

  it('is only the frame without a markup parser', () => {
    const file = generateVirtualFile(computeRegions('<action name="a">x();</action>', 'component', null));
    expect(file.mappings).toEqual([]);
    expect(syntaxErrors(file)).toEqual([]);
  });

  it('maps a syntax error at the end of a body to where the user is typing', () => {
    const text = '<state count="0" />\n<action name="inc">\n  count = \n</action>\n';
    const [error] = syntaxErrors(generate(text));
    expect(error.source).toBe(text.indexOf('count = ') + 'count ='.length);
  });
});

describe('getVirtualFile', () => {
  it('caches per document version', () => {
    const v1 = new AvenxDocument({ uri: 'file:///a.component.js', text: '<p>{{ a }}</p>', version: 1 });
    const v2 = v1.withChanges([{ text: '<p>{{ b }}</p>' }], 2);
    const file = getVirtualFile(v1, parser);
    expect(getVirtualFile(v1, parser)).toBe(file);
    expect(getVirtualFile(v2, parser)).not.toBe(file);
    expect(getVirtualFile(v2, parser).text).toContain('void ( b ');
  });
});
