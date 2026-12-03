import { Worker } from 'node:worker_threads';
import { formatError } from '../logger.js';

const WORKER_URL = new URL('./checkWorker.js', import.meta.url);

/**
 * @typedef {object} ProjectCheckJob
 * @property {string} key Identifies the project; a newer job for the same key supersedes older ones.
 * @property {import('./adapter.js').AvenxCore} core The avenx-core the project is checked with.
 * @property {string} root The project root.
 * @property {object} config Its parsed avenx.config.json.
 * @property {Map<string, string>} overlay pathKey → text of the open documents.
 */

/**
 * Runs whole-project checks (`avenx check`) in a worker thread, one at a
 * time. Checking every file of a large project takes seconds; on the main
 * thread that would hold up every request and the checks of what is being
 * typed.
 *
 * A job that a newer job for the same project supersedes resolves with
 * `null`: when it is still queued it does not run, and when it is running its
 * result is dropped. When the worker cannot be used, checks run on the main
 * thread instead.
 */
export class ProjectChecks {
  /**
   * @param {object} [options]
   * @param {import('../logger.js').Logger} [options.logger]
   * @param {boolean} [options.useWorker] False: always on the main thread (tests, debugging).
   */
  constructor({ logger, useWorker = true } = {}) {
    this._logger = logger;
    this._useWorker = useWorker;
    /** @type {Worker | null} */
    this._worker = null;
    /** @type {Array<{ id: number, job: ProjectCheckJob, resolve: Function, reject: Function }>} */
    this._queue = [];
    /** @type {{ id: number, job: ProjectCheckJob, resolve: Function, reject: Function } | null} */
    this._running = null;
    /** @type {Map<string, number>} key → id of the newest job */
    this._latest = new Map();
    this._nextId = 1;
    this._disposed = false;
  }

  /**
   * @param {ProjectCheckJob} job
   * @returns {Promise<import('./check.js').CheckRecord[] | null>} Null when superseded.
   */
  run(job) {
    const id = this._nextId++;
    this._latest.set(job.key, id);
    // A queued job of the same project would only be dropped later.
    this._queue = this._queue.filter((entry) => {
      if (entry.job.key === job.key) {
        entry.resolve(null);
        return false;
      }
      return true;
    });
    return new Promise((resolve, reject) => {
      this._queue.push({ id, job, resolve, reject });
      this._next();
    });
  }

  /**
   * Drops the checks of a project: a queued one does not run, a running one's
   * result is dropped. Both resolve with null.
   * @param {string} key
   */
  cancel(key) {
    this._latest.set(key, this._nextId++);
    this._queue = this._queue.filter((entry) => {
      if (entry.job.key === key) {
        entry.resolve(null);
        return false;
      }
      return true;
    });
  }

  /** Stops the worker; pending jobs resolve with null. */
  dispose() {
    this._disposed = true;
    for (const entry of [...this._queue, ...(this._running ? [this._running] : [])]) {
      entry.resolve(null);
    }
    this._queue = [];
    this._running = null;
    void this._worker?.terminate();
    this._worker = null;
  }

  /** Starts the next queued job when none is running. */
  async _next() {
    if (this._running || this._disposed) {
      return;
    }
    const entry = this._queue.shift();
    if (!entry) {
      return;
    }
    this._running = entry;
    try {
      const records = await this._check(entry.job);
      entry.resolve(this._latest.get(entry.job.key) === entry.id ? records : null);
    } catch (error) {
      entry.reject(error);
    } finally {
      if (this._running === entry) {
        this._running = null;
      }
      void this._next();
    }
  }

  /**
   * @param {ProjectCheckJob} job
   * @returns {Promise<import('./check.js').CheckRecord[]>}
   */
  async _check(job) {
    const worker = this._useWorker ? this._ensureWorker() : null;
    if (worker) {
      try {
        return await this._inWorker(worker, job);
      } catch (error) {
        if (this._disposed) {
          return [];
        }
        this._logger?.warn(`Project check in the worker failed, checking on the main thread: ${formatError(error)}`);
        this._useWorker = false;
      }
    }
    const checker = await job.core.checker();
    if (!checker) {
      return [];
    }
    return checker.checkProject({ root: job.root, config: job.config, overlay: job.overlay });
  }

  /** @returns {Worker | null} */
  _ensureWorker() {
    if (!this._worker) {
      try {
        this._worker = new Worker(WORKER_URL);
        // Never keeps the server alive on its own.
        this._worker.unref();
      } catch (error) {
        this._logger?.warn(`Could not start the check worker: ${formatError(error)}`);
        this._useWorker = false;
        return null;
      }
    }
    return this._worker;
  }

  /**
   * @param {Worker} worker
   * @param {ProjectCheckJob} job
   * @returns {Promise<import('./check.js').CheckRecord[]>}
   */
  _inWorker(worker, job) {
    return new Promise((resolve, reject) => {
      const id = this._nextId++;
      const cleanup = () => {
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
      };
      const onMessage = (message) => {
        if (message.id !== id) {
          return;
        }
        cleanup();
        if (message.error) {
          reject(new Error(message.error));
        } else {
          resolve(message.records);
        }
      };
      const onError = (error) => {
        cleanup();
        this._worker = null;
        reject(error);
      };
      const onExit = (code) => {
        cleanup();
        this._worker = null;
        reject(new Error(`The check worker exited with code ${code}.`));
      };
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);
      worker.postMessage({
        id,
        dir: job.core.dir,
        root: job.root,
        config: job.config,
        overlay: [...job.overlay],
      });
    });
  }
}
