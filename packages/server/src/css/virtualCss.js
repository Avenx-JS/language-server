/**
 * Virtual CSS documents: the CSS of an Avenx file in a text the CSS language
 * service can read, with the same length and the same lines as the file.
 *
 * Everything that is not CSS is replaced by spaces (line breaks stay), so an
 * offset in the virtual text is the same offset in the file and no mapping
 * table is needed.
 *
 * - Stylesheet (`.component.css` / `.page.css`): the bodies of the `<@css>`
 *   and `<@global>` sections. Avenx block selectors (`container {`) are
 *   type selectors and stay. The `@def` declarations avenx-core reads are
 *   blanked; a token reference `@primary` becomes `_primary`, an identifier
 *   of the same length, so the parser reads a value there. These ranges are
 *   `masked`: a CSS diagnostic that touches one is dropped.
 * - Component or page: each static `style="…"` attribute becomes
 *   `x{…}` in place of `="…"`: the `="` before the value is `x{`, the
 *   closing quote `}`. Values with `{{ }}` are left out.
 */
import { declaredDefs, defUses, styleBodies } from '../styles/defs.js';

/**
 * @typedef {object} VirtualCss
 * @property {string} text Same length and lines as the file.
 * @property {ReadonlyArray<{ start: number, end: number }>} ranges Where CSS is written: section
 *   bodies or attribute values. Offsets outside them are not CSS.
 * @property {ReadonlyArray<{ start: number, end: number }>} masked Token references (`@name`):
 *   rewritten, so CSS diagnostics there are not about what the user wrote.
 */

/** @param {string} text */
const blank = (text) => text.replace(/[^\r\n]/g, ' ');

/**
 * The CSS of a stylesheet.
 * @param {import('../regions/model.js').RegionMap} map
 * @returns {VirtualCss}
 */
export function stylesheetCss(map) {
  const { text } = map;
  const bodies = styleBodies(map);
  // By UTF-16 code unit (`split('')`), so offsets stay those of the file.
  const out = blank(text).split('');
  for (const body of bodies) {
    for (let i = body.start; i < body.end; i++) out[i] = text[i];
  }
  const masked = [];
  for (const use of defUses(text, bodies)) {
    out[use.at] = '_';
    masked.push({ start: use.at, end: use.end });
  }
  for (const def of declaredDefs(text)) {
    for (let i = def.at; i < def.stop; i++) {
      if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' ';
    }
  }
  return { text: out.join(''), ranges: bodies, masked };
}

/**
 * The static `style` attributes of a component's or page's template.
 * @param {import('../regions/model.js').RegionMap} map
 * @returns {Array<{ start: number, end: number }>} The value ranges.
 */
export function styleAttributes(map) {
  const { text } = map;
  const values = [];
  for (const element of map.elements) {
    if (element.declaration || element.directive) {
      continue;
    }
    for (const attribute of element.attributes) {
      const { valueStart, valueEnd } = attribute;
      if (
        attribute.name.toLowerCase() !== 'style' ||
        valueStart === -1 ||
        valueStart - 2 < attribute.nameEnd ||
        valueEnd >= attribute.end ||
        !/["']/.test(text[valueEnd] ?? '') ||
        text.slice(valueStart, valueEnd).includes('{{')
      ) {
        continue; // no value, unquoted, or dynamic
      }
      values.push({ start: valueStart, end: valueEnd });
    }
  }
  return values;
}

/**
 * The CSS of a component's or page's `style` attributes.
 * @param {import('../regions/model.js').RegionMap} map
 * @returns {VirtualCss}
 */
export function templateCss(map) {
  const { text } = map;
  const ranges = styleAttributes(map);
  const out = blank(text).split('');
  for (const { start, end } of ranges) {
    out[start - 2] = 'x';
    out[start - 1] = '{';
    for (let i = start; i < end; i++) out[i] = text[i];
    out[end] = '}';
  }
  return { text: out.join(''), ranges, masked: [] };
}

/**
 * @param {VirtualCss} css
 * @param {number} offset
 * @returns {boolean} Whether the offset is in CSS (a range's end included).
 */
export function inCss(css, offset) {
  return css.ranges.some((range) => range.start <= offset && offset <= range.end);
}
