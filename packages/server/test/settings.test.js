import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, resolveSettings, SettingsStore } from '../src/settings.js';

/** A file URI valid on every platform. */
const uri = (path) => pathToFileURL(resolve(path)).href;
const FOLDERS = [
  { uri: uri('/work/a'), name: 'a' },
  { uri: uri('/work/a/nested'), name: 'nested' },
];

/** A connection whose client answers workspace/configuration from `answer`. */
function connectionAnswering(answer) {
  const getConfiguration = vi.fn(async (item) => answer(item));
  return { connection: { workspace: { getConfiguration } }, getConfiguration };
}

describe('resolveSettings', () => {
  it('fills in the defaults and ignores values of the wrong type', () => {
    expect(resolveSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(resolveSettings({ diagnostics: { accessibility: false, componentTagNaming: 'no' } })).toEqual({
      ...DEFAULT_SETTINGS,
      diagnostics: { ...DEFAULT_SETTINGS.diagnostics, accessibility: false },
    });
    expect(resolveSettings({ diagnostics: [] })).toEqual(DEFAULT_SETTINGS);
    expect(resolveSettings({ completion: 'off', format: null })).toEqual(DEFAULT_SETTINGS);
  });

  it('has the defaults of #23', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      diagnostics: {
        enable: true,
        debounceMs: 150,
        accessibility: true,
        componentTagNaming: true,
        typeCheck: 'off',
        css: true,
      },
      completion: { snippets: true },
      format: { enable: true },
    });
  });

  it('reads every setting', () => {
    const raw = {
      diagnostics: {
        enable: false,
        debounceMs: 0,
        accessibility: false,
        componentTagNaming: false,
        typeCheck: 'error',
        css: false,
      },
      completion: { snippets: false },
      format: { enable: false },
    };
    expect(resolveSettings(raw)).toEqual(raw);
  });

  it('keeps CSS validation on for a non-boolean value', () => {
    for (const css of ['off', 0, null]) {
      expect(resolveSettings({ diagnostics: { css } }).diagnostics.css).toBe(true);
    }
  });

  it('takes the default delay for a negative, infinite or non-numeric one', () => {
    for (const debounceMs of [-1, Infinity, NaN, '300', null]) {
      expect(resolveSettings({ diagnostics: { debounceMs } }).diagnostics.debounceMs).toBe(150);
    }
    expect(resolveSettings({ diagnostics: { debounceMs: 1200 } }).diagnostics.debounceMs).toBe(1200);
  });

  it('takes typeCheck off for an unknown level', () => {
    for (const typeCheck of ['on', true, 1, null]) {
      expect(resolveSettings({ diagnostics: { typeCheck } }).diagnostics.typeCheck).toBe('off');
    }
    expect(resolveSettings({ diagnostics: { typeCheck: 'warning' } }).diagnostics.typeCheck).toBe('warning');
  });

  it('knows only the new names: old ones are resolved by the client', () => {
    expect(resolveSettings({ enableDiagnostics: false, diagnosticDelay: 500 })).toEqual(DEFAULT_SETTINGS);
  });
});

describe('SettingsStore', () => {
  it('asks the client for the section of the deepest workspace folder, once', async () => {
    const { connection, getConfiguration } = connectionAnswering(({ scopeUri }) => ({
      diagnostics: { accessibility: scopeUri !== FOLDERS[1].uri },
    }));
    const store = new SettingsStore({
      connection,
      clientCapabilities: { workspace: { configuration: true } },
      workspaceFolders: FOLDERS,
    });

    expect((await store.get(uri('/work/a/nested/x.component.js'))).diagnostics.accessibility).toBe(false);
    expect((await store.get(uri('/work/a/y.component.js'))).diagnostics.accessibility).toBe(true);
    await store.get(uri('/work/a/z.component.js'));
    expect(getConfiguration).toHaveBeenCalledTimes(2);
    expect(getConfiguration).toHaveBeenCalledWith({ section: 'avenx', scopeUri: FOLDERS[1].uri });

    // Outside every folder, and for non-file URIs: unscoped.
    await store.get('untitled:1');
    expect(getConfiguration).toHaveBeenLastCalledWith({ section: 'avenx' });
  });

  it('asks again after a change and tells the listeners', async () => {
    let accessibility = true;
    const { connection } = connectionAnswering(() => ({ diagnostics: { accessibility } }));
    const store = new SettingsStore({ connection, clientCapabilities: { workspace: { configuration: true } } });
    const listener = vi.fn();
    store.onDidChange(listener);

    expect((await store.get()).diagnostics.accessibility).toBe(true);
    accessibility = false;
    expect((await store.get()).diagnostics.accessibility).toBe(true); // cached
    store.changed(null);
    expect(listener).toHaveBeenCalledTimes(1);
    expect((await store.get()).diagnostics.accessibility).toBe(false);
  });

  it('uses the pushed settings when the client cannot be asked', async () => {
    const store = new SettingsStore({ connection: {}, clientCapabilities: {} });
    expect(await store.get('file:///x')).toEqual(DEFAULT_SETTINGS);
    store.changed({ avenx: { diagnostics: { componentTagNaming: false } } });
    expect((await store.get('file:///x')).diagnostics.componentTagNaming).toBe(false);
  });

  it('peeks at the settings last read, without waiting', async () => {
    let debounceMs = 300;
    const { connection, getConfiguration } = connectionAnswering(() => ({ diagnostics: { debounceMs } }));
    const store = new SettingsStore({
      connection,
      clientCapabilities: { workspace: { configuration: true } },
      workspaceFolders: FOLDERS,
    });
    const file = uri('/work/a/x.component.js');

    // Nothing read yet: the defaults, and a read starts.
    expect(store.peek(file)).toBe(DEFAULT_SETTINGS);
    expect(getConfiguration).toHaveBeenCalledTimes(1);
    await store.get(file);
    expect(store.peek(file).diagnostics.debounceMs).toBe(300);

    // After a change: the previous values until the new ones are read.
    debounceMs = 0;
    store.changed(null);
    expect(store.peek(file).diagnostics.debounceMs).toBe(300);
    await store.get(file);
    expect(store.peek(file).diagnostics.debounceMs).toBe(0);
  });

  it('falls back to the defaults when the request fails', async () => {
    const warn = vi.fn();
    const connection = { workspace: { getConfiguration: () => Promise.reject(new Error('nope')) } };
    const store = new SettingsStore({
      connection,
      clientCapabilities: { workspace: { configuration: true } },
      logger: { warn },
    });
    expect(await store.get()).toEqual(DEFAULT_SETTINGS);
    expect(warn).toHaveBeenCalled();
  });

  it('forgets cached folders when the workspace folders change', async () => {
    const { connection, getConfiguration } = connectionAnswering(() => ({}));
    const store = new SettingsStore({ connection, clientCapabilities: { workspace: { configuration: true } } });
    await store.get(uri('/work/a/x.js'));
    store.setWorkspaceFolders(FOLDERS);
    await store.get(uri('/work/a/x.js'));
    expect(getConfiguration).toHaveBeenLastCalledWith({ section: 'avenx', scopeUri: FOLDERS[0].uri });
  });

  it('keeps notifying when a listener throws', () => {
    const error = vi.fn();
    const store = new SettingsStore({ logger: { error } });
    const second = vi.fn();
    store.onDidChange(() => {
      throw new Error('boom');
    });
    store.onDidChange(second);
    store.changed({});
    expect(second).toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });
});
