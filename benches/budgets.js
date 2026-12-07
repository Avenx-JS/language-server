/**
 * The performance budgets of NFR-2 (#24), and how far a measurement may exceed
 * one before `benches/run.js` fails.
 *
 * Unlike avenx-js's pull-request comparison, these are absolute budgets: the
 * issue states what an editor user must get (a check while typing, a
 * completion list, the first diagnostics after opening a project), not "no
 * slower than main". A shared CI runner is noisier than a workstation, hence
 * the tolerance: the job fails only beyond budget × (1 + TOLERANCE).
 *
 * Each metric is a robust statistic of several samples (median, or p95 where
 * the budget says so), so that one GC pause or a slow first sample does not
 * decide the result.
 */

/** Allowed excess over a budget before the run fails: 20 %. */
export const TOLERANCE = 0.2;

/**
 * @typedef {object} Budget
 * @property {string} label What is measured, for the report.
 * @property {number} budget The NFR-2 budget.
 * @property {string} unit `ms` or `MB`.
 * @property {string} statistic How the samples are reduced: `median` or `p95`.
 */

/** @type {Record<string, Budget>} */
export const budgets = {
  diagnostics: {
    label: 'Diagnostics after an edit of a 300-line component',
    budget: 200,
    unit: 'ms',
    statistic: 'median',
  },
  completion: {
    label: 'Completion in a 300-line component',
    budget: 50,
    unit: 'ms',
    statistic: 'p95',
  },
  startup: {
    label: 'Start to first diagnostics, 200-component project',
    budget: 1000,
    unit: 'ms',
    statistic: 'median',
  },
  virtualFile: {
    label: 'Virtual JavaScript file of a fixture component (#35)',
    budget: 2,
    unit: 'ms',
    // The slowest component's median: every one must stay under the budget.
    statistic: 'max of medians',
  },
  javascriptCold: {
    label: 'First TypeScript answer: load, service, libraries (#36)',
    budget: 700,
    unit: 'ms',
    statistic: 'median of 3 processes',
  },
  javascriptEdit: {
    label: 'TypeScript answer after an edit of a 300-line component (#36)',
    budget: 20,
    unit: 'ms',
    statistic: 'median',
  },
  javascriptHeap: {
    label: "Heap of one project's TypeScript service, 21 components (#36)",
    budget: 80,
    unit: 'MB',
    statistic: 'max of 3 processes',
  },
  watchNodeModules: {
    label: '1 000 created files below node_modules, dropped (#44)',
    budget: 25,
    unit: 'ms',
    statistic: 'median',
  },
  watchChanged: {
    label: '200 components changed on disk, one open (#44)',
    budget: 50,
    unit: 'ms',
    statistic: 'median',
  },
  memory: {
    label: 'Heap growth over 1000 edits (after the first 100)',
    // "No growth per edit": what remains after 900 more edits must be noise.
    // 5 MB is ~5.5 KB per edit, far below what keeping one version of a
    // document (its text, regions and diagnostics) per edit would cost.
    budget: 5,
    unit: 'MB',
    statistic: 'after - before',
  },
};
