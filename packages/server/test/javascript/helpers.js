// A JavaScript registry over a temporary Avenx project, without an LSP connection.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { AvenxCoreResolver } from '../../src/avenx/adapter.js';
import { DocumentStore } from '../../src/documents/store.js';
import { JavaScriptRegistry } from '../../src/javascript/registry.js';
import { ProjectModel } from '../../src/project/model.js';
import { createFixture } from '../helpers/fixture.js';

export const COUNTER = `<state count="0" />

<action name="reset">
    count = 0;
</action>

<div>
    <p>{{ count }}</p>
    <button @click="reset()">Reset</button>
</div>
`;

/** Whether TypeScript's compiler has been loaded into this process. */
export function typescriptLoaded() {
  return Object.keys(createRequire(import.meta.url).cache).some((path) =>
    /[\\/]typescript[\\/]lib[\\/]typescript\.js$/.test(path),
  );
}

/**
 * A workspace with one project (`avenx.config.json` and `files`), its stores
 * and a JavaScript registry.
 * @param {Record<string, string | object>} files
 * @param {Partial<ConstructorParameters<typeof JavaScriptRegistry>[0]>} [options]
 */
export async function createWorkspace(files, options = {}) {
  const fixture = createFixture({ 'avenx.config.json': {}, ...files });
  const logs = [];
  const logger = Object.fromEntries(
    ['error', 'warn', 'info', 'debug', 'log'].map((level) => [level, (message) => logs.push({ level, message })]),
  );
  const documents = new DocumentStore({ logger });
  const cores = new AvenxCoreResolver({ logger });
  const projects = new ProjectModel({ documents, logger, cores });
  await projects.addFolders([{ uri: fixture.uri('') }]);
  const registry = new JavaScriptRegistry({ documents, projects, cores, logger, ...options });
  const versions = new Map();

  const workspace = {
    fixture,
    logs,
    documents,
    projects,
    registry,
    uri: (file) => fixture.uri(file),
    /** The project of the workspace's root. */
    project: () => projects.projectFor(fixture.uri('avenx.config.json')),

    /** Opens a file with its text on disk, or `text`. */
    open(file, text) {
      const uri = fixture.uri(file);
      const content = text ?? readFileSync(fixture.path(file), 'utf8');
      versions.set(uri, 1);
      documents.open({ uri, languageId: 'avenx', version: 1, text: content });
      return uri;
    },

    /** Replaces an open file's text. */
    change(file, text) {
      const uri = fixture.uri(file);
      const version = versions.get(uri) + 1;
      versions.set(uri, version);
      documents.change({ uri, version }, [{ text }]);
    },

    close: (file) => documents.close(fixture.uri(file)),

    /**
     * TypeScript's quick info (as one string) at the first occurrence of
     * `needle` in the file, `delta` characters into it.
     */
    async quickInfo(file, needle, { delta = 0, token } = {}) {
      const uri = fixture.uri(file);
      const service = await registry.serviceFor(uri);
      return service.request(uri, 'quickInfo', token, ({ ts, languageService, fileName, file: virtual, document }) => {
        const offset = document.text.indexOf(needle);
        if (offset < 0) throw new Error(`${needle} is not in ${file}`);
        const info = languageService.getQuickInfoAtPosition(fileName, virtual.toGenerated(offset + delta));
        return info ? ts.displayPartsToString(info.displayParts) : null;
      });
    },

    dispose() {
      registry.dispose();
      fixture.dispose();
    },
  };
  return workspace;
}
