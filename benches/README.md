# Benchmarks

Measures the performance budgets of NFR-2 (#24) against the real server: the
binary is started over stdio, as an editor starts it, on a generated project
of 200 components plus one 300-line component.

```bash
npm run bench                                   # all benchmarks, table on stdout
npm run bench -- --only completion              # one (repeatable)
npm run bench -- --json results.json --markdown report.md
```

| Benchmark        | Budget   | Statistic                    | What is measured                                                                                     |
| ---------------- | -------- | ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| diagnostics      | < 200 ms | median of 20 edits           | `didChange` of the 300-line component to its `publishDiagnostics` (no debounce)                      |
| completion       | < 50 ms  | p95 of all `{{ }}` positions | `textDocument/completion` in the 300-line component                                                  |
| startup          | < 1 s    | median of 5 starts           | Process start to the first diagnostics of the opened component                                       |
| memory           | < 5 MB   | growth                       | Heap after 1000 edits minus heap after 100 (with `--expose-gc`)                                      |
| virtualFile      | < 2 ms   | max of the medians           | Generating the virtual JavaScript file (#35) of each fixture component, in-process                   |
| javascriptCold   | < 700 ms | median of 3 processes        | First TypeScript quick info in a fresh process: loading TypeScript, the service, the libraries (#36) |
| javascriptEdit   | < 20 ms  | median of 3 × 35 edits       | TypeScript quick info after an edit in an action body of the 300-line component                      |
| javascriptHeap   | < 80 MB  | max of 3 processes           | Heap of one project's service with all 21 components in its program (with `--expose-gc`)             |
| watchNodeModules | < 25 ms  | median of 25 runs            | 1000 `Created` events below `node_modules` until dropped, in-process (#44)                           |
| watchChanged     | < 50 ms  | median of 25 runs            | 200 `Changed` component events, one open, until the project check is scheduled, in-process (#44)     |

The run fails (exit code 1) when a measurement exceeds its budget by more than
20 %, the tolerance for a noisy CI runner. Budgets and tolerance are in
[`budgets.js`](budgets.js).

## In CI

The `bench` job of [`ci.yml`](../.github/workflows/ci.yml) runs the suite on
every push and pull request, on Node 22 / ubuntu-latest. Its job summary shows
the table, and the `bench-results` artifact keeps the JSON (environment,
samples, ratio to budget) for 90 days, so results can be compared across runs.

## Files

- [`run.js`](run.js): the runner and the gate.
- [`memory.js`](memory.js): the memory benchmark, in its own process so it can
  measure the heap of an in-process server.
- [`javascript.js`](javascript.js): the TypeScript service benchmarks, in fresh
  processes so the first request is cold and the heap can be measured.
- [`support/project.js`](support/project.js): the generated projects (also used
  by the fuzz test).
- [`support/client.js`](support/client.js): a minimal LSP client that starts
  the server binary.

The fuzz test is not here: it is
[`packages/server/test/fuzz/edits.fuzz.test.js`](../packages/server/test/fuzz/edits.fuzz.test.js),
a few cases with every test run and 2000 nightly
([`fuzz-nightly.yml`](../.github/workflows/fuzz-nightly.yml)).
