import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundledAvenxCore, loadMarkupParser } from '../../src/avenx/adapter.js';
import { detectFileKind } from '../../src/documents/fileKind.js';
import { computeRegions } from '../../src/regions/model.js';

/** The markup parser of the bundled avenx-core. */
export const parser = await loadMarkupParser(bundledAvenxCore().dir);

export const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

/**
 * @param {string} dir Below fixtures/.
 * @returns {Array<[string, string]>} [file name, text]
 */
export function fixtures(dir) {
  return readdirSync(join(FIXTURES, dir))
    .sort()
    .map((name) => [name, readFileSync(join(FIXTURES, dir, name), 'utf8')]);
}

/**
 * @param {string} name A file name, for its kind.
 * @param {string} text
 */
export const regionsOf = (name, text) => computeRegions(text, detectFileKind(`file:///${name}`), parser);

/**
 * One line per region, nested ones indented: type, kind, flags, range and text.
 * @param {import('../../src/regions/model.js').RegionMap} map
 * @returns {string}
 */
export function describeRegions(map) {
  const line = (r, indent) => {
    const label = [r.type, r.kind && `(${r.kind})`, r.unterminated && '[unterminated]'].filter(Boolean).join(' ');
    const context = r.attribute
      ? ` @ <${r.element.name} ${r.attribute.name}>`
      : r.element && indent
        ? ` @ <${r.element.name}>`
        : '';
    return `${indent}${label} ${r.start}-${r.end}${context} ${JSON.stringify(map.text.slice(r.start, r.end))}`;
  };
  return `\n${map.regions.flatMap((r) => [line(r, ''), ...r.children.map((c) => line(c, '  '))]).join('\n')}\n`;
}

/**
 * Checks the structural invariants every region map keeps, whatever the input.
 * @param {import('../../src/regions/model.js').RegionMap} map
 * @returns {string[]} Violations.
 */
export function invariantViolations(map) {
  const problems = [];
  const { regions, text } = map;
  if (regions.length === 0) problems.push('no regions');
  if (regions[0]?.start !== 0) problems.push('does not start at 0');
  if (regions.at(-1)?.end !== text.length) problems.push('does not end at the end of the text');
  regions.forEach((r, i) => {
    if (r.end < r.start) problems.push(`region ${i} has a negative length`);
    if (i > 0 && regions[i - 1].end !== r.start) problems.push(`gap or overlap before region ${i}`);
    let previous = -1;
    for (const c of r.children) {
      if (c.start < r.start || c.end > r.end) problems.push(`child ${c.start}-${c.end} outside region ${i}`);
      if (c.end < c.start) problems.push(`child ${c.start}-${c.end} has a negative length`);
      if (c.start < previous) problems.push(`children of region ${i} overlap or are unsorted`);
      previous = c.end;
    }
  });
  return problems;
}
