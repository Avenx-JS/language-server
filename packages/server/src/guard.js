import { ErrorCodes, LSPErrorCodes, ResponseError } from 'vscode-languageserver/node';
import { formatError } from './logger.js';

const methodOf = (type) => (typeof type === 'string' ? type : type.method);

/**
 * Requests whose result stays valid when the document changes while they run:
 * pulled diagnostics are those of the text the server has when they are
 * answered, and formatting checks the version itself.
 */
const VERSION_INDEPENDENT = new Set(['textDocument/diagnostic', 'textDocument/formatting']);

/**
 * Wraps a request handler so that a thrown error (or rejected promise) is
 * logged and answered with an `InternalError` response instead of escaping.
 * A `ResponseError` thrown on purpose is passed through unchanged.
 * Each handled request is traced, with its params when the trace is `verbose`.
 *
 * Outdated results are not sent: a request the client cancelled
 * (`$/cancelRequest`) is answered with `RequestCancelled`, before it runs or
 * once it is done, and a request about a document that changed while it ran
 * with `ContentModified`, so the client asks again for the new text.
 * @param {string | { method: string }} type
 * @param {Function} handler
 * @param {object} options
 * @param {import('./logger.js').Logger} options.logger
 * @param {() => boolean} options.isShutdown
 * @param {(uri: string) => number | null | undefined} [options.versionOf] The version of an open document.
 * @returns {Function}
 */
export function guardRequest(type, handler, { logger, isShutdown, versionOf }) {
  const method = methodOf(type);
  const uriOf = (params) => (versionOf && !VERSION_INDEPENDENT.has(method) ? params?.textDocument?.uri : undefined);
  return async (params, ...rest) => {
    if (isShutdown()) {
      throw new ResponseError(ErrorCodes.InvalidRequest, `Server is shut down, "${method}" was not handled.`);
    }
    const token = rest[0];
    const cancelled = () => new ResponseError(LSPErrorCodes.RequestCancelled, `"${method}" was cancelled.`);
    if (token?.isCancellationRequested) {
      throw cancelled();
    }
    const uri = uriOf(params);
    const version = typeof uri === 'string' ? versionOf(uri) : undefined;
    const start = performance.now();
    try {
      const result = await handler(params, ...rest);
      if (token?.isCancellationRequested) {
        throw cancelled();
      }
      if (version !== undefined && versionOf(uri) !== version) {
        throw new ResponseError(LSPErrorCodes.ContentModified, `The document changed while "${method}" ran.`);
      }
      return result;
    } catch (error) {
      if (error instanceof ResponseError) {
        throw error;
      }
      logger.error(`Request "${method}" failed: ${formatError(error)}`);
      throw new ResponseError(ErrorCodes.InternalError, `Request "${method}" failed: ${messageOf(error)}`);
    } finally {
      logger.trace(`Handled request "${method}" in ${Math.round(performance.now() - start)} ms.`, () =>
        JSON.stringify(params, null, 2),
      );
    }
  };
}

/**
 * Wraps a notification handler so that a thrown error is logged and dropped.
 * Notifications have no response to carry an error.
 * @param {string | { method: string }} type
 * @param {Function} handler
 * @param {{ logger: import('./logger.js').Logger }} options
 * @returns {Function}
 */
export function guardNotification(type, handler, { logger }) {
  const method = methodOf(type);
  return async (params, ...rest) => {
    try {
      await handler(params, ...rest);
    } catch (error) {
      logger.error(`Notification "${method}" failed: ${formatError(error)}`);
    } finally {
      logger.trace(`Handled notification "${method}".`, () => JSON.stringify(params, null, 2));
    }
  };
}

const messageOf = (error) => (error instanceof Error ? error.message : String(error));
