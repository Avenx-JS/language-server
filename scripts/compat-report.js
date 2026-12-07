#!/usr/bin/env node
/**
 * The body of the issue (or comment) the nightly compatibility workflow
 * files when it fails: the failing tests of each job, from the JSON reports of
 * Vitest, with the avenx-js commit and the published avenx-core it ran against.
 *
 *   node scripts/compat-report.js <dir with compat-*.json>
 *
 * Reads from the environment (all optional): RUN_URL, AVENX_JS_REPOSITORY,
 * AVENX_JS_REF, AVENX_JS_SHA, AVENX_JS_RESULT, AVENX_CORE_VERSION,
 * PUBLISHED_RESULT. Writes Markdown to stdout.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Longest failure message kept per test, in characters. */
const MESSAGE_LIMIT = 300;

/** Tests listed per job at most; the run has the rest. */
const TEST_LIMIT = 30;

/**
 * @param {string} text
 * @returns {string} Without ANSI colors.
 */
function plain(text) {
  // eslint-disable-next-line no-control-regex
  return String(text).replace(/\u001b\[[0-9;]*m/g, '');
}

/**
 * The failed tests of one Vitest JSON report, or null when there is none
 * (the job failed before the tests ran).
 * @param {string} file
 * @param {string} root To make test file paths relative.
 * @returns {Array<{ file: string, name: string, message: string }> | null}
 */
export function failedTests(file, root = process.cwd()) {
  if (!existsSync(file)) {
    return null;
  }
  const report = JSON.parse(readFileSync(file, 'utf8'));
  const failed = [];
  for (const result of report.testResults ?? []) {
    const path = relative(root, result.name).split('\\').join('/');
    const failures = (result.assertionResults ?? []).filter((test) => test.status === 'failed');
    if (failures.length === 0 && result.status === 'failed') {
      // The file itself failed (an import error, a hook).
      failed.push({ file: path, name: '(the test file)', message: firstLine(result.message) });
    }
    for (const test of failures) {
      failed.push({ file: path, name: test.fullName ?? test.title, message: firstLine(test.failureMessages?.[0]) });
    }
  }
  return failed;
}

/**
 * @param {string | undefined} message
 * @returns {string}
 */
function firstLine(message) {
  const line =
    plain(message ?? '')
      .trim()
      .split('\n')[0] ?? '';
  return line.length > MESSAGE_LIMIT ? `${line.slice(0, MESSAGE_LIMIT)}…` : line;
}

/**
 * One job's section of the report.
 * @param {string} heading
 * @param {string | undefined} result `success`, `failure`, `cancelled`, `skipped`.
 * @param {ReturnType<typeof failedTests>} failed
 * @returns {string}
 */
function section(heading, result, failed) {
  const lines = [`### ${heading}`, ''];
  if (result === 'success') {
    lines.push('Passed.');
  } else if (failed === null || failed.length === 0) {
    lines.push(`${result ?? 'Failed'}: no test failed, so it broke before or outside the tests. See the run.`);
  } else {
    for (const test of failed.slice(0, TEST_LIMIT)) {
      lines.push(`- \`${test.file}\` › ${test.name}`);
      if (test.message) {
        lines.push(`  > ${test.message}`);
      }
    }
    if (failed.length > TEST_LIMIT) {
      lines.push(`- … and ${failed.length - TEST_LIMIT} more, see the run.`);
    }
  }
  return lines.join('\n');
}

/**
 * @param {string} dir Where the compat-*.json reports are.
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function compatReport(dir, env = process.env) {
  const repository = env.AVENX_JS_REPOSITORY || 'Avenx-JS/avenx-js';
  const sha = env.AVENX_JS_SHA;
  const commit = sha ? `[\`${sha.slice(0, 8)}\`](https://github.com/${repository}/commit/${sha})` : 'an unknown commit';
  return [
    `The nightly compatibility run failed${env.RUN_URL ? `: ${env.RUN_URL}` : '.'}`,
    '',
    section(
      `avenx-js \`${env.AVENX_JS_REF || 'main'}\` at ${commit}`,
      env.AVENX_JS_RESULT,
      failedTests(join(dir, 'compat-avenx-js.json')),
    ),
    '',
    section(
      `Published avenx-core ${env.AVENX_CORE_VERSION ? `\`${env.AVENX_CORE_VERSION}\`` : '(version unknown)'}`,
      env.PUBLISHED_RESULT,
      failedTests(join(dir, 'compat-published.json')),
    ),
    '',
    'Reproduce locally: see "Testing against avenx-js main" in CONTRIBUTING.md.',
    '',
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(compatReport(process.argv[2] ?? '.'));
}
