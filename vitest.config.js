import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.js'],
    environment: 'node',
    // Many tests start the server, its check worker or TypeScript, so a test
    // file is far from one core's work. Vitest 4's default (all cores but one)
    // overloads the machine and turns the slowest of them into timeouts.
    maxWorkers: '50%',
    coverage: {
      provider: 'v8',
      // Files below `include` that no test loads count as uncovered (Vitest 4
      // always does; it has no `all` option).
      //
      // bin/ stays a thin wrapper around src/ and is exercised by a spawn test,
      // which v8 cannot instrument across processes.
      include: ['packages/*/src/**/*.js'],
      // The check worker runs in a worker thread, which v8 coverage does not
      // follow either; test/avenx/projectChecks.test.js runs checks through it.
      exclude: ['packages/server/src/avenx/checkWorker.js'],
      reporter: ['text', 'html', 'json-summary'],
      // Same global floors as avenx-js (.c8rc.json), see NFR-5 in #27.
      thresholds: {
        lines: 92,
        branches: 84,
        functions: 93,
        statements: 92,
      },
    },
  },
});
