#!/usr/bin/env node
/**
 * Proof of concept for docs/design/javascript-in-components.md (option A):
 * one virtual JavaScript file per component, the TypeScript language service
 * on it, results mapped back to the component.
 *
 *   node docs/design/javascript-poc/poc.mjs
 *
 * It answers, for the component below: completion after `console.` and after
 * `item.text.` (string methods), hover on a state key in an action body and
 * on a computed value in the template, the syntax error in the action body (at
 * its place in the component), and whether restricted globals (`window`,
 * `fetch`, …) are offered. It also times a cold start and a warm request after
 * an edit. Nothing here is server code; see the design doc's follow-ups.
 */
import ts from 'typescript';
import { AvenxCoreResolver, loadLanguageMetadata } from '../../../packages/server/src/avenx/adapter.js';
import { collectSymbols } from '../../../packages/server/src/completion/symbols.js';
import { AvenxDocument } from '../../../packages/server/src/documents/document.js';
import { getRegions } from '../../../packages/server/src/regions/model.js';
import { readForHeader, VirtualDocument } from '../../../packages/server/src/regions/virtual.js';

/** The component. Its action body ends in `console.`, as while typing. */
const COMPONENT = `<state items="[{ id: 1, text: 'Write the spike', done: false }]" draft="" />

<computed name="open" value="items.filter((item) => !item.done).length" />

<action name="add">
  const text = draft.trim();
  if (!text) return;
  items.push({ id: Date.now(), text, done: false });
  draft = '';
  console.
</action>

<div>
  <input data-ax-bind="draft" />
  <button @click="add()">Add</button>
  <p>{{ open }} open</p>
  <ul>
    <@for item in items>
      <li>{{ item.text.toUpperCase() }}</li>
    </@for>
  </ul>
</div>
`;

/**
 * What an action body and an expression can name besides the component's own
 * names. Only the ES library is loaded (no DOM, no Node): what avenx-core
 * refuses (`window`, `fetch`, `setTimeout`, … see RESTRICTED_GLOBALS in
 * avenx-core's expression/ops.js) is then not there to offer, and `console`,
 * which it allows, is declared here.
 */
const AMBIENT = `
declare var console: {
  log(...data: any[]): void; info(...data: any[]): void; warn(...data: any[]): void;
  error(...data: any[]): void; debug(...data: any[]): void; table(data: any): void;
};
/** Dispatches a component event to the parent. */
declare function $emit(event: string, detail?: unknown): void;
declare var props: Record<string, any>;
declare var $refs: Record<string, any>;
`;

// ---- the virtual file ----

/** Builds a text from frame strings and copied spans of the component. */
class Builder {
  /** @param {string} source The component text. */
  constructor(source) {
    this.source = source;
    this.text = '';
    this.segments = [];
  }

  /**
   * @param {string} frame Text of the virtual file only.
   * @returns {this}
   */
  add(frame) {
    this.text += frame;
    return this;
  }

  /**
   * @param {number} start Of the span in the component.
   * @param {number} end Past it.
   * @returns {this}
   */
  copy(start, end) {
    this.segments.push({ generatedStart: this.text.length, sourceStart: start, length: end - start });
    this.text += this.source.slice(start, end);
    return this;
  }
}

/**
 * The component as one JavaScript file:
 * - each state key a `let` with its value as the compiler reads it (so the
 *   type is inferred), each computed value a `const` of its expression;
 * - each action a function; its body, verbatim, in an `async function` whose
 *   `this` is the component, where free names are the state keys above, as in
 *   avenx-core's action codegen;
 * - every template expression in one function, `<@for>` as `for … of` so the
 *   loop variable has its type, event handlers as `(event) => { … }`.
 * @param {import('../../../packages/server/src/regions/model.js').RegionMap} map The component's regions.
 * @param {object} parser avenx-core's markup parser (for `readStateValue`).
 * @param {ReadonlyArray<string>} hooks Lifecycle actions.
 * @returns {VirtualDocument}
 */
