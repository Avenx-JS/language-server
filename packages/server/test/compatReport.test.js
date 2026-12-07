// scripts/compat-report.js, the issue body of the nightly compatibility
// workflow (.github/workflows/compat-nightly.yml).
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compatReport, failedTests } from '../../../scripts/compat-report.js';
import { createFixture } from './helpers/fixture.js';

let fixture;
beforeEach(() => {
  fixture = createFixture({});
});
afterEach(() => fixture.dispose());

/** A Vitest JSON report, reduced to what the script reads. */
const vitestReport = (root, testResults) => ({
  testResults: testResults.map(({ file, status = 'passed', message, tests = [] }) => ({
    name: join(root, ...file.split('/')),
    status,
    message,
    assertionResults: tests,
  })),
});

describe('failedTests', () => {
  it('lists the failed tests with the first line of their message, without colors', () => {
    fixture.write(
      'compat-avenx-js.json',
      vitestReport(fixture.root, [
        {
          file: 'packages/server/test/avenx/internals.test.js',
          status: 'failed',
          tests: [
            { fullName: 'tokenizer passes', status: 'passed' },
            {
              fullName: 'internals > lib/compiler/parser/tokenizer.js: scanTags',
              status: 'failed',
              failureMessages: [
                '\u001b[31mAssertionError: lib/compiler/parser/tokenizer.js no longer exports scanTags\u001b[39m\n  at …',
              ],
            },
          ],
        },
        { file: 'packages/server/test/diagnostics/parity.test.js', status: 'failed', message: 'Cannot find module x' },
      ]),
    );
    expect(failedTests(fixture.path('compat-avenx-js.json'), fixture.root)).toEqual([
      {
        file: 'packages/server/test/avenx/internals.test.js',
        name: 'internals > lib/compiler/parser/tokenizer.js: scanTags',
        message: 'AssertionError: lib/compiler/parser/tokenizer.js no longer exports scanTags',
      },
      {
        file: 'packages/server/test/diagnostics/parity.test.js',
        name: '(the test file)',
        message: 'Cannot find module x',
      },
    ]);
  });

  it('is null without a report, and shortens long messages', () => {
    expect(failedTests(fixture.path('missing.json'))).toBeNull();
    fixture.write(
      'long.json',
      vitestReport(fixture.root, [
        { file: 'a.test.js', tests: [{ fullName: 'a', status: 'failed', failureMessages: ['x'.repeat(400)] }] },
      ]),
    );
    expect(failedTests(fixture.path('long.json'), fixture.root)[0].message).toBe(`${'x'.repeat(300)}…`);
  });
});

describe('compatReport', () => {
  it('names the run, the avenx-js commit, the published version and what failed', () => {
    fixture.write(
      'compat-avenx-js.json',
      vitestReport(process.cwd(), [
        {
          file: 'packages/server/test/diagnostics/lint.test.js',
          tests: [{ fullName: 'accessibility > marks the img', status: 'failed', failureMessages: ['expected 4'] }],
        },
      ]),
    );
    const body = compatReport(fixture.root, {
      RUN_URL: 'https://github.com/Avenx-JS/language-server/actions/runs/1',
      AVENX_JS_REF: 'main',
      AVENX_JS_SHA: '0123456789abcdef',
      AVENX_JS_RESULT: 'failure',
      AVENX_CORE_VERSION: '1.0.0-rc.2',
      PUBLISHED_RESULT: 'success',
    });
    expect(body).toContain(
      'The nightly compatibility run failed: https://github.com/Avenx-JS/language-server/actions/runs/1',
    );
    expect(body).toContain(
      '### avenx-js `main` at [`01234567`](https://github.com/Avenx-JS/avenx-js/commit/0123456789abcdef)',
    );
    expect(body).toContain(
      '- `packages/server/test/diagnostics/lint.test.js` › accessibility > marks the img\n  > expected 4',
    );
    expect(body).toContain('### Published avenx-core `1.0.0-rc.2`\n\nPassed.');
  });

  it('says so when a job failed without a failing test', () => {
    const body = compatReport(fixture.root, { AVENX_JS_RESULT: 'failure', PUBLISHED_RESULT: 'cancelled' });
    expect(body).toContain('an unknown commit');
    expect(body).toContain('failure: no test failed, so it broke before or outside the tests.');
    expect(body).toContain('cancelled: no test failed');
  });

  it('lists at most 30 tests per job', () => {
    const tests = Array.from({ length: 35 }, (_, i) => ({ fullName: `t${i}`, status: 'failed', failureMessages: [] }));
    fixture.write('compat-published.json', vitestReport(process.cwd(), [{ file: 'a.test.js', tests }]));
    const body = compatReport(fixture.root, { PUBLISHED_RESULT: 'failure' });
    expect(body).toContain('› t29');
    expect(body).not.toContain('› t30');
    expect(body).toContain('… and 5 more, see the run.');
  });
});
