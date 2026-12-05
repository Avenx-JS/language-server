// The cursor marker of the protocol-test helpers.
import { describe, expect, it } from 'vitest';
import { cursorIn, parseCursor } from './project.js';

describe('parseCursor', () => {
  it('removes the marker and returns its position', () => {
    expect(parseCursor('<div>\n  <p>{{ co|unt }}</p>')).toEqual({
      text: '<div>\n  <p>{{ count }}</p>',
      offset: 16,
      position: { line: 1, character: 10 },
    });
  });

  it('counts UTF-16 code units, as LSP positions do', () => {
    expect(parseCursor('😀|').position).toEqual({ line: 0, character: 2 });
  });

  it('wants exactly one marker', () => {
    expect(() => parseCursor('none')).toThrow(/No cursor marker/);
    expect(() => parseCursor('a|b|c')).toThrow(/More than one/);
  });
});

describe('cursorIn', () => {
  const TEXT = '<state count="0" />\n<p>{{ count }}</p>\n';

  it('places the cursor where the snippet is in the file', () => {
    expect(cursorIn(TEXT, '{{ cou|nt }}')).toEqual({ line: 1, character: 9 });
  });

  it('wants a snippet that occurs exactly once', () => {
    expect(() => cursorIn(TEXT, '{{ total| }}', 'x.component.js')).toThrow(/is not in x.component.js/);
    expect(() => cursorIn(TEXT, 'cou|nt')).toThrow(/more than once/);
  });
});
