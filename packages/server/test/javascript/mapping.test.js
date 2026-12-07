import { describe, expect, it } from 'vitest';
import { OffsetMap } from '../../src/javascript/mapping.js';

// source:    0         1         2
//            0123456789012345678901234
const SOURCE = '<p>{{ count  }}</p><x a="b">';
// Spans written to the generated file in another order than the source:
// ` count  ` (source 5..13) at 30, `b` (source 25) at 10, and an empty span at source 2.
const map = new OffsetMap(
  [
    { sourceStart: 5, generatedStart: 30, length: 8 },
    { sourceStart: 25, generatedStart: 10, length: 1 },
    { sourceStart: 2, generatedStart: 50, length: 0 },
  ],
  SOURCE,
);

describe('OffsetMap', () => {
  it('maps a copied offset both ways', () => {
    expect(map.toGenerated(6)).toBe(31);
    expect(map.toSource(31)).toBe(6);
    expect(map.toGenerated(25)).toBe(10);
    expect(map.toSource(10)).toBe(25);
  });

  it('includes the end of a span, so the cursor after the last character maps', () => {
    expect(map.toGenerated(13)).toBe(38);
    expect(map.toSource(38)).toBe(13);
  });

  it('maps an empty span at its place', () => {
    expect(map.toGenerated(2)).toBe(50);
    expect(map.toSource(50)).toBe(2);
  });

  it('maps nothing outside the copied spans', () => {
    expect(map.toGenerated(0)).toBeNull();
    expect(map.toGenerated(20)).toBeNull();
    expect(map.toSource(5)).toBeNull();
    expect(map.toSource(39)).toBeNull();
    expect(map.toSource(Number.NaN)).toBeNull();
    expect(new OffsetMap([]).toGenerated(0)).toBeNull();
  });

  it('maps frame code to the end of the span before it, without trailing whitespace', () => {
    // After ` count  ` (generated 30..38) comes frame code.
    expect(map.toSourceNear(45)).toBe(11);
    expect(map.toSourceNear(31)).toBe(6);
    expect(map.toSourceNear(5)).toBeNull();
  });

  it('clips a range that leaves its span to the end of that span', () => {
    expect(map.toSourceRange(31, 33)).toEqual({ start: 6, end: 8 });
    expect(map.toSourceRange(31, 60)).toEqual({ start: 6, end: 13 });
    expect(map.toSourceRange(10, 35)).toEqual({ start: 25, end: 26 });
  });

  it('gives an empty range at the nearest span for a range starting in frame code', () => {
    expect(map.toSourceRange(40, 45)).toEqual({ start: 11, end: 11 });
    expect(map.toSourceRange(0, 3)).toBeNull();
  });
});
