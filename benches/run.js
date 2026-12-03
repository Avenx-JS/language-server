// Measures the NFR-2 budgets (#24) against the real server and fails when one
// is exceeded by more than the tolerance in budgets.js.
//
//   node benches/run.js                    all benchmarks, table on stdout
//   node benches/run.js --only completion  one benchmark (repeatable)
//   node benches/run.js --json results.json --markdown report.md
//
// Exit code 1 when a budget is exceeded beyond the tolerance.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { budgets, TOLERANCE } from './budgets.js';
import { startServer, uriOf } from './support/client.js';
import { createProject } from './support/project.js';

const { values: args } = parseArgs({
  options: {
    only: { type: 'string', multiple: true },
    json: { type: 'string' },
    markdown: { type: 'string' },
  },
});

/**
 * The value at quantile `q` of `samples` (nearest rank).
 * @param {number[]} samples
 * @param {number} q Between 0 and 1.
 * @returns {number}
 */
export function quantile(samples, q) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}
const median = (samples) => quantile(samples, 0.5);
const round = (value) => Math.round(value * 10) / 10;

/**
 * Positions inside the `{{ … }}` interpolations of `text`, where completion lists the component's names.
 * @param {string} text
 * @returns {Array<{ line: number, character: number }>}
 */
function expressionPositions(text) {
  const positions = [];
  text.split('\n').forEach((line, index) => {
    for (let at = line.indexOf('{{ '); at >= 0; at = line.indexOf('{{ ', at + 1)) {
      positions.push({ line: index, character: at + 3 });
    }
  });
  return positions;
}

/** Start to first diagnostics of the opened component, in fresh server processes. */
async function startup() {
  const project = createProject({ components: 200 });
  const samples = [];
  try {
    // The first start also warms the file system cache; it is measured all the same.
    for (let run = 0; run < 5; run++) {
      const server = await startServer(project.root);
      const uri = uriOf(project.large);
      const first = server.nextDiagnostics(uri);
      await server.open(project.large);
      await first;
      samples.push(performance.now() - server.started);
      await server.stop();
    }
  } finally {
    project.dispose();
  }
  return { value: median(samples), samples };
}

/** Diagnostics and completion in the 300-line component, in one running server. */
async function editing() {
  const project = createProject({ components: 200 });
  // No debounce: the time from the edit to the diagnostics is the check's.
  const server = await startServer(project.root, { settings: { diagnostics: { debounceMs: 0 } } });
  try {
    const uri = uriOf(project.large);
    let text = readFileSync(project.large, 'utf8');
    const opened = server.nextDiagnostics(uri);
    await server.open(project.large, text);
    await opened;

    const diagnostics = [];
    for (let edit = 0; edit < 25; edit++) {
      text = text.replace('<h3>', `<h3>${edit % 2 ? '' : ' '}`);
      const started = performance.now();
      const version = await server.change(uri, text);
      await server.nextDiagnostics(uri, version);
      diagnostics.push(performance.now() - started);
    }
    // The first edits still warm up the JIT, like the first keystrokes after opening a file.
    const measured = diagnostics.slice(5);

    const completion = [];
    const positions = expressionPositions(text);
    for (let round = 0; round < 2; round++) {
      for (const position of positions) {
        const started = performance.now();
        const result = await server.completion(uri, position);
        completion.push(performance.now() - started);
        if (!result?.items?.length) {
          throw new Error(`No completion at ${JSON.stringify(position)}.`);
        }
      }
    }
    return {
      diagnostics: { value: median(measured), samples: measured },
      completion: { value: quantile(completion, 0.95), samples: completion },
    };
  } finally {
    await server.stop();
    project.dispose();
  }
}

/** Heap growth over 1000 edits, measured in a separate process with --expose-gc. */
function memory() {
  const script = fileURLToPath(new URL('./memory.js', import.meta.url));
  const output = execFileSync(process.execPath, ['--expose-gc', script], { encoding: 'utf8' });
  const result = JSON.parse(output.trim().split('\n').at(-1));
  return { value: result.growth, samples: [result.before, result.after] };
}

const wanted = (name) => !args.only || args.only.includes(name);
/** @type {Record<string, { value: number, samples: number[] }>} */
const measured = {};
if (wanted('diagnostics') || wanted('completion')) {
  Object.assign(measured, await editing());
}
if (wanted('startup')) {
  measured.startup = await startup();
}
if (wanted('memory')) {
  measured.memory = memory();
}

const results = Object.entries(measured)
  .filter(([name]) => wanted(name))
  .map(([name, { value, samples }]) => {
    const { label, budget, unit, statistic } = budgets[name];
    const limit = budget * (1 + TOLERANCE);
    return {
      name,
      label,
      statistic,
      unit,
      value: round(value),
      budget,
      limit: round(limit),
      ratio: round((value / budget) * 100) / 100,
      pass: value <= limit,
      samples: samples.map(round),
    };
  });

const environment = {
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  cpu: os.cpus()[0]?.model ?? 'unknown',
  cpus: os.cpus().length,
  commit: process.env.GITHUB_SHA ?? null,
  date: new Date().toISOString(),
};

const rows = results.map(
  (r) =>
    `| ${r.pass ? '✅' : '❌'} | ${r.label} | ${r.statistic} | ${r.value} ${r.unit} | ${r.budget} ${r.unit} | ${Math.round(r.ratio * 100)} % |`,
);
const markdown = [
  '## Performance budgets (NFR-2)',
  '',
  `Fails beyond budget + ${TOLERANCE * 100} %. ${environment.platform}, Node ${environment.node}, ${environment.cpu}.`,
  '',
  '| | Benchmark | Statistic | Measured | Budget | Of budget |',
  '| --- | --- | --- | --- | --- | --- |',
  ...rows,
  '',
].join('\n');

console.log(markdown);
if (args.json) {
  writeFileSync(args.json, `${JSON.stringify({ environment, tolerance: TOLERANCE, results }, null, 2)}\n`);
}
if (args.markdown) {
  writeFileSync(args.markdown, markdown);
}

const failed = results.filter((r) => !r.pass);
if (failed.length > 0) {
  console.error(`Over budget (beyond +${TOLERANCE * 100} %): ${failed.map((r) => r.name).join(', ')}`);
  process.exitCode = 1;
}
