// TypeScript's type errors in action bodies and expressions, opt-in with
// `avenx.diagnostics.typeCheck` (#39).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { CodeActionRequest, DiagnosticSeverity, DidChangeConfigurationNotification } from 'vscode-languageserver/node';
import { afterEach, describe, expect, it } from 'vitest';
import { SUPPRESSED_CODES } from '../../src/javascript/suppressed.js';
import { waitFor } from '../helpers/lsp.js';
import { startProject } from '../helpers/project.js';

const FILE = 'src/components/typed/typed.component.js';
const TEXT = `<state items="[]" config="{}" count="0" />

<action name="run">
    "abc".foo();
    items.push(1);
    config.mode = 'dark';
    // @ts-ignore
    "abc".bar();
</action>

<p @click="run()">{{ count.toFixed(2) }} {{ undeclaredThing }}</p>
`;

let session;
afterEach(async () => {
  await session?.close();
  session = undefined;
});

/**
 * Starts the server with `avenx` settings the test may change, and opens the component.
 * @param {object} diagnostics `avenx.diagnostics`.
 */
async function start(diagnostics) {
  const settings = { diagnostics };
  session = await startProject({ settings });
  mkdirSync(dirname(session.fixture.path(FILE)), { recursive: true });
  writeFileSync(session.fixture.path(FILE), TEXT);
  const { uri } = await session.openFixture(FILE);
  return {
    uri,
    settings,
    /** The type-check diagnostics, once the check has run. */
    typeErrors: async () => (await session.diagnostics(uri)).filter((d) => d.source === 'avenx(ts)'),
  };
}

/**
 * @param {string} uri
 * @param {(diagnostics: object[]) => boolean} until
 */
async function diagnosticsWhen(uri, until) {
  let diagnostics = [];
  await waitFor(async () => until((diagnostics = await session.diagnostics(uri))), 15000);
  return diagnostics;
}

describe('avenx.diagnostics.typeCheck', { timeout: 30000 }, () => {
  it('is off by default', async () => {
    const { uri } = await start(undefined);
    const diagnostics = await diagnosticsWhen(uri, (all) => all.some((d) => d.code === 'AVX_W03'));
    expect(diagnostics.filter((d) => d.source === 'avenx(ts)')).toEqual([]);
  });

  it('reports a type error in an action body, and an undeclared name only as AVX_W03', async () => {
    const { uri } = await start({ typeCheck: 'warning' });
    const diagnostics = await diagnosticsWhen(uri, (all) => all.some((d) => d.source === 'avenx(ts)'));
    const typeErrors = diagnostics.filter((d) => d.source === 'avenx(ts)');
    expect(typeErrors).toEqual([
      {
        range: { start: { line: 3, character: 10 }, end: { line: 3, character: 13 } },
        severity: DiagnosticSeverity.Warning,
        code: 'TS2339',
        codeDescription: {
          href: 'https://github.com/Avenx-JS/language-server/tree/main/packages/server#type-checking',
        },
        source: 'avenx(ts)',
        message: `Property 'foo' does not exist on type '"abc"'.`,
      },
    ]);
    // `[]` and `{}` are filled later: no `never[]` / `{}` errors. `undeclaredThing` in the template is
    // avenx-core's AVX_W03, not TS2304 too.
    expect(diagnostics.filter((d) => d.code === 'AVX_W03')).toHaveLength(1);
    expect(diagnostics.some((d) => d.code === 'TS2304')).toBe(false);
  });

  it('reports errors with severity error when asked', async () => {
    const { typeErrors } = await start({ typeCheck: 'error' });
    let errors = [];
    await waitFor(async () => (errors = await typeErrors()).length > 0, 15000);
    expect(errors.map((d) => [d.code, d.severity])).toEqual([['TS2339', DiagnosticSeverity.Error]]);
  });

  it('turns on and off without restart', async () => {
    const { uri, settings, typeErrors } = await start({ typeCheck: 'off' });
    await diagnosticsWhen(uri, (all) => all.some((d) => d.code === 'AVX_W03'));
    expect(await typeErrors()).toEqual([]);

    settings.diagnostics = { typeCheck: 'warning' };
    await session.client.sendNotification(DidChangeConfigurationNotification.type, { settings: null });
    await waitFor(async () => (await typeErrors()).length === 1, 15000);

    settings.diagnostics = { typeCheck: 'off' };
    await session.client.sendNotification(DidChangeConfigurationNotification.type, { settings: null });
    await waitFor(async () => (await typeErrors()).length === 0, 15000);
  });

  it('offers no quick fix that would write a TypeScript code into avenx.config.json', async () => {
    const { uri, typeErrors } = await start({ typeCheck: 'warning' });
    let errors = [];
    await waitFor(async () => (errors = await typeErrors()).length > 0, 15000);
    const actions = await session.request(CodeActionRequest.type, {
      textDocument: { uri },
      range: errors[0].range,
      context: { diagnostics: errors },
    });
    expect((actions ?? []).filter((action) => /Disable TS/.test(action.title))).toEqual([]);
  });
});

describe('the fixture project', () => {
  it('gets no type error on any component or page', async () => {
    session = await startProject({ settings: { diagnostics: { typeCheck: 'error' } } });
    const files = session.fixture.files().filter((file) => /\.(component|page)\.js$/.test(file));
    expect(files.length).toBeGreaterThan(3);
    // A file whose check ran has AVX diagnostics or an empty list; wait until TypeScript has answered once.
    const { uri: first } = await session.openFixture(files[0]);
    await waitFor(async () => {
      await session.diagnostics(first);
      const status = await session.request('avenx/status', { uri: first });
      return status.project.typescript.loaded;
    }, 15000);
    for (const file of files) {
      const { uri } = await session.openFixture(file);
      const typeErrors = (await session.diagnostics(uri)).filter((d) => d.source === 'avenx(ts)');
      expect(typeErrors, file).toEqual([]);
    }
  }, 60000);
});

describe('suppressed codes', () => {
  it('give a reason for each', () => {
    for (const [code, reason] of SUPPRESSED_CODES) {
      expect(Number.isInteger(code)).toBe(true);
      expect(reason.length).toBeGreaterThan(10);
    }
  });
});
