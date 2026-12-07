// The TypeScript language service on a project's generated component files (#36).
import { LSPErrorCodes, ResponseError } from 'vscode-languageserver/node';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JavaScriptService, VIRTUAL_SUFFIX } from '../../src/javascript/service.js';
import { COUNTER, createWorkspace } from './helpers.js';

const CARD = 'src/components/card/card.component.js';
const COUNTER_FILE = 'src/components/counter/counter.component.js';

let workspace;
beforeEach(async () => {
  workspace = await createWorkspace({
    [COUNTER_FILE]: COUNTER,
    'src/lib/format.js': '/** @param {number} n */\nexport default function format(n) {\n  return `#${n}`;\n}\n',
    [CARD]: `import format from '../../lib/format.js';

<state label="'card'" />

<action name="show">
    console.log(format(1), label);
</action>

<p @click="show()">{{ label }}</p>
`,
    'src/components/card/card.component.css': '.card {}\n',
  });
});
afterEach(() => workspace.dispose());

describe('JavaScriptService', () => {
  it('names the generated file after the component', () => {
    expect(JavaScriptService.fileNameOf('C:\\p\\a.component.js')).toBe(`C:/p/a.component.js${VIRTUAL_SUFFIX}`);
  });

  it('answers in an action body with the state types', async () => {
    workspace.open(COUNTER_FILE);
    expect(await workspace.quickInfo(COUNTER_FILE, 'count = 0;')).toBe('let count: number');
  });

  it('answers in template expressions', async () => {
    workspace.open(COUNTER_FILE);
    expect(await workspace.quickInfo(COUNTER_FILE, 'count }}')).toBe('let count: number');
    expect(await workspace.quickInfo(COUNTER_FILE, 'reset()">')).toMatch(/function reset\(.*\): Promise<void>/);
  });

  it('resolves imports relative to the real component', async () => {
    workspace.open(CARD);
    // The type comes from src/lib/format.js, which TypeScript only finds next to the real component.
    expect(await workspace.quickInfo(CARD, 'format(1)')).toBe('(alias) format(n: number): string\nimport format');
  });

  it('declares the ambient globals and the browser APIs of action bodies, not the DOM library or Node', async () => {
    workspace.open(CARD);
    const uri = workspace.uri(CARD);
    const service = await workspace.registry.serviceFor(uri);
    const names = await service.request(uri, 'completion', null, ({ languageService, fileName, file, document }) => {
      const offset = file.toGenerated(document.text.indexOf('console.log'));
      return languageService.getCompletionsAtPosition(fileName, offset, {}).entries.map((entry) => entry.name);
    });
    expect(names).toEqual(
      expect.arrayContaining(['console', '$emit', 'Math', 'JSON', 'fetch', 'window', 'setTimeout']),
    );
    // No DOM library: its types (HTMLElement, Event, …) are not there; nor Node.
    expect(names).not.toContain('HTMLElement');
    expect(names).not.toContain('process');
    expect(names).not.toContain('require');
    expect(await workspace.quickInfo(CARD, 'log(')).toMatch(/log\(.*\): void/);
  });

  it('follows edits of the open component', async () => {
    workspace.open(COUNTER_FILE);
    expect(await workspace.quickInfo(COUNTER_FILE, 'count = 0;')).toBe('let count: number');
    workspace.change(COUNTER_FILE, COUNTER.replace('count="0"', `count="'zero'"`));
    expect(await workspace.quickInfo(COUNTER_FILE, 'count = 0;')).toBe('let count: string');
  });

  it('reads a closed component from disk and forgets it again', async () => {
    expect(await workspace.quickInfo(COUNTER_FILE, 'count = 0;')).toBe('let count: number');
    const service = await workspace.registry.serviceFor(workspace.uri(COUNTER_FILE));
    service.forget(workspace.uri(COUNTER_FILE));
    expect(
      service.languageService
        .getProgram()
        .getSourceFiles()
        .map((f) => f.fileName),
    ).not.toContain(JavaScriptService.fileNameOf(workspace.fixture.path(COUNTER_FILE)));
  });

  it('answers null for files without a generated file', async () => {
    const service = await workspace.registry.serviceOf(workspace.project());
    const run = () => 'ran';
    expect(await service.request(workspace.uri('src/components/card/card.component.css'), 'x', null, run)).toBeNull();
    expect(await service.request(workspace.uri('src/lib/format.js'), 'x', null, run)).toBeNull();
    expect(await service.request(workspace.uri('src/components/gone.component.js'), 'x', null, run)).toBeNull();
    expect(await service.request('untitled:Untitled-1', 'x', null, run)).toBeNull();
  });

  it('turns a cancelled request into RequestCancelled', async () => {
    workspace.open(CARD);
    const request = workspace.quickInfo(CARD, 'label);', { token: { isCancellationRequested: true } });
    await expect(request).rejects.toBeInstanceOf(ResponseError);
    await expect(request).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
    const service = await workspace.registry.serviceFor(workspace.uri(CARD));
    expect(service.broken).toBe(false);
  });

  it('marks itself broken when TypeScript throws, and refuses requests once disposed', async () => {
    const uri = workspace.open(CARD);
    const service = await workspace.registry.serviceFor(uri);
    await expect(
      service.request(uri, 'crash', null, () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(service.broken).toBe(true);
    service.dispose();
    service.dispose();
    await expect(service.request(uri, 'x', null, () => 1)).rejects.toThrow(/disposed/);
  });
});
