// Worker thread entry: runs `avenx check` for a whole project (Checker#checkProject)
// off the main thread, so requests stay answered while it compiles every file.
// Started by ProjectChecks (projectChecks.js); one message in, one message out.
import { parentPort } from 'node:worker_threads';
import { loadChecker } from './adapter.js';

/** @type {Map<string, Promise<import('./check.js').Checker>>} avenx-core dir → checker */
const checkers = new Map();

parentPort.on('message', async ({ id, dir, root, config, overlay }) => {
  try {
    if (!checkers.has(dir)) {
      checkers.set(dir, loadChecker(dir));
    }
    const checker = await checkers.get(dir);
    const records = checker.checkProject({ root, config, overlay: new Map(overlay) });
    parentPort.postMessage({ id, records });
  } catch (error) {
    checkers.delete(dir);
    parentPort.postMessage({ id, error: error instanceof Error ? (error.stack ?? error.message) : String(error) });
  }
});
