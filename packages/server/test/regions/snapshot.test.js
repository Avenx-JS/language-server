import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

/** The CRLF files of the fixture project. */
const FIXTURE_PROJECT = fileURLToPath(new URL('../fixtures/basic-project/', import.meta.url));
const CRLF = [
  ['crlf-counter.component.js', 'src/components/crlf/crlf-counter.component.js'],
  ['crlf-counter.component.css', 'src/components/crlf/crlf-counter.component.css'],
  ['crlf-undeclared.component.js', 'src/components/broken/crlf-undeclared.component.js'],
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

  // Checked out with CRLF on every OS (.gitattributes), so offsets past a line
  // break count the \r, whatever core.autocrlf says.
  it.each(CRLF)('CRLF fixture %s', (name, path) => {
    const text = readFileSync(join(FIXTURE_PROJECT, ...path.split('/')), 'utf8');
    expect(text, 'checked out with LF: see .gitattributes').toContain('\r\n');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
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
