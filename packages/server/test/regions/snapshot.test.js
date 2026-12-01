import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bundledAvenxCore } from '../../src/avenx/adapter.js';
import { describeRegions, fixtures, invariantViolations, regionsOf } from './helpers.js';

/** The scaffolding templates `avenx generate` writes, from the bundled avenx-core. */
const TEMPLATES = [
  ['component.component.js', 'templates/component/component.js.template'],
  ['component.component.css', 'templates/component/component.css.template'],
  ['page.page.js', 'templates/page/page.js.template'],
  ['page.page.css', 'templates/page/page.css.template'],
];

describe('region splitting', () => {
  it.each(TEMPLATES)('avenx-core template %s', (name, path) => {
    const map = regionsOf(name, readFileSync(join(bundledAvenxCore().dir, path), 'utf8'));
    expect(invariantViolations(map)).toEqual([]);
    expect(describeRegions(map)).toMatchSnapshot();
  });

  it.each(fixtures('docs'))('docs example %s', (name, text) => {
    const map = regionsOf(name, text);
    expect(invariantViolations(map)).toEqual([]);
    expect(describeRegions(map)).toMatchSnapshot();
  });

  it.each(fixtures('broken'))('broken input %s', (name, text) => {
    const map = regionsOf(name, text);
    expect(invariantViolations(map)).toEqual([]);
    expect(map.all().some((r) => r.unterminated)).toBe(true);
    expect(describeRegions(map)).toMatchSnapshot();
  });
});
