import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Debouncer } from '../../src/diagnostics/debouncer.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Debouncer', () => {
  it('runs a task once, delay ms after the last schedule', async () => {
    const debouncer = new Debouncer(() => 150);
    const task = vi.fn();
    const done = debouncer.schedule('a', task);
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(100);
      debouncer.schedule('a', task);
    }
    expect(task).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(150);
    await done;
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('takes the delay of a schedule call over the default', async () => {
    const debouncer = new Debouncer(() => 1000);
    const task = vi.fn();
    debouncer.schedule('a', task, 20);
    await vi.advanceTimersByTimeAsync(20);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('keeps keys apart and runs the latest task', async () => {
    const debouncer = new Debouncer(() => 10);
    const calls = [];
    debouncer.schedule('a', () => calls.push('a1'));
    debouncer.schedule('a', () => calls.push('a2'));
    debouncer.schedule('b', () => calls.push('b'));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls.sort()).toEqual(['a2', 'b']);
  });

  it('runs at once on run, and reports pending tasks', async () => {
    const debouncer = new Debouncer(() => 1000);
    const task = vi.fn();
    debouncer.schedule('a', task);
    expect(debouncer.pending('a')).toBeInstanceOf(Promise);
    await debouncer.run('a', task);
    expect(task).toHaveBeenCalledTimes(1);
    expect(debouncer.pending('a')).toBeUndefined();
  });

  it('cancels, resolving the waiting promise', async () => {
    const debouncer = new Debouncer(() => 10);
    const task = vi.fn();
    const done = debouncer.schedule('a', task);
    debouncer.dispose();
    await done;
    await vi.advanceTimersByTimeAsync(20);
    expect(task).not.toHaveBeenCalled();
  });

  it('passes a failing task to onError', async () => {
    const onError = vi.fn();
    const debouncer = new Debouncer(() => 0, onError);
    await debouncer.run('a', () => {
      throw new Error('boom');
    });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }));
  });
});
