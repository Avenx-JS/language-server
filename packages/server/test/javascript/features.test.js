// JavaScript completion, hover and signature help over LSP (#37): TypeScript's
// answers merged with the Avenx ones, filtered by avenx-core's rules.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  CompletionRequest,
  CompletionResolveRequest,
  HoverRequest,
  InsertTextFormat,
  SignatureHelpRequest,
} from 'vscode-languageserver/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cursorIn, startProject } from '../helpers/project.js';
import { waitFor } from '../helpers/lsp.js';

const FILE = 'src/components/shop/shop.component.js';
const TEXT = `import { helpers } from '../../lib/helpers.js';

<state count="0" items="[{ id: 1, name: 'apple' }]" />

<computed name="total" value="count * 2" />

<action name="load">
    console.log(count);
    const biggest = Math.max(1, 2);
    const first = items.slice(0, 1);
    fetch('/api/items');
    helpers.shout('hi');
</action>

<div>
    <p>{{ console.log(items.length) }}</p>
    <@for item in items>
        <i>{{ item.name }}</i>
    </@for>
    <button @click="load()">{{ total }}</button>
    <span>{{ count }}</span>
</div>
`;
const HELPERS = `export const helpers = {
  /** Upper-cases a word and adds "!". */
  shout(word) {
    return \`\${word.toUpperCase()}!\`;
  },
};
`;

/** Statement keywords and `await`: never in a template expression. */
const STATEMENT_KEYWORDS = [
  'if',
  'else',
  'for',
  'while',
  'const',
  'let',
  'var',
  'return',
  'function',
  'class',
  'await',
];

let session;
let uri;

/** @param {string} at A snippet of the component with `|` at the cursor. */
const positionOf = (at) => cursorIn(TEXT, at, FILE);

/** @param {string} at */
async function labelsAt(at) {
  const list = await session.request(CompletionRequest.type, { textDocument: { uri }, position: positionOf(at) });
  return list.items.map((item) => item.label);
}

/** @param {string} at */
async function itemsAt(at) {
  return (await session.request(CompletionRequest.type, { textDocument: { uri }, position: positionOf(at) })).items;
}

beforeAll(async () => {
  session = await startProject();
  for (const [file, text] of [
    [FILE, TEXT],
    ['src/lib/helpers.js', HELPERS],
  ]) {
    mkdirSync(dirname(session.fixture.path(file)), { recursive: true });
    writeFileSync(session.fixture.path(file), text);
  }
  ({ uri } = await session.openFixture(FILE));
  // The first JavaScript request starts loading TypeScript and is answered without it.
  await waitFor(async () => (await labelsAt('console.|log(count)')).includes('log'), 15000);
}, 30000);
afterAll(() => session?.close());

describe('completion', () => {
  it('offers console methods in action bodies and template expressions', async () => {
    expect(await labelsAt('console.|log(count)')).toEqual(expect.arrayContaining(['log', 'warn', 'error']));
    expect(await labelsAt('{{ console.|log(items')).toEqual(expect.arrayContaining(['log', 'warn', 'error']));
  });

  it('offers browser globals in action bodies, never eval or Function', async () => {
    const labels = await labelsAt('    f|etch(');
    expect(labels).toEqual(expect.arrayContaining(['fetch', 'window', 'setTimeout', 'Math', 'console', 'count']));
    expect(labels).not.toContain('eval');
    expect(labels).not.toContain('Function');
  });

  it('offers only allowed globals and expression keywords in template expressions', async () => {
    const labels = await labelsAt('{{ c|onsole.log(items');
    expect(labels).toEqual(expect.arrayContaining(['console', 'Math', 'JSON', 'count', 'items', 'total', 'typeof']));
    for (const refused of [
      'fetch',
      'window',
      'document',
      'eval',
      'Function',
      'Reflect',
      'Proxy',
      'Symbol',
      'globalThis',
    ]) {
      expect(labels).not.toContain(refused);
    }
    for (const keyword of STATEMENT_KEYWORDS) {
      expect(labels).not.toContain(keyword);
    }
  });

  it('never offers frame names or the words of the file', async () => {
    for (const at of ['{{ c|onsole.log(items', '    f|etch(', '{{ item.|name }}', '{{ t|otal }}']) {
      const labels = await labelsAt(at);
      expect(labels.filter((label) => label.startsWith('__ax_'))).toEqual([]);
      expect(labels).not.toContain('arguments');
      // Words of the file that name nothing in scope here: TypeScript's `warning` entries.
      expect(labels).not.toContain('apple');
      expect(labels).not.toContain('shout');
    }
  });

  it('completes members of state, loop variables and bridge imports', async () => {
    expect(await labelsAt('items.|length')).toEqual(expect.arrayContaining(['map', 'filter', 'length']));
    expect(await labelsAt('{{ item.|name }}')).toEqual(expect.arrayContaining(['id', 'name']));
    expect(await labelsAt('helpers.|shout')).toEqual(['shout']);
  });

  it('keeps the Avenx item of a name both know', async () => {
    const items = await itemsAt('{{ t|otal }}');
    const total = items.filter((item) => item.label === 'total');
    expect(total).toHaveLength(1);
    expect(total[0].detail).toBe('computed: count * 2');
    const load = items.filter((item) => (item.filterText ?? item.label) === 'load');
    expect(load.map((item) => item.label)).toEqual(['load()']);
  });

  it('places TypeScript items after the Avenx ones and replaces the word at the cursor', async () => {
    const items = await itemsAt('{{ c|onsole.log(items');
    const math = items.find((item) => item.label === 'Math');
    const count = items.find((item) => item.label === 'count');
    expect(math.sortText > count.sortText).toBe(true);
    const line = positionOf('{{ c|onsole.log(items').line;
    expect(math.textEdit.range.start.line).toBe(line);
    expect(math.textEdit.range.end.character - math.textEdit.range.start.character).toBeGreaterThanOrEqual(1);
  });

  it('resolves type and documentation lazily', async () => {
    const shout = (await itemsAt('helpers.|shout')).find((item) => item.label === 'shout');
    expect(shout.detail).toBeUndefined();
    const resolved = await session.request(CompletionResolveRequest.type, shout);
    expect(resolved.detail).toMatch(/shout\(word: any\): string/);
    expect(resolved.documentation.value).toContain('Upper-cases a word');
    const avenx = (await itemsAt('{{ t|otal }}')).find((item) => item.label === 'total');
    expect(await session.request(CompletionResolveRequest.type, avenx)).toEqual(avenx);
  });
});

