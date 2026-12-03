import { describe, expect, it, vi } from 'vitest';
import { ErrorCodes, LSPErrorCodes, ResponseError } from 'vscode-languageserver/node';
import { guardNotification, guardRequest } from '../src/guard.js';

const logger = () => ({ error: vi.fn(), trace: vi.fn() });
const options = (extra = {}) => ({ logger: logger(), isShutdown: () => false, ...extra });
const token = (cancelled = false) => ({ isCancellationRequested: cancelled });
const codeOf = async (promise) =>
  (
    await promise.then(
      () => null,
      (error) => error,
    )
  ).code;

describe('guardRequest', () => {
  it('passes params and token to the handler and returns its result', async () => {
    const handler = vi.fn(async (params) => params.n + 1);
    const guarded = guardRequest('x/test', handler, options());
    const cancellation = token();
    expect(await guarded({ n: 1 }, cancellation)).toBe(2);
    expect(handler).toHaveBeenCalledWith({ n: 1 }, cancellation);
  });

  it('answers a thrown error with InternalError and logs it', async () => {
    const opts = options();
    const guarded = guardRequest(
      'x/test',
      () => {
        throw new Error('boom');
      },
      opts,
    );
    expect(await codeOf(guarded({}))).toBe(ErrorCodes.InternalError);
    expect(opts.logger.error).toHaveBeenCalled();
  });

  it('passes a ResponseError through', async () => {
    const guarded = guardRequest(
      'x/test',
      () => {
        throw new ResponseError(42, 'mine');
      },
      options(),
    );
    expect(await codeOf(guarded({}))).toBe(42);
  });

  it('refuses requests after shutdown', async () => {
    const guarded = guardRequest('x/test', () => 1, options({ isShutdown: () => true }));
    expect(await codeOf(guarded({}))).toBe(ErrorCodes.InvalidRequest);
  });

  it('does not run a request that was cancelled before it started', async () => {
    const handler = vi.fn();
    const guarded = guardRequest('x/test', handler, options());
    expect(await codeOf(guarded({}, token(true)))).toBe(LSPErrorCodes.RequestCancelled);
    expect(handler).not.toHaveBeenCalled();
  });

  it('drops the result of a request cancelled while it ran', async () => {
    const cancellation = token();
    const guarded = guardRequest(
      'x/test',
      async () => {
        cancellation.isCancellationRequested = true;
        return 'stale';
      },
      options(),
    );
    expect(await codeOf(guarded({}, cancellation))).toBe(LSPErrorCodes.RequestCancelled);
  });

  it('answers ContentModified when the document changed while the request ran', async () => {
    let version = 1;
    const opts = options({ versionOf: () => version });
    const guarded = guardRequest(
      'textDocument/hover',
      async () => {
        version = 2;
        return 'about version 1';
      },
      opts,
    );
    expect(await codeOf(guarded({ textDocument: { uri: 'file:///a' } }))).toBe(LSPErrorCodes.ContentModified);

    // Unchanged: the result is sent.
    const steady = guardRequest('textDocument/hover', async () => 'ok', opts);
    expect(await steady({ textDocument: { uri: 'file:///a' } })).toBe('ok');
  });

  it('answers ContentModified when the document was closed while the request ran', async () => {
    const open = new Map([['file:///a', 1]]);
    const guarded = guardRequest(
      'textDocument/hover',
      async () => {
        open.delete('file:///a');
        return 'gone';
      },
      options({ versionOf: (uri) => open.get(uri) }),
    );
    expect(await codeOf(guarded({ textDocument: { uri: 'file:///a' } }))).toBe(LSPErrorCodes.ContentModified);
  });

  it('keeps the result of pulled diagnostics, formatting, and documents that are not open', async () => {
    let version = 1;
    const opts = options({ versionOf: (uri) => (uri === 'file:///a' ? version : undefined) });
    for (const method of ['textDocument/diagnostic', 'textDocument/formatting']) {
      const guarded = guardRequest(
        method,
        async () => {
          version++;
          return method;
        },
        opts,
      );
      expect(await guarded({ textDocument: { uri: 'file:///a' } })).toBe(method);
    }
    const closed = guardRequest('textDocument/hover', async () => 'ok', opts);
    expect(await closed({ textDocument: { uri: 'file:///closed' } })).toBe('ok');
  });
});

describe('guardNotification', () => {
  it('logs and swallows a thrown error', async () => {
    const opts = { logger: logger() };
    const guarded = guardNotification(
      'x/note',
      () => {
        throw new Error('boom');
      },
      opts,
    );
    await expect(guarded({})).resolves.toBeUndefined();
    expect(opts.logger.error).toHaveBeenCalled();
  });
});
