import { describe, expect, it } from 'vitest';
import { computeLinkedEditing, WORD_PATTERN } from '../../src/features/linkedEditing.js';
import { regionsOf } from '../regions/helpers.js';

/** Linked editing at the `|` in `marked` (removed from the text). */
function linked(marked, name = 'card.component.js') {
  const offset = marked.indexOf('|');
  const text = marked.slice(0, offset) + marked.slice(offset + 1);
  const map = regionsOf(name, text);
  const result = computeLinkedEditing(text, offset, map);
  if (!result) {
    return null;
  }
  return {
    open: text.slice(result.open.start, result.open.end),
    close: text.slice(result.close.start, result.close.end),
    openRange: result.open,
    closeRange: result.close,
  };
}

describe('computeLinkedEditing', () => {
  it('links the open and close names of an HTML element', () => {
    expect(linked('<user-|card>x</user-card>')).toEqual({
      open: 'user-card',
      close: 'user-card',
      openRange: { start: 1, end: 10 },
      closeRange: { start: 14, end: 23 },
    });
    expect(linked('<user-card>x</user-|card>')).toMatchObject({
      open: 'user-card',
      close: 'user-card',
    });
  });

  it('links nested elements of the same name to their own partners', () => {
    // Outer open → outer close.
    expect(linked('|<div><div></div></div>')).toBeNull(); // on `<`
    expect(linked('<|div><div></div></div>')).toMatchObject({
      openRange: { start: 1, end: 4 },
      closeRange: { start: 18, end: 21 },
    });
    // Inner open → inner close.
    expect(linked('<div><|div></div></div>')).toMatchObject({
      openRange: { start: 6, end: 9 },
      closeRange: { start: 12, end: 15 },
    });
    expect(linked('<div><div></|div></div>')).toMatchObject({
      openRange: { start: 6, end: 9 },
      closeRange: { start: 12, end: 15 },
    });
    expect(linked('<div><div></div></|div>')).toMatchObject({
      openRange: { start: 1, end: 4 },
      closeRange: { start: 18, end: 21 },
    });
  });

  it('links <@for> / </@for> and declaration tags with a body', () => {
    expect(linked('<@f|or item in items>{{ item }}</@for>')).toMatchObject({
      open: '@for',
      close: '@for',
    });
    expect(linked('<@for item in items>{{ item }}</@fo|r>')).toMatchObject({
      open: '@for',
      close: '@for',
    });
    expect(linked('<acti|on name="a">x</action>')).toMatchObject({
      open: 'action',
      close: 'action',
    });
    expect(linked('<action name="a">x</acti|on>')).toMatchObject({
      open: 'action',
      close: 'action',
    });
  });

  it('accepts HTML close tags that differ only in case', () => {
    expect(linked('<Di|v>x</div>')).toMatchObject({ open: 'Div', close: 'div' });
  });

  it('returns null for void, self-closing and unterminated tags', () => {
    expect(linked('<im|g src="x.png">')).toBeNull();
    expect(linked('<user-|card />')).toBeNull();
    expect(linked('<state cou|nt="0" />')).toBeNull();
    expect(linked('<di|v>no close')).toBeNull();
  });

  it('returns null when the cursor is not on a tag name', () => {
    expect(linked('<div cla|ss="a">x</div>')).toBeNull();
    expect(linked('<div>he|llo</div>')).toBeNull();
    expect(linked('<div>{{ co|unt }}</div>')).toBeNull();
    expect(linked('|<div>x</div>')).toBeNull();
    expect(linked('<div>|x</div>')).toBeNull();
    expect(linked('<div|>x</div>')).toMatchObject({ open: 'div', close: 'div' }); // caret at end of name
  });

  it('exposes a wordPattern that rejects spaces', () => {
    expect(new RegExp(`^${WORD_PATTERN}$`).test('user-card')).toBe(true);
    expect(new RegExp(`^${WORD_PATTERN}$`).test('@for')).toBe(true);
    expect(new RegExp(`^${WORD_PATTERN}$`).test('user card')).toBe(false);
  });
});
