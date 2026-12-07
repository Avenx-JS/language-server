// Measures the NFR-2 budgets (#24) against the real server and fails when one
// is exceeded by more than the tolerance in budgets.js.
//
//   node benches/run.js                    all benchmarks, table on stdout
//   node benches/run.js --only completion  one benchmark (repeatable)
//   node benches/run.js --json results.json --markdown report.md
//
// Exit code 1 when a budget is exceeded beyond the tolerance.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
    // Warm-up: the first completion in an expression starts loading TypeScript
    // (#36) and is answered without it; measure once TypeScript's items come too.
    const typescript = (result) => result?.items?.some((item) => item.label === 'Math');
    const warming = performance.now();
    while (!typescript(await server.completion(uri, positions[0]))) {
      if (performance.now() - warming > 20000) {
        throw new Error('TypeScript did not answer within 20 s.');
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    for (let round = 0; round < 2; round++) {
      for (const position of positions) {
        const started = performance.now();
        const result = await server.completion(uri, position);
        completion.push(performance.now() - started);
        if (!typescript(result)) {
          throw new Error(`No JavaScript completion at ${JSON.stringify(position)}.`);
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

/**
 * Generating the virtual JavaScript file of each component of the region and
 * fuzz fixtures and of the 300-line component, from its regions (which the
 * server has cached already). In-process: no server, no transport.
 */
async function virtualFile() {
  const { bundledAvenxCore, loadMarkupParser } = await import('../packages/server/src/avenx/adapter.js');
  const { computeRegions } = await import('../packages/server/src/regions/model.js');
  const { generateVirtualFile } = await import('../packages/server/src/javascript/virtualFile.js');
  const { largeComponent } = await import('./support/project.js');
  const parser = await loadMarkupParser(bundledAvenxCore().dir);
  const dirs = ['../packages/server/test/regions/fixtures/docs/', '../packages/server/test/fuzz/corpus/'];
  const texts = [largeComponent(300)];
  for (const dir of dirs) {
    const url = new URL(dir, import.meta.url);
    for (const name of readdirSync(url).filter((file) => /\.(component|page)\.js$/.test(file))) {
      texts.push(readFileSync(new URL(name, url), 'utf8'));
    }
  }
  const medians = texts.map((text) => {
    const map = computeRegions(text, 'component', parser);
    const samples = [];
    for (let run = 0; run < 60; run++) {
      const started = performance.now();
      generateVirtualFile(map, { readStateValue: parser.readStateValue });
      samples.push(performance.now() - started);
    }
    // The first runs warm up the JIT.
    return median(samples.slice(10));
  });
  return { value: Math.max(...medians), samples: medians };
}

/**
 * Watched-file events (#44), in-process on the 200-component project, without
 * the batch window: 1 000 creates below node_modules (`npm install`), which
 * must be dropped before any work, and 200 components changed on disk with one
 * of them open (a branch switch), which schedule one project check.
 */
async function watchedFiles() {
  const { FileChangeType } = await import('vscode-languageserver/node');
  const { DocumentStore } = await import('../packages/server/src/documents/store.js');
  const { DiagnosticsService } = await import('../packages/server/src/diagnostics/service.js');
  const { ProjectModel } = await import('../packages/server/src/project/model.js');
  const project = createProject({ components: 200 });
  const documents = new DocumentStore();
  const projects = new ProjectModel({ documents, watchBatchMs: 0 });
  const diagnostics = new DiagnosticsService({ documents, projects });
  projects.onDidChangeFile((path) => diagnostics.fileChanged(path));
  try {
    await projects.addFolders([{ uri: uriOf(project.root) }]);
    const open = uriOf(project.componentPath(0));
    documents.open({
      uri: open,
      languageId: 'javascript',
      version: 1,
      text: readFileSync(project.componentPath(0), 'utf8'),
    });
    const flood = Array.from({ length: 1000 }, (_, i) => ({
      uri: uriOf(`${project.root}/node_modules/pkg-${i}/lib/index-${i}.component.js`),
      type: FileChangeType.Created,
    }));
    const changed = Array.from({ length: 200 }, (_, i) => ({
      uri: uriOf(project.componentPath(i)),
      type: FileChangeType.Changed,
    }));
    const measure = async (events) => {
      const samples = [];
      for (let run = 0; run < 30; run++) {
        const started = performance.now();
        await projects.handleWatchedFiles(events);
        samples.push(performance.now() - started);
      }
      // The first runs warm up the JIT.
      return samples.slice(5);
    };
    const floodSamples = await measure(flood);
    const changedSamples = await measure(changed);
    return {
      watchNodeModules: { value: median(floodSamples), samples: floodSamples },
      watchChanged: { value: median(changedSamples), samples: changedSamples },
    };
  } finally {
    diagnostics.dispose();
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

/**
 * The TypeScript service (#36), measured by javascript.js in fresh processes:
 * TypeScript loads once per process, so each gives one cold sample.
 */
function javascript() {
  const script = fileURLToPath(new URL('./javascript.js', import.meta.url));
  const runs = [1, 2, 3].map(() => {
    const output = execFileSync(process.execPath, ['--expose-gc', script], { encoding: 'utf8' });
    return JSON.parse(output.trim().split('\n').at(-1));
  });
  // The first edits after the cold request still warm up the JIT.
  const edits = runs.flatMap((run) => run.edits.slice(5));
  const heaps = runs.map((run) => run.heap);
  return {
    javascriptCold: { value: median(runs.map((run) => run.cold)), samples: runs.map((run) => run.cold) },
    javascriptEdit: { value: median(edits), samples: edits },
    javascriptHeap: { value: Math.max(...heaps), samples: heaps },
  };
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
if (wanted('virtualFile')) {
  measured.virtualFile = await virtualFile();
}
if (['watchNodeModules', 'watchChanged'].some(wanted)) {
  Object.assign(measured, await watchedFiles());
}
if (['javascriptCold', 'javascriptEdit', 'javascriptHeap'].some(wanted)) {
  Object.assign(measured, javascript());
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