function virtualFile(map, parser, hooks) {
  const { text } = map;
  const symbols = collectSymbols(map, hooks);
  const out = new Builder(text);
  const stateRegion = map.regions.find((region) => region.type === 'declaration' && region.kind === 'state');
  const stateKeys = [];
  for (const attribute of stateRegion?.element.attributes ?? []) {
    const raw = attribute.valueStart === -1 ? '' : text.slice(attribute.valueStart, attribute.valueEnd);
    out.add(`let ${attribute.name} = ${JSON.stringify(parser.readStateValue(raw).value)};\n`);
    stateKeys.push(attribute.name);
  }
  for (const region of map.regions) {
    for (const child of region.children) {
      if (child.kind === 'computed') {
        const name = child.element.attributes.find((a) => a.name === 'name');
        out
          .add(`const ${text.slice(name.valueStart, name.valueEnd)} = (`)
          .copy(child.start, child.end)
          .add(');\n');
      }
    }
  }
  for (const action of symbols.actions) {
    out.add(`function ${action.name}(...args) {}\n`);
  }
  const members = [
    `state: { ${stateKeys.map((key) => `${key}: typeof ${key}`).join('; ')} }`,
    ...symbols.computed.map((symbol) => `${symbol.name}: typeof ${symbol.name}`),
    ...symbols.actions.map((symbol) => `${symbol.name}: typeof ${symbol.name}`),
    'props: Record<string, any>',
    '$refs: Record<string, any>',
  ];
  out.add(`/** @typedef {{ ${members.join('; ')} }} Component */\n`);

  for (const region of map.regions) {
    for (const child of region.children) {
      if (child.type === 'actionBody') {
        out
          .add('/** @this {Component} */\nasync function __axBody(...args) {\n')
          .copy(child.start, child.end)
          .add('\n}\n');
      }
    }
  }

  out.add('/** @this {Component} */\nfunction __axTemplate() {\n');
  const loops = [];
  const children = map.regions
    .filter((region) => region.type === 'template')
    .flatMap((region) => region.children)
    .sort((a, b) => a.start - b.start);
  for (const child of children) {
    while (loops.length && loops.at(-1) <= child.start) {
      loops.pop();
      out.add('}\n');
    }
    if (child.kind === 'forHeader') {
      const header = readForHeader(text, child.start, child.end);
      out.add('for (const ').copy(header.item.start, header.item.end).add(' of (');
      out.copy(header.list.start, header.list.end).add(')) {\n');
      loops.push(child.element.end);
    } else if (child.kind === 'event') {
      out.add('((event) => {\n').copy(child.start, child.end).add('\n});\n');
    } else {
      out.add('(\n').copy(child.start, child.end).add('\n);\n');
    }
  }
  out.add('}\n'.repeat(loops.length + 1));
  return new VirtualDocument(out.text, out.segments);
}

/**
 * What avenx-core refuses in an expression or action body that the ES library
 * still declares (its RESTRICTED_GLOBALS and DYNAMIC_CODE_GLOBALS, minus what
 * the DOM and Node libraries would add, which are not loaded).
 */
const REFUSED = new Set(['eval', 'Function', 'Reflect', 'Proxy', 'Symbol', 'globalThis', 'structuredClone']);

/** Names the frame adds, never offered. */
const FRAME_NAME = /^__ax/;

/**
 * The source offset of a virtual one; inside the frame, the end of the copied
 * span before it (without trailing whitespace), where a parser that ran out of
 * input points.
 * @param {VirtualDocument} virtual The virtual file.
 * @param {string} source The component text.
 * @param {number} offset In the virtual file.
 * @returns {number | null}
 */
function toSourceNear(virtual, source, offset) {
  const exact = virtual.toSource(offset);
  if (exact !== null) return exact;
  const before = virtual.segments.filter((s) => s.generatedStart + s.length <= offset).at(-1);
  if (!before) return null;
  let end = before.sourceStart + before.length;
  while (end > before.sourceStart && /\s/.test(source[end - 1])) end--;
  return end;
}

// ---- the language service ----

const FILE = '/component/todo-list.component.avenx.js';
const GLOBALS = '/component/avenx-globals.d.ts';

/**
 * A language service over in-memory files (and the TypeScript libraries on disk).
 * @param {Map<string, { text: string, version: number }>} files By name; versions bump on change.
 * @returns {ts.LanguageService}
 */
