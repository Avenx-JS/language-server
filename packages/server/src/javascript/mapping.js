/**
 * The offset map between a component and its generated JavaScript file
 * (`virtualFile.js`).
 *
 * The generated file consists of frame code and spans copied verbatim from
 * the component. Each copy is one {@link Mapping}; within it the mapping is
 * the identity shifted by a constant, so it is exact in both directions. Frame
 * code maps to nothing, except through {@link OffsetMap#toSourceNear}.
 *
 * Span ends are inclusive in both directions: the cursor right after the last
 * copied character (`{{ count| }}`) has a position on the other side.
 */

/**
 * @typedef {object} Mapping One span copied from the component.
 * @property {number} sourceStart Offset in the component.
 * @property {number} generatedStart Offset in the generated file.
 * @property {number} length In UTF-16 code units, the same on both sides.
 */

/** Looks up offsets in both directions with a binary search over the mappings. */
export class OffsetMap {
  /**
   * @param {ReadonlyArray<Mapping>} mappings In any order.
   * @param {string} [source] The component text; lets {@link OffsetMap#toSourceNear}
   *   skip the whitespace at the end of a span.
   */
  constructor(mappings, source = '') {
    /** @type {ReadonlyArray<Mapping>} By generated offset. */
    this.byGenerated = Object.freeze([...mappings].sort((a, b) => a.generatedStart - b.generatedStart));
    /** @type {ReadonlyArray<Mapping>} By source offset. */
    this.bySource = Object.freeze(
      [...mappings].sort((a, b) => a.sourceStart - b.sourceStart || a.generatedStart - b.generatedStart),
    );
    this._source = source;
    Object.freeze(this);
  }

  /**
   * The generated offset of a component offset.
   * @param {number} sourceOffset
   * @returns {number | null} Null when the offset was not copied (markup, a tag, an attribute name).
   */
  toGenerated(sourceOffset) {
    const span = this._spanAt(this.bySource, 'sourceStart', sourceOffset);
    return span && span.generatedStart + sourceOffset - span.sourceStart;
  }

  /**
   * The component offset of a generated offset.
   * @param {number} generatedOffset
   * @returns {number | null} Null inside frame code.
   */
  toSource(generatedOffset) {
    const span = this._spanAt(this.byGenerated, 'generatedStart', generatedOffset);
    return span && span.sourceStart + generatedOffset - span.generatedStart;
  }

  /**
   * Like {@link OffsetMap#toSource}, but an offset in frame code maps to the
   * end of the copied span before it (without its trailing whitespace). That
   * is where a parser that ran out of input points: `count = ` at the end of
   * an action body is reported in the frame after it.
   * @param {number} generatedOffset
   * @returns {number | null} Null only before the first copied span.
   */
  toSourceNear(generatedOffset) {
    const exact = this.toSource(generatedOffset);
    if (exact !== null) {
      return exact;
    }
    const index = lastAtOrBefore(this.byGenerated, 'generatedStart', generatedOffset);
    if (index === -1) {
      return null;
    }
    const span = this.byGenerated[index];
    let end = span.sourceStart + span.length;
    while (end > span.sourceStart && /\s/.test(this._source[end - 1] ?? '')) end--;
    return end;
  }

  /**
   * The component range of a generated range. A range that starts in one
   * span and ends in another (or in the frame) is clipped to the end of the
   * first span; one that starts in the frame is empty, at
   * {@link OffsetMap#toSourceNear} of its start.
   * @param {number} generatedStart
   * @param {number} generatedEnd
   * @returns {{ start: number, end: number } | null}
   */
  toSourceRange(generatedStart, generatedEnd) {
    const span = this._spanAt(this.byGenerated, 'generatedStart', generatedStart);
    if (!span) {
      const near = this.toSourceNear(generatedStart);
      return near === null ? null : { start: near, end: near };
    }
    const start = span.sourceStart + generatedStart - span.generatedStart;
    const last = span.generatedStart + span.length;
    const end = span.sourceStart + Math.min(Math.max(generatedEnd, generatedStart), last) - span.generatedStart;
    return { start, end };
  }

  /**
   * The span containing `offset` (ends inclusive) in a list sorted by `key`.
   * @param {ReadonlyArray<Mapping>} list
   * @param {'sourceStart' | 'generatedStart'} key
   * @param {number} offset
   * @returns {Mapping | null}
   */
  _spanAt(list, key, offset) {
    if (!Number.isFinite(offset)) {
      return null;
    }
    // Copied spans do not overlap, so only the last one starting at or before
    // `offset` can contain it; a span starting exactly here wins over one ending here.
    const span = list[lastAtOrBefore(list, key, offset)];
    return span && offset <= span[key] + span.length ? span : null;
  }
}

/**
 * @param {ReadonlyArray<Mapping>} list Sorted by `key`.
 * @param {'sourceStart' | 'generatedStart'} key
 * @param {number} offset
 * @returns {number} Index of the last span starting at or before `offset`, or -1.
 */
function lastAtOrBefore(list, key, offset) {
  let low = 0;
  let high = list.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (list[mid][key] <= offset) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}
