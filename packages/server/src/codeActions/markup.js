/**
 * Text helpers for edits to Avenx markup: where to put an attribute or a
 * declaration, and how to remove a tag with its line.
 */

/**
 * @param {string} text
 * @param {number} offset
 * @returns {number} Where the line of `offset` starts.
 */
export function lineStartOf(text, offset) {
  return text.lastIndexOf('\n', offset - 1) + 1;
}

/**
 * @param {string} text
 * @param {number} offset
 * @returns {string} The whitespace the line of `offset` starts with.
 */
export function indentOf(text, offset) {
  const start = lineStartOf(text, offset);
  return /^[ \t]*/.exec(text.slice(start))[0];
}

/**
 * Where to add attributes to an element, and the text that adds them: on
 * their own lines when the element has its attributes on lines of their own,
 * else after the last one.
 * @param {string} text
 * @param {import('../regions/model.js').Element} element
 * @param {string[]} attributes As written, e.g. `alt=""`.
 * @returns {{ offset: number, text: string }}
 */
export function attributeInsertion(text, element, attributes) {
  const last = element.attributes.at(-1);
  if (!last) {
    return { offset: element.start + 1 + element.name.length, text: ` ${attributes.join(' ')}` };
  }
  const ownLines = text.slice(element.start, last.start).includes('\n');
  if (ownLines) {
    const indent = indentOf(text, last.start);
    return { offset: last.end, text: attributes.map((attribute) => `\n${indent}${attribute}`).join('') };
  }
  return { offset: last.end, text: ` ${attributes.join(' ')}` };
}

/**
 * `[start, end)` grown to whole lines when nothing else is on them, so
 * removing it leaves no blank line.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {[number, number]}
 */
export function withLine(text, start, end) {
  const lineStart = lineStartOf(text, start);
  const newline = text.indexOf('\n', end);
  const lineEnd = newline === -1 ? text.length : newline + 1;
  if (text.slice(lineStart, start).trim() === '' && text.slice(end, lineEnd).trim() === '') {
    return [lineStart, lineEnd];
  }
  return [start, end];
}

/**
 * Where a new declaration goes: after the last declaration of one of `kinds`
 * (any declaration when none of those is there), else at the top.
 * @param {import('../regions/model.js').RegionMap} map
 * @param {ReadonlyArray<string>} [kinds] Declaration kinds (`state`, `computed`, …).
 * @returns {{ offset: number, before: string, after: string }} Text to put around the new declaration.
 */
export function declarationSlot(map, kinds = []) {
  const declarations = map.regions.filter((region) => region.type === 'declaration' && region.kind !== 'import');
  const preferred = declarations.filter((region) => kinds.includes(region.kind));
  const last = (preferred.length ? preferred : declarations).at(-1);
  if (!last) {
    return { offset: 0, before: '', after: '\n\n' };
  }
  return { offset: last.end, before: '\n', after: '' };
}

/**
 * @param {string} value
 * @returns {string | null} The value as a quoted attribute value, or null when it has both quotes.
 */
export function quoted(value) {
  if (!value.includes('"')) {
    return `"${value}"`;
  }
  return value.includes("'") ? null : `'${value}'`;
}