describe('hover', () => {
  /** @param {string} at */
  const hoverAt = (at) => session.request(HoverRequest.type, { textDocument: { uri }, position: positionOf(at) });

  it("shows TypeScript's type where Avenx has no hover", async () => {
    const hover = await hoverAt('items.le|ngth');
    expect(hover.contents.value).toContain(
      '```js\n(property) Array<{ id: number; name: string; }>.length: number\n```',
    );
    const log = await hoverAt('console.l|og(count)');
    expect(log.contents.value).toMatch(/```js\n\(method\) log\(\.\.\.data: any\[\]\): void\n```/);
  });

  it('appends the inferred type to the Avenx hover of computed values and actions', async () => {
    const total = (await hoverAt('{{ to|tal }}')).contents.value;
    expect(total).toMatch(/^```ts\n\(computed\) total\n```/);
    expect(total).toMatch(/\n\n```js\ntotal: number\n```$/);
    const load = (await hoverAt('@click="lo|ad()"')).contents.value;
    expect(load).toMatch(/^```ts\n\(action\) load\(\)\n```/);
    expect(load).toMatch(/\n\n```js\nload\(event: any\): Promise<void>\n```$/);
  });

  it('adds nothing when the Avenx hover already has the type', async () => {
    expect((await hoverAt('<span>{{ co|unt }}')).contents.value).toBe('```ts\n(state) count: number = 0\n```');
    expect((await hoverAt('{{ console.log(it|ems.length)')).contents.value).not.toContain('```js');
  });

  it("shows TypeScript's type of a name in an action body", async () => {
    const hover = await hoverAt('console.log(co|unt)');
    expect(hover.contents.value).toBe('```js\nlet count: number\n```');
  });
});

describe('signature help', () => {
  it('shows the parameters of the call', async () => {
    const help = await session.request(SignatureHelpRequest.type, {
      textDocument: { uri },
      position: positionOf('Math.max(|1, 2)'),
      context: { triggerKind: 2, triggerCharacter: '(', isRetrigger: false },
    });
    expect(help.signatures[0].label).toBe('max(...values: number[]): number');
    expect(help.signatures[0].parameters[0].label).toEqual([4, 23]);
    expect(help.activeParameter).toBe(0);
    const second = await session.request(SignatureHelpRequest.type, {
      textDocument: { uri },
      position: positionOf('items.slice(0, |1)'),
    });
    expect(second.signatures[0].label).toBe('slice(start?: number, end?: number): { id: number; name: string; }[]');
    expect(second.activeParameter).toBe(1);
  });

  it('has none outside JavaScript', async () => {
    expect(
      await session.request(SignatureHelpRequest.type, { textDocument: { uri }, position: positionOf('<d|iv>') }),
    ).toBeNull();
  });
});

describe('snippets off', () => {
  it('sends no TypeScript snippet', async () => {
    const plain = await startProject({ settings: { completion: { snippets: false } } });
    try {
      mkdirSync(dirname(plain.fixture.path(FILE)), { recursive: true });
      writeFileSync(plain.fixture.path(FILE), TEXT);
      const { uri: shop } = await plain.openFixture(FILE);
      const position = positionOf('console.|log(count)');
      let items = [];
      await waitFor(async () => {
        ({ items } = await plain.request(CompletionRequest.type, { textDocument: { uri: shop }, position }));
        return items.some((item) => item.label === 'log');
      }, 15000);
      expect(items.every((item) => item.insertTextFormat !== InsertTextFormat.Snippet)).toBe(true);
    } finally {
      await plain.close();
    }
  }, 30000);
});
