/**
 * Puts the cross-file findings of a unit check where they belong.
 *
 * avenx-core reports them per component, with no or a template-relative
 * position (1.0.0-rc.1 even names the stylesheet for a block the template
 * uses). The codes are upstream's; only the place is the server's:
 * - AVX_W49 (block used, not declared): each `@css name` / `<@css name />` in the template;
 * - AVX_W46 (component tag that resolves to nothing): each such tag;
 * - AVX_W55 (blocks declared, never used): one hint per block in the
 *   stylesheet, covering the whole block and tagged unnecessary;
 * - AVX_W58 (unresolved `@def` token): each `@name` in the stylesheet. Upstream
 *   names the stylesheet relative to its working directory and counts lines
 *   in the CSS after substitution.
 */
import { defUses } from '../styles/defs.js';

/**
 * @typedef {import('../avenx/check.js').CheckRecord & {
 *   severity: 'error' | 'warning' | 'hint',
 *   tags?: Array<'unnecessary'>,
 * }} PlacedRecord
 */

/**
 * @param {import('../avenx/check.js').CheckRecord[]} records Of one unit check.
 * @param {object} unit
 * @param {Readonly<Record<string, string>>} unit.codes `AvenxErrorCodes` of the avenx-core used.
 * @param {ReadonlySet<string>} [unit.builtins] Built-in component tags, never unresolved.
 * @param {string} unit.jsPath
 * @param {string} unit.cssPath
 * @param {string | null} unit.jsText
 * @param {string | null} unit.cssText Null when there is no stylesheet.
 * @returns {PlacedRecord[]}
 */
export function placeUnitRecords(records, { codes, builtins = new Set(), jsPath, cssPath, jsText, cssText }) {
  const unknownBlock = codes.COMPILER_UNKNOWN_STYLE_BLOCK;
  const unusedBlock = codes.COMPILER_UNUSED_STYLE_BLOCK;
  const unresolved = codes.COMPILER_UNRESOLVED_COMPONENT_REFERENCE;
  const unresolvedDef = codes.COMPILER_UNRESOLVED_DEF_REFERENCE;
  const seen = new Map();
  // The n-th report about a name is about its n-th use.
  const nth = (key) => {
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n;
  };

  return records.flatMap((record) => {
    if (unknownBlock && record.code === unknownBlock) {
      const name = /Style block "([\w-]+)"/.exec(record.message)?.[1];
      const uses = name && jsText !== null ? styleBlockUses(jsText, name) : [];
      return [atUse(record, jsPath, jsText, uses[nth(`css:${name}`)], name?.length)];
    }
    if (unresolved && record.code === unresolved) {
      const name = /"<([^">\s]+)>"/.exec(record.message)?.[1];
      if (builtins.has(name)) {
        return [];
      }
      const uses = name && jsText !== null ? tagUses(jsText, name) : [];
      return [atUse(record, jsPath, jsText, uses[nth(`tag:${name}`)], name?.length)];
    }
    if (unresolvedDef && record.code === unresolvedDef && cssText !== null) {
      const name = /"@([\w-]+)"/.exec(record.message)?.[1];
      const uses = name ? defUses(cssText, [{ start: 0, end: cssText.length }]).filter((use) => use.name === name) : [];
      const use = uses[nth(`def:${name}`)];
      return [atUse(record, cssPath, cssText, use?.at, use ? name.length + 1 : undefined)];
    }
    if (unusedBlock && record.code === unusedBlock && cssText !== null) {
      return unusedBlocks(record, cssPath, cssText);
    }
    return [record];
  });
}

/**
 * @param {import('../avenx/check.js').CheckRecord} record
 * @param {string} jsPath
 * @param {string | null} jsText
 * @param {number | undefined} offset Where the name starts, if found.
 * @param {number | undefined} length
 * @returns {PlacedRecord}
 */
function atUse(record, jsPath, jsText, offset, length) {
  if (offset === undefined || jsText === null) {
    // Not found: keep avenx-core's position, but in the template's file.
    return { ...record, file: jsPath };
  }
  const { line, column } = positionOf(jsText, offset);
  // The frame and an end belong to avenx-core's position, not this one.
  const placed = { ...record, file: jsPath, line, column, length };
  delete placed.frame;
  delete placed.endLine;
  delete placed.endColumn;
  return placed;
}