function languageService(files) {
  const options = {
    allowJs: true,
    checkJs: false,
    noEmit: true,
    target: ts.ScriptTarget.ES2023,
    lib: ['lib.es2023.d.ts'],
    types: [],
  };
  const host = {
    getScriptFileNames: () => [...files.keys()],
    getScriptVersion: (name) => String(files.get(name)?.version ?? 0),
    getScriptSnapshot: (name) => {
      const own = files.get(name);
      if (own) return ts.ScriptSnapshot.fromString(own.text);
      const text = ts.sys.readFile(name);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => '/component',
    getCompilationSettings: () => options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (name) => files.has(name) || ts.sys.fileExists(name),
    readFile: (name) => files.get(name)?.text ?? ts.sys.readFile(name),
  };
  return ts.createLanguageService(host, ts.createDocumentRegistry());
}

// ---- run ----

const at = (needle, after = needle) => COMPONENT.indexOf(needle) + after.length;
const lineCol = (document, offset) => {
  const { line, character } = document.positionAt(offset);
  return `${line + 1}:${character + 1}`;
};

const started = performance.now();
const parser = (await new AvenxCoreResolver({ preferWorkspace: false }).bundled()).markupParser;
const hooks = (await loadLanguageMetadata('/nowhere')).lifecycleHooks;
const document = new AvenxDocument({ uri: 'file:///component/todo-list.component.js', text: COMPONENT, version: 1 });
const virtual = virtualFile(getRegions(document, parser), parser, hooks);
const files = new Map([
  [FILE, { text: virtual.text, version: 1 }],
  [GLOBALS, { text: AMBIENT, version: 1 }],
]);
const service = languageService(files);

// In a JavaScript file TypeScript appends every word of the file as a
// `warning` entry; those, the frame's names and refused globals are dropped.
const completions = (offset) =>
  (service.getCompletionsAtPosition(FILE, virtual.toGenerated(offset), {})?.entries ?? [])
    .filter((entry) => entry.kind !== ts.ScriptElementKind.warning)
    .map((entry) => entry.name)
    .filter((name) => !FRAME_NAME.test(name) && !REFUSED.has(name));
const hover = (offset) => {
  const info = service.getQuickInfoAtPosition(FILE, virtual.toGenerated(offset));
  return info && ts.displayPartsToString(info.displayParts);
};

const report = {};
report['completion after `console.` (action body)'] = completions(at('console.')).slice(0, 8);
const coldMs = Math.round(performance.now() - started);
report['completion after `item.text.` (template, loop variable)'] = completions(
  at('item.text.toUpperCase', 'item.text.'),
)
  .filter((name) => /^(to|trim|slice|includes|split)/.test(name))
  .slice(0, 8);
report['hover `draft` (action body)'] = hover(at('draft.trim', 'dr'));
report['hover `items` (action body)'] = hover(at('items.push', 'it'));
report['hover `open` (template)'] = hover(at('{{ open', '{{ op'));
report['hover `item` (template)'] = hover(at('{{ item.text', '{{ it'));
const globals = completions(at('const text = ', 'const text = '));
report['globals offered in an action body'] = [
  'console',
  'Math',
  'JSON',
  'Date',
  'items',
  'draft',
  'open',
  '$emit',
].filter((name) => globals.includes(name));
report['restricted globals offered'] = ['window', 'document', 'fetch', 'localStorage', 'setTimeout', 'eval'].filter(
  (name) => globals.includes(name),
);
report['syntax errors, at their place in the component'] = service.getSyntacticDiagnostics(FILE).map((d) => {
  const source = toSourceNear(virtual, COMPONENT, d.start);
  return `${source === null ? 'frame' : lineCol(document, source)} ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;
});

// Warm: an edit (the body completed), then the same requests again.
const edited = COMPONENT.replace('console.\n', 'console.log(text);\n');
const editedDocument = new AvenxDocument({ uri: document.uri, text: edited, version: 2 });
const t1 = performance.now();
const editedVirtual = virtualFile(getRegions(editedDocument, parser), parser, hooks);
files.set(FILE, { text: editedVirtual.text, version: 2 });
const warmSyntax = service.getSyntacticDiagnostics(FILE).length;
service.getCompletionsAtPosition(FILE, editedVirtual.toGenerated(edited.indexOf('item.text.') + 10), {});
const warmMs = Math.round(performance.now() - t1);

report['syntax errors after the edit'] = warmSyntax;
report.timing = {
  'cold start to first completion (ms)': coldMs,
  'edit, regenerate, diagnostics + completion (ms)': warmMs,
};
report['heap used (MB)'] = Math.round(process.memoryUsage().heapUsed / 1e6);

for (const [question, answer] of Object.entries(report)) {
  console.log(`${question}:\n  ${JSON.stringify(answer)}`);
}
if (process.argv.includes('--virtual')) {
  console.log(`\n---- virtual file ----\n${virtual.text}`);
}
