// Syntax errors in <action> / <resource> bodies (AVX_LS01): body extraction,
// offset mapping and the parsers of avenx-core. Runs against the bundled
// avenx-core 1.0.0-rc.1 (acorn) and, with AVENX_JS_DIR set, against avenx-js
// main (avenx-core's own parser):
//
//   AVENX_JS_DIR=../avenx-js npx vitest run javascript
import { mkdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ACTION_PARSER_MODULES,
  bundledAvenxCore,
  loadActionParser,
  loadMarkupParser,
} from '../../src/avenx/adapter.js';
import {
  ACTION_SYNTAX_CODE,
  ActionSyntaxCheck,
  actionSyntaxError,
  cleanMessage,
  markedSpan,
} from '../../src/diagnostics/javascript.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { actionBodies, computeRegions } from '../../src/regions/model.js';
import { createFixture } from '../helpers/fixture.js';

const AVENX_JS_DIR = process.env.AVENX_JS_DIR && resolve(process.env.AVENX_JS_DIR);
const FILE = resolve('/project/src/components/card.component.js');

const bundled = {
  name: 'bundled avenx-core (acorn)',
  parser: await loadActionParser(bundledAvenxCore().dir),
  markup: await loadMarkupParser(bundledAvenxCore().dir),
};
const main = AVENX_JS_DIR && {
  name: 'avenx-js main (own parser)',
  parser: await loadActionParser(AVENX_JS_DIR),
  markup: await loadMarkupParser(AVENX_JS_DIR),
};

/**
 * The AVX_LS01 diagnostics of a component text, as LSP ranges.
 * @param {string} text
 * @param {{ parser: object, markup: object }} [core]
 * @param {object[]} [compilerRecords]
 */
function check(text, core = bundled, compilerRecords = []) {
  const bodies = actionBodies(computeRegions(text, 'component', core.markup));
  const records = new ActionSyntaxCheck().check({ parser: core.parser, filePath: FILE, text, bodies, compilerRecords });
  const document = new AvenxDocument({ uri: 'file:///card.component.js', text, version: 1 });
  return records.map((record) => ({ ...record, range: document.rangeFromAvenx(record) }));
}

const at = (line, character, length = 1) => ({
  start: { line, character },
  end: { line, character: character + length },
});

describe('actionBodies', () => {
  const { markup } = bundled;

  it('finds each <action> and <resource> body with its name and offsets', () => {
    const text =
      '<state count="0" />\n<action name="inc">\n  count++;\n</action>\n<resource name="r">return 1</resource>\n<p>{{ count }}</p>\n';
    const bodies = actionBodies(computeRegions(text, 'component', markup));
    expect(bodies.map(({ kind, name, text: body }) => ({ kind, name, body }))).toEqual([
      { kind: 'action', name: 'inc', body: '\n  count++;\n' },
      { kind: 'resource', name: 'r', body: 'return 1' },
    ]);
    for (const body of bodies) {
      expect(text.slice(body.bodyStart, body.bodyEnd)).toBe(body.text);
      expect(body.element.end).toBeGreaterThan(body.bodyEnd);
    }
  });

  it('keeps CRLF line breaks in the body and its offsets', () => {
    const text = '<action name="a">\r\n  x = 1;\r\n</action>\r\n';
    const [body] = actionBodies(computeRegions(text, 'component', markup));
    expect(body.text).toBe('\r\n  x = 1;\r\n');
    expect(body.bodyStart).toBe(text.indexOf('\r\n'));
  });

  it('gives null for a missing name and leaves out a body without its close tag', () => {
    const text = '<action>x = 1;</action>\n<action name="open">\n  x = ;\n<div></div>\n';
    const bodies = actionBodies(computeRegions(text, 'component', markup));
    expect(bodies.map((body) => body.name)).toEqual([null]);
  });

  it('finds nothing without a markup parser', () => {
    expect(actionBodies(computeRegions('<action name="a">x = ;</action>', 'component', null))).toEqual([]);
  });
});

describe('offset mapping', () => {
  it('marks the token the parser stops at', () => {
    const [record] = check('<state count="0" />\n<action name="inc">\n    count = ;\n</action>\n');
    expect(record).toMatchObject({
      code: ACTION_SYNTAX_CODE,
      severity: 'error',
      origin: 'javascript',
      message: 'Unexpected token',
      docsUrl: expect.stringContaining('#codes-of-the-server'),
    });
    expect(record.range).toEqual(at(2, 12));
  });

  it('counts lines in CRLF files', () => {
    const [record] = check('<state count="0" />\r\n<action name="inc">\r\n  x = 1;\r\n  count = ;\r\n</action>\r\n');
    expect(record.range).toEqual(at(3, 10));
  });

  it('counts columns in UTF-16 code units, with an emoji before the error', () => {
    const [record] = check('<action name="inc">label = "😀"; count = ;</action>\n');
    // `<action name="inc">` is 19 units, `label = "😀"; count = ` 22 (the emoji is 2).
    expect(record.range).toEqual(at(0, 41));
  });

  it('marks an emoji the parser stops at as a whole', () => {
    const [record] = check('<action name="inc">x = 😀;</action>\n');
    expect(record.range).toEqual(at(0, 23, 2));
  });

  it('marks the last character when the body ends too early', () => {
    const [record] = check('<action name="go">\n  save(\n</action>\n');
    expect(record.range).toEqual(at(1, 6));
  });

  it('maps an error in a <resource> body that got a return', () => {
    const [record] = check('<resource name="r">foo(</resource>\n');
    expect(record.range).toEqual(at(0, 22));
  });

  it('reports only the first error of a body, and one per broken body', () => {
    const records = check(
      '<action name="a">x = ; y = ;</action>\n<action name="b">ok();</action>\n<action name="c">)</action>\n',
    );
    expect(records.map((record) => record.range.start)).toEqual([
      { line: 0, character: 21 },
      { line: 2, character: 17 },
    ]);
  });

  it('cuts the (line:column) the parser appends', () => {
    expect(cleanMessage('Unexpected token (1:8)')).toBe('Unexpected token');
    expect(cleanMessage("'with' in strict mode (12:130)")).toBe("'with' in strict mode");
    expect(cleanMessage('No position')).toBe('No position');
  });

  it('marks nothing when there is nothing to mark', () => {
    expect(markedSpan('<a>   </a>', 6, 3, 6)).toEqual({ start: 6, length: 0 });
  });
});

