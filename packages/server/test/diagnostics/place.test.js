import { describe, expect, it } from 'vitest';
import { declaredBlocks, placeUnitRecords, styleBlockUses, tagUses } from '../../src/diagnostics/place.js';

const CODES = {
  COMPILER_UNKNOWN_STYLE_BLOCK: 'AVX_W49',
  COMPILER_UNUSED_STYLE_BLOCK: 'AVX_W55',
  COMPILER_UNRESOLVED_COMPONENT_REFERENCE: 'AVX_W46',
};
const JS = '/p/src/components/card.component.js';
const CSS = '/p/src/components/card.component.css';
const JS_TEXT = [
  '<state a="1" />',
  '<div @css known>',
  '  <p @css missing>{{ a }}</p>',
  '  <span>x</span>',
  '  <@css missing />',
  '  <Foo />',
  '  <VirtualList></VirtualList>',
  '</div>',
  '',
].join('\n');
const CSS_TEXT = [
  '<@global>',
  '  @def brand red;',
  '  orphan { color: red; }',
  '</@global>',
  '<@css>',
  '  known { color: red; }',
  '  /* unused1 { } */',
  '  unused1 { color: blue; }',
  '  unused2 {',
  '    color: green;',
  '    &:hover { color: red; }',
  '  }',
  '</@css>',
  '',
].join('\n');

const place = (records, extra = {}) =>
  placeUnitRecords(records, { codes: CODES, jsPath: JS, cssPath: CSS, jsText: JS_TEXT, cssText: CSS_TEXT, ...extra });

const unknown = (fields = {}) => ({
  origin: 'unit',
  code: 'AVX_W49',
  severity: 'warning',
  message: 'Style block "missing" used in <Card> is not declared in its stylesheet (card.component.css).',
  ...fields,
});

describe('placeUnitRecords', () => {
  it('puts each unknown block on its use in the template, also when avenx-core names the stylesheet', () => {
    const placed = place([unknown({ file: CSS }), unknown({ file: JS, line: 2, column: 3, frame: 'x' })]);
    expect(placed).toEqual([
      expect.objectContaining({ file: JS, line: 3, column: 11, length: 7 }),
      expect.objectContaining({ file: JS, line: 5, column: 9, length: 7 }),
    ]);
    expect(placed[1].frame).toBeUndefined();
  });

  it('keeps the position when the use cannot be found', () => {
    expect(place([unknown({ file: CSS, message: 'Style block "nowhere" used in <Card> …', line: 4 })])).toEqual([
      expect.objectContaining({ file: JS, line: 4 }),
    ]);
  });

  it('puts an unresolved component on its tag and drops built-ins', () => {
    const record = (name) => ({
      origin: 'unit',
      code: 'AVX_W46',
      severity: 'warning',
      file: JS,
      message: `Component "<${name}>" referenced in template of card.component.js does not resolve to a registered component.`,
    });
    expect(place([record('Foo'), record('VirtualList')], { builtins: new Set(['VirtualList']) })).toEqual([
      expect.objectContaining({ code: 'AVX_W46', line: 6, column: 4, length: 3 }),
    ]);
  });

  it('splits unused blocks into one greyed-out hint per block in the stylesheet', () => {
    const placed = place([
      {
        origin: 'unit',
        code: 'AVX_W55',
        severity: 'warning',
        file: CSS,
        message:
          'Style block(s) "unused1", "unused2" in card.component.css are declared but no element in <Card> names them.',
      },
    ]);
    expect(placed).toEqual([
      expect.objectContaining({
        file: CSS,
        code: 'AVX_W55',
        severity: 'hint',
        tags: ['unnecessary'],
        line: 8,
        column: 3,
        endLine: 8,
        endColumn: 27,
      }),
      expect.objectContaining({ line: 9, column: 3, endLine: 12, endColumn: 4, severity: 'hint' }),
    ]);
    expect(placed[0].message).toMatch(/^Style block "unused1" is declared but/);
  });

  it('keeps an unused-blocks error an error, and the summary for blocks it cannot find', () => {
    const record = {
      origin: 'unit',
      code: 'AVX_W55',
      severity: 'error',
      file: CSS,
      message: 'Style block(s) "unused1", "ghost" in card.component.css are declared but …',
    };
    const placed = place([record]);
    expect(placed.map((r) => [r.severity, r.line])).toEqual([
      ['error', 8],
      ['error', undefined],
    ]);
    expect(placed[1].message).toBe(record.message);
  });

  it('passes other records through', () => {
    const other = { origin: 'unit', code: 'AVX_W03', severity: 'warning', file: JS, message: 'x', line: 1 };
    expect(place([other])).toEqual([other]);
  });
});

describe('source scanning', () => {
  it('finds the block names of @css uses', () => {
    expect(styleBlockUses(JS_TEXT, 'known')).toEqual([JS_TEXT.indexOf('known')]);
    expect(styleBlockUses(JS_TEXT, 'missing')).toHaveLength(2);
    expect(styleBlockUses(JS_TEXT, 'miss')).toEqual([]);
  });

  it('finds opening tags only', () => {
    expect(tagUses('<Foo/><Foobar></Foo><Foo a="1">', 'Foo')).toEqual([1, 21]);
  });

  it('reads the blocks of <@css> sections, not <@global>', () => {
    expect([...declaredBlocks(CSS_TEXT).keys()]).toEqual(['known', 'unused1', 'unused2']);
    expect(declaredBlocks('<@css>\n  a { b { } }\n  c {}\n</ @css>')).toEqual(
      new Map([
        ['a', { start: 9, end: 20 }],
        ['c', { start: 23, end: 27 }],
      ]),
    );
  });
});
