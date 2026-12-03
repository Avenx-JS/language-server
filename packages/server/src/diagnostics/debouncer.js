/**
 * Trailing-edge debouncing per key: however often `schedule` is called within
 * the delay, the task runs once, `delay` ms after the last call.
 */
export class Debouncer {
  /**
   * @param {() => number} delay Read on every `schedule`, so it can change at runtime.
   * @param {(error: unknown) => void} [onError] Receives what a task throws.
   */
  constructor(delay, onError = () => {}) {
    this._delay = delay;
    this._onError = onError;
    /** @type {Map<string, { timer: ReturnType<typeof setTimeout> | null, task: () => Promise<void> | void, done: Promise<void>, resolve: () => void }>} */
    this._pending = new Map();
  }

  /**
   * (Re)starts the timer for `key`; `task` replaces a task still waiting.
   * @param {string} key
   * @param {() => Promise<void> | void} task
   * @param {number} [delay] This call's delay in ms; the constructor's when omitted.
   * @returns {Promise<void>} Resolves after the task ran (or was cancelled).
   */
  schedule(key, task, delay = this._delay()) {
    let entry = this._pending.get(key);
    if (entry) {
      clearTimeout(entry.timer);
      entry.task = task;
    } else {
      let resolve;
      const done = new Promise((r) => (resolve = r));
      entry = { timer: null, task, done, resolve };
      this._pending.set(key, entry);
    }
    entry.timer = setTimeout(() => this._fire(key), Math.max(0, delay));
    return entry.done;
  }

  /**
   * Runs `task` now, taking the place of a waiting one.
   * @param {string} key
   * @param {() => Promise<void> | void} task
   * @returns {Promise<void>}
   */
  run(key, task) {
    const done = this.schedule(key, task);
    this._fire(key);
    return done;
  }

  /**
   * @param {string} key
   * @returns {Promise<void> | undefined} The completion of a waiting task.
   */
  pending(key) {
    return this._pending.get(key)?.done;
  }

  /**
   * Drops the waiting task of `key`; its promise resolves.
   * @param {string} key
   */
  cancel(key) {
    const entry = this._pending.get(key);
    if (entry) {
      clearTimeout(entry.timer);
      this._pending.delete(key);
      entry.resolve();
    }
  }

  /** Cancels everything. */
  dispose() {
    for (const key of [...this._pending.keys()]) {
      this.cancel(key);
    }
  }

  /**
   * @param {string} key
   */
  async _fire(key) {
    const entry = this._pending.get(key);
    if (!entry) {
      return;
    }
    clearTimeout(entry.timer);
    this._pending.delete(key);
    try {
      await entry.task();
    } catch (error) {
      this._onError(error);
    } finally {
      entry.resolve();
    }
  }
}