describe('the parser of avenx-core', () => {
  it('is acorn for 1.0.0-rc.1', () => {
    expect(bundled.parser.name).toBe('acorn');
  });

  it('is missing in a package without either parser', async () => {
    const fixture = createFixture({ 'package.json': { name: 'avenx-core', version: '0.0.1' } });
    try {
      expect(await loadActionParser(fixture.root)).toBeNull();
    } finally {
      fixture.dispose();
    }
  });

  it('finds acorn when avenx-core is linked into node_modules, as pnpm installs it', async () => {
    // acorn lies next to the real directory, not next to the link.
    const fixture = createFixture({});
    try {
      const link = join(fixture.root, 'node_modules', 'avenx-core');
      mkdirSync(dirname(link));
      symlinkSync(bundledAvenxCore().dir, link, 'junction');
      expect((await loadActionParser(link))?.name).toBe('acorn');
      unlinkSync(link);
    } finally {
      fixture.dispose();
    }
  });

  it('names the paths it reads, for the compatibility job', () => {
    expect(Object.values(ACTION_PARSER_MODULES)).toEqual([
      'lib/compiler/parser/js/parser.js',
      'lib/compiler/parser/resourceBody.js',
    ]);
  });

  const cores = [bundled, ...(main ? [main] : [])];
  describe.each(cores)('$name', (core) => {
    const errors = (body, kind = 'action') => actionSyntaxError(core.parser, body, kind);

    it('accepts await and return at the top level of a body', () => {
      expect(errors('await load();\nreturn 1;')).toBeNull();
      expect(errors('const data = await fetch(url);\nif (!data) return;\nitems = data;')).toBeNull();
    });

    it('rejects strict-mode errors, as the strict bundle does', () => {
      expect(errors('with (a) {}')).toMatchObject({ offset: 0 });
      expect(errors('x = 010;')).toMatchObject({ offset: 4 });
      expect(errors('delete x;')).toMatchObject({ offset: 0 });
    });

    it('rejects super outside a method', () => {
      expect(errors('super.save();')).not.toBeNull();
    });

    it('reads a bare-expression <resource> body as the compiler does', () => {
      expect(errors("fetch('/api').then((r) => r.json())", 'resource')).toBeNull();
      expect(errors('{ a: 1 }', 'resource')).toBeNull();
      expect(errors('return fetch(', 'resource')).toMatchObject({ offset: 13 });
    });

    it('maps the offset past leading whitespace', () => {
      expect(errors('\n    count = ;\n')).toMatchObject({ message: 'Unexpected token', offset: 13 });
    });
  });

  describe.skipIf(!main)('with avenx-js main', () => {
    it('finds the same errors at the same places as 1.0.0-rc.1', () => {
      const text = [
        '<state count="0" />',
        '<action name="a">count = ;</action>',
        '<action name="b">with (x) {}</action>',
        '<action name="c">\r\n  // 😀\r\n  x = 010;\r\n</action>',
        '<action name="d">await save(); return;</action>',
        '<resource name="r">load(</resource>',
        '<p>{{ count }}</p>',
        '',
      ].join('\n');
      const where = (records) => records.map(({ range }) => range);
      expect(where(check(text, main))).toEqual(where(check(text, bundled)));
      expect(check(text, main)).toHaveLength(4);
    });
  });
});

describe('ActionSyntaxCheck', () => {
  const text = '<action name="a">x = ;</action>\n<action name="b">ok();</action>\n';
  const bodies = actionBodies(computeRegions(text, 'component', bundled.markup));

  it('parses a body once while its text stays the same', () => {
    const parser = { ...bundled.parser, parse: vi.fn(bundled.parser.parse) };
    const cache = new ActionSyntaxCheck();
    cache.check({ parser, filePath: FILE, text, bodies });
    cache.check({ parser, filePath: FILE, text, bodies });
    expect(parser.parse).toHaveBeenCalledTimes(2);

    cache.forget(FILE);
    cache.check({ parser, filePath: FILE, text, bodies });
    expect(parser.parse).toHaveBeenCalledTimes(4);
  });

  it('skips a body the compiler already reports an error in', () => {
    const compilerError = { file: FILE, code: 'AVX_C99', severity: 'error', message: 'x', line: 1, column: 19 };
    expect(check(text, bundled, [compilerError])).toEqual([]);
    // Elsewhere, a warning, or another file: still reported.
    for (const other of [
      { ...compilerError, column: 50 },
      { ...compilerError, severity: 'warning' },
      { ...compilerError, file: resolve('/project/src/other.component.js') },
    ]) {
      expect(check(text, bundled, [other])).toHaveLength(1);
    }
  });

  it('skips an <action> without a name, which the compiler skips', () => {
    expect(check('<action>x = ;</action>\n')).toEqual([]);
  });
});
