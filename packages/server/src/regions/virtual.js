/**
 * Virtual JavaScript documents for `actionBody` and `expression` regions.
 *
 * The region's source text is copied verbatim into a small frame that makes it
 * parse as JavaScript on its own:
 *
 * - action / resource body: `(async function (...args) {⏎ BODY ⏎});`
 * - event handler (`@click`): `(async function (event) {⏎ BODY ⏎});`
 * - `<@for item in items key="item.id">`: `for (const item of (items)) {⏎(item.id⏎);⏎}`
 * - any other expression: `(⏎ EXPR ⏎);`
 *
 * Only the copied spans are mapped; the frame maps to nothing. Within a span
 * the mapping is the identity shifted by a constant, so it is exact both ways.
 * The frame says nothing about scope (state, props, `this`); the completion
 * and JavaScript features (#11, #20) add declarations in front as they need.
 */

/**
 * @typedef {object} Segment A span copied from the source.
 * @property {number} generatedStart Offset in the virtual text.
 * @property {number} sourceStart Offset in the source text.
 * @property {number} length In UTF-16 code units, the same in both texts.
 */

/** A JavaScript text made from one region, with its offset mapping. */
export class VirtualDocument {
  /**
   * @param {string} text The JavaScript text.
   * @param {Segment[]} segments
   */
  constructor(text, segments) {
    this.text = text;
    this.languageId = 'javascript';
    /** @type {ReadonlyArray<Segment>} */
    this.segments = Object.freeze(segments.map((s) => Object.freeze(s)));
    Object.freeze(this);
  }

  /**
   * The source offset of a virtual offset. The end of a span maps too, so a
   * cursor right after the last copied character has a source position.
   * @param {number} offset
   * @returns {number | null} Null inside the frame.
   */
  toSource(offset) {
    for (const s of this.segments) {
      if (offset >= s.generatedStart && offset <= s.generatedStart + s.length) {
        return s.sourceStart + offset - s.generatedStart;
      }
    }
    return null;
  }

  /**
   * The virtual offset of a source offset.
   * @param {number} offset
   * @returns {number | null} Null when the source offset was not copied.
   */
  toGenerated(offset) {
    for (const s of this.segments) {
      if (offset >= s.sourceStart && offset <= s.sourceStart + s.length) {
        return s.generatedStart + offset - s.sourceStart;
      }
    }
    return null;
  }
}

/**
 * Builds a generated text from frame code and spans copied verbatim from a
 * source text, recording a {@link Segment} for every copy. Used for the
 * per-region documents here and the per-component file of
 * `javascript/virtualFile.js`.
 */
export class CodeBuilder {
  /** @param {string} source The text spans are copied from. */
  constructor(source) {
    this.source = source;
    this.text = '';
    /** @type {Segment[]} In generated order. */
    this.segments = [];
  }

  /**
   * Adds frame code: text of the generated file only, mapped to nothing.
   * @param {string} frame
   * @returns {this}
   */
  append(frame) {
    this.text += frame;
    return this;
  }

  /**
   * Copies `source[start, end)` verbatim and records where it went. Offsets
   * outside the source are clamped; an empty span is still recorded, so a
   * position in an empty `{{ }}` maps.
   * @param {number} start
   * @param {number} end
   * @returns {this}
   */
  copy(start, end) {
    const from = Math.max(0, Math.min(start, this.source.length));
    const to = Math.max(from, Math.min(end, this.source.length));
    this.segments.push({ generatedStart: this.text.length, sourceStart: from, length: to - from });
    this.text += this.source.slice(from, to);
    return this;
  }

  /** @returns {VirtualDocument} */
  build() {
    return new VirtualDocument(this.text, this.segments);
  }
}

/**
 * @param {string} source The document text.
 * @param {import('./model.js').Region} region
 * @returns {VirtualDocument | null} Null for a region that is not JavaScript.
 */
