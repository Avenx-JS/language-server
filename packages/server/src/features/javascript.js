import { JavaScriptRegistry } from '../javascript/registry.js';
import { StatusChangedNotification } from './status.js';

/**
 * The TypeScript language service on the components' generated JavaScript
 * files (#36). Advertises no capability of its own: it provides
 * `context.javascript` for the features that answer JavaScript requests
 * (#37–#39). TypeScript is loaded on the first such request, never here.
 *
 * Its requests run in handlers registered with `context.onRequest`, so a
 * TypeScript crash is answered with an LSP error (`guard.js`, NFR-3).
 * @type {import('./index.js').Feature}
 */
export const javascriptFeature = {
  name: 'javascript',

  register(context) {
    const { connection, documents, projects, cores, logger, initializationOptions } = context;
    context.javascript = new JavaScriptRegistry({
      documents,
      projects,
      cores,
      logger,
      // Restricted Mode / `avenx.coreResolution: bundled`: never run the workspace's TypeScript.
      trusted: initializationOptions.useWorkspaceAvenxCore !== false,
      // `avenx/status` reports whether it is loaded.
      onLoad: () => connection.sendNotification(StatusChangedNotification),
    });
  },

  dispose(context) {
    context.javascript?.dispose();
  },
};