/**
 * One hint per unused block, on the whole block in the stylesheet.
 * @param {import('../avenx/check.js').CheckRecord} record
 * @param {string} cssPath
 * @param {string} cssText
 * @returns {PlacedRecord[]}
 */
function unusedBlocks(record, cssPath, cssText) {
  // `Style block(s) "a", "b" in x.component.css are declared but …`
  const head = record.message.split(/ in | are declared/)[0];
  const names = [...head.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const blocks = declaredBlocks(cssText);
  const placed = [];
  for (const name of names) {
    const block = blocks.get(name);
    if (!block) {
      continue;
    }
    const start = positionOf(cssText, block.start);
    const end = positionOf(cssText, block.end);
    placed.push({
      file: cssPath,
      code: record.code,
      origin: record.origin,
      severity: record.severity === 'error' ? 'error' : 'hint',
      tags: ['unnecessary'],
      message: `Style block "${name}" is declared but no element in the template names it, so none of its rules are emitted.`,
      line: start.line,
      column: start.column,
      endLine: end.line,
      endColumn: end.column,
    });
  }
  // Blocks that could not be found keep avenx-core's summary, in the stylesheet.
  return placed.length === names.length && names.length > 0 ? placed : [...placed, { ...record, file: cssPath }];
}

/**
 * Offsets of the block name in each `@css name` (attribute) and
 * `<@css name />` (element) use.
 * @param {string} text
 * @param {string} name
 * @returns {number[]}
 */
export function styleBlockUses(text, name) {
  const uses = [];
  for (const match of text.matchAll(/@css\s+([\w-]+)/g)) {
    if (match[1] === name) {
      uses.push(match.index + match[0].length - name.length);
    }
  }
  return uses;
}

/**
 * Offsets of the tag name in each opening `<Name`.
 * @param {string} text
 * @param {string} name
 * @returns {number[]}
 */
export function tagUses(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...text.matchAll(new RegExp(`<(${escaped})(?=[\\s/>])`, 'g'))].map((match) => match.index + 1);
}

/**
 * The named blocks of the `<@css>` sections of a stylesheet. `<@global>`
 * sections declare no blocks.
 * @param {string} css
 * @returns {Map<string, { start: number, end: number }>} Name → offsets of the name and after the closing `}`.
 */
export function declaredBlocks(css) {
  const blocks = new Map();
  for (const section of css.matchAll(/<@css\b[^>]*>([\s\S]*?)<\/\s*@css\s*>/g)) {
    const bodyStart = section.index + section[0].indexOf('>') + 1;
    const body = section[1];
    let depth = 0;
    let i = 0;
    while (i < body.length) {
      const char = body[i];
      if (char === '/' && body[i + 1] === '*') {
        const close = body.indexOf('*/', i + 2);
        i = close === -1 ? body.length : close + 2;
        continue;
      }
      if (char === '}') {
        depth = Math.max(0, depth - 1);
      } else if (char === '{') {
        depth++;
      } else if (depth === 0) {
        const match = /^([\w-]+)\s*\{/.exec(body.slice(i));
        if (match && (i === 0 || /[\s};]/.test(body[i - 1]))) {
          const open = i + match[0].length - 1;
          const close = matchingBrace(body, open);
          if (!blocks.has(match[1])) {
            blocks.set(match[1], { start: bodyStart + i, end: bodyStart + close + 1 });
          }
          i = close + 1;
          continue;
        }
      }
      i++;
    }
  }
  return blocks;
}

/**
 * @param {string} text
 * @param {number} open Offset of a `{`.
 * @returns {number} Offset of its `}`, or the last offset when unclosed.
 */
function matchingBrace(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') {
      depth++;
    } else if (text[i] === '}' && --depth === 0) {
      return i;
    }
  }
  return text.length - 1;
}

/**
 * 1-based line and column (UTF-16 code units) of an offset.
 * @param {string} text
 * @param {number} offset
 * @returns {{ line: number, column: number }}
 */
export function positionOf(text, offset) {
  const before = text.slice(0, offset);
  const lineStart = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) + 1;
  return { line: before.split(/\r\n|\r|\n/).length, column: offset - lineStart + 1 };
}
