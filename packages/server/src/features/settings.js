import { DidChangeConfigurationNotification } from 'vscode-languageserver/node';

/**
 * Keeps `context.settings` current: `workspace/didChangeConfiguration` drops
 * what was read, so the next read asks the client again.
 * @type {import('./index.js').Feature}
 */
export const settingsFeature = {
  name: 'settings',

  register({ settings, onNotification }) {
    onNotification(DidChangeConfigurationNotification.type, ({ settings: changed }) => settings.changed(changed));
  },

  async initialized({ connection, clientCapabilities }) {
    // Without registration, clients that pull settings may not send the notification.
    if (clientCapabilities.workspace?.didChangeConfiguration?.dynamicRegistration) {
      await connection.client.register(DidChangeConfigurationNotification.type, { section: 'avenx' });
    }
  },
};
