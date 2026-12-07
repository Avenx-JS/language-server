// Parity with the compiler diagnostics (#7): for test/fixtures/basic-project the server reports what
// `avenx check --json` of the same avenx-core reports.
//
// avenx-core 1.0.0-rc.1 names only the file's base name in `--json` (and
// "component.css" for some stylesheet codes) and gives no line, so a
// diagnostic is compared by its code and the first line of its message; the
// file must match where `avenx check` names one of the project's files.
// test/diagnostics/parity.test.js runs the same comparison on every avenx-js
// fixture, with lines.
import { execFileSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bundledAvenxCore } from '../../src/avenx/adapter.js';
import { startProject } from '../helpers/project.js';

let session;
let report;
let reported;

beforeAll(async () => {
  session = await startProject();
  report = avenxCheck(session.fixture.root);
  reported = [];
  for (const { uri, file } of await session.openAll()) {
    for (const diagnostic of await session.diagnostics(uri)) {
      reported.push({ file, code: diagnostic.code, message: diagnostic.message });
    }
  }
}, 60000);
afterAll(() => session?.close());

/** `avenx check --json` of the server's bundled avenx-core, run in `root`. */
function avenxCheck(root) {
  const bin = join(bundledAvenxCore().dir, 'bin', 'avenx.js');
  try {
    return JSON.parse(
      execFileSync(process.execPath, [bin, 'check', '--json'], { cwd: root, encoding: 'utf8', stdio: 'pipe' }),
    );
  } catch (error) {
    // Exits with 1 when it finds something.
    return JSON.parse(error.stdout);
  }
}

const key = ({ code, message }) => `${code} ${message.split('\n')[0]}`;

it('finds something to compare', () => {
  expect(report.diagnostics.length).toBeGreaterThanOrEqual(4);
});

it('reports the same diagnostics as avenx check --json', () => {
  // Diagnostics without a file have no place in an editor.
  const expected = report.diagnostics.filter((diagnostic) => diagnostic.file).map(key);
  // The static checks of avenx-core/tooling (#8) and the server's own codes
  // (AVX_LS*) are not part of avenx check.
  const actual = reported
    .filter((diagnostic) => diagnostic.code?.startsWith('AVX_') && !diagnostic.code.startsWith('AVX_LS'))
    .map(key);
  expect(actual.sort()).toEqual(expected.sort());
});

it('puts each diagnostic in the file avenx check names', () => {
  const names = new Set(session.fixture.files().map((file) => basename(file)));
  for (const diagnostic of report.diagnostics.filter((d) => d.file && names.has(basename(d.file)))) {
    const match = reported.find((r) => key(r) === key(diagnostic));
    expect(basename(match.file), key(diagnostic)).toBe(basename(diagnostic.file));
  }
});
