// Acceptance check of #7: for every avenx-js test fixture, the server reports
// the same codes and lines as `avenx check --json`.
//
// Opt-in, it needs an avenx-js checkout:
//   AVENX_JS_DIR=../avenx-js npm test -- parity
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadAvenxCore } from '../../src/avenx/adapter.js';
import { DiagnosticsService } from '../../src/diagnostics/service.js';
import { DocumentStore } from '../../src/documents/store.js';
import { ProjectModel } from '../../src/project/model.js';
import { pathKey } from '../../src/project/paths.js';
import { walk } from '../../src/project/project.js';

const AVENX_JS_DIR = process.env.AVENX_JS_DIR && resolve(process.env.AVENX_JS_DIR);

/** @returns {string[]} Every project root below avenx-js/test. */
function fixtureRoots() {
  const roots = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !['node_modules', 'dist', '.git'].includes(entry.name)) {
        visit(join(dir, entry.name));
      } else if (entry.name === 'avenx.config.json') {
        roots.push(dir);
      }
    }
  };
  visit(join(AVENX_JS_DIR, 'test'));
  return roots.sort();
}

const key = (file, code, line) => `${pathKey(file)}|${code}|${line ?? '-'}`;

describe.skipIf(!AVENX_JS_DIR)('parity with avenx check --json', () => {
  for (const root of AVENX_JS_DIR ? fixtureRoots() : []) {
    it(
      root.slice(AVENX_JS_DIR.length + 1),
      async () => {
        let output;
        try {
          output = execFileSync(process.execPath, [join(AVENX_JS_DIR, 'bin/avenx.js'), 'check', '--json'], {
            cwd: root,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          });
        } catch (error) {
          output = error.stdout; // exits 1 when it finds something
        }
        const report = JSON.parse(output);
        // Diagnostics without a file have no place in an editor.
        const expected = report.diagnostics
          .filter((d) => d.file)
          .map((d) => key(isAbsolute(d.file) ? d.file : join(root, d.file), d.code, d.line))
          .sort();

        const core = await loadAvenxCore({ dir: AVENX_JS_DIR, version: 'checkout', source: 'workspace' });
        const documents = new DocumentStore();
        const projects = new ProjectModel({ documents, cores: { forRoot: async () => core } });
        await projects.addFolders([{ uri: pathToFileURL(root).href }]);
        const service = new DiagnosticsService({ documents, projects });

        // Open every source file, as an editor with all of them open would.
        const files = [];
        await walk(
          root,
          (path) => /[\\/](dist|node_modules)$/.test(path),
          (path) => {
            if (/\.(js|css)$/.test(path)) {
              files.push(path);
            }
          },
        );
        for (const path of files) {
          documents.open({
            uri: pathToFileURL(path).href,
            languageId: '',
            version: 1,
            text: readFileSync(path, 'utf8'),
          });
        }
        const actual = [];
        for (const path of files) {
          const uri = pathToFileURL(path).href;
          await service.pull(uri);
        }
        for (const path of files) {
          for (const record of service.recordsFor(pathToFileURL(path).href)) {
            // The static checks of avenx-core/tooling (#8) and the server's own
            // checks (AVX_LS*) are not part of avenx check.
            if (record.origin !== 'lint' && record.origin !== 'javascript') {
              actual.push(key(record.file, record.code, record.line));
            }
          }
        }
        service.dispose();
        expect([...new Set(actual)].sort()).toEqual([...new Set(expected)].sort());
      },
      60000,
    );
  }
});