export function createVirtualDocument(source, region) {
  const b = new CodeBuilder(source);
  if (region.type === 'actionBody') {
    return b.append('(async function (...args) {\n').copy(region.start, region.end).append('\n});\n').build();
  }
  if (region.type !== 'expression') {
    return null;
  }
  if (region.kind === 'event') {
    return b.append('(async function (event) {\n').copy(region.start, region.end).append('\n});\n').build();
  }
  if (region.kind === 'forHeader') {
    const loop = readForHeader(source, region.start, region.end);
    if (loop) {
      b.append('for (const ');
      if (loop.item) b.copy(loop.item.start, loop.item.end);
      else b.append('item');
      b.append(' of (').copy(loop.list.start, loop.list.end).append(')) {\n');
      if (loop.key) b.append('(').copy(loop.key.start, loop.key.end).append('\n);\n');
      return b.append('}\n').build();
    }
  }
  return b.append('(\n').copy(region.start, region.end).append('\n);\n').build();
}

/**
 * @typedef {{ start: number, end: number }} Span
 */

/**
 * Splits a `<@for>` header into the bound name, the list and the key.
 * Both spellings: `item in items key="item.id"` (also `of`, also wrapped in
 * parentheses) and `item="item" in="items" key="item.id"`.
 * @param {string} source
 * @param {number} start
 * @param {number} end
 * @returns {{ item: Span | null, list: Span, key: Span | null } | null} Null when it has no list.
 */
export function readForHeader(source, start, end) {
  const listAttribute = attributeValue(source, start, end, 'in');
  if (listAttribute) {
    return {
      item: attributeValue(source, start, end, 'item'),
      list: listAttribute,
      key: attributeValue(source, start, end, 'key'),
    };
  }

  let from = start;
  let to = end;
  while (from < to && /\s/.test(source[from])) from++;
  while (to > from && /\s/.test(source[to - 1])) to--;
  if (source[from] === '(') {
    const close = closingParen(source, from, to);
    if (close === to - 1) {
      from++;
      to--;
    } else if (close === -1) {
      from++; // `(item in ite` while typing
    }
  }
  const keyword = topLevelWord(source, from, to, ['in', 'of']);
  if (keyword === -1) {
    return null;
  }
  const keyAt = topLevelWord(source, keyword + 2, to, ['key']);
  const key = keyAt === -1 ? null : attributeValue(source, keyAt - 1, to, 'key');
  return {
    item: { start: from, end: keyword },
    list: { start: keyword + 2, end: key ? keyAt : to },
    key,
  };
}

/**
 * The value span of `name="…"` (or `'…'`) within `[start, end)`, the name preceded
 * by whitespace or `start`.
 * @param {string} source
 * @param {number} start
 * @param {number} end
 * @param {string} name
 * @returns {Span | null}
 */
function attributeValue(source, start, end, name) {
  const pattern = new RegExp(`(^|\\s)${name}\\s*=\\s*(["'])`, 'g');
  const slice = source.slice(start, end);
  const match = pattern.exec(slice);
  if (!match) return null;
  const valueStart = start + match.index + match[0].length;
  const quote = match[2];
  let i = valueStart;
  while (i < end && source[i] !== quote) i += source[i] === '\\' ? 2 : 1;
  return { start: valueStart, end: Math.min(i, end) };
}

/**
 * @param {string} source
 * @param {number} open Offset of a `(`.
 * @param {number} limit
 * @returns {number} Offset of the matching `)`, or -1.
 */
function closingParen(source, open, limit) {
  let depth = 0;
  for (let i = open; i < limit; i++) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(source, i, limit);
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')' && --depth === 0) {
      return i;
    }
  }
  return -1;
}

/**
 * The first of `words` standing alone (whitespace on both sides) outside
 * brackets and strings.
 * @param {string} source
 * @param {number} start
 * @param {number} end
 * @param {string[]} words
 * @returns {number} Its offset, or -1.
 */
function topLevelWord(source, start, end, words) {
  let depth = 0;
  for (let i = start; i < end; i++) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(source, i, end);
    } else if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
    } else if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && i > start && /\s/.test(source[i - 1])) {
      const word = words.find(
        (w) => source.startsWith(w, i) && i + w.length < end && /[\s=]/.test(source[i + w.length]),
      );
      if (word) return i;
    }
  }
  return -1;
}

/**
 * @param {string} source
 * @param {number} open Offset of the opening quote.
 * @param {number} limit
 * @returns {number} Offset of the closing quote, or `limit - 1`.
 */
function skipString(source, open, limit) {
  for (let i = open + 1; i < limit; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === source[open]) return i;
  }
  return limit - 1;
}
