import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { AvenxCoreResolver, loadLanguageMetadata } from '../../src/avenx/adapter.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { computeHover, toPlainText, typeOf } from '../../src/hover/hover.js';
import { getRegions } from '../../src/regions/model.js';

const ROOT = resolve('/p');
const CARD_URI = pathToFileURL(resolve(ROOT, 'src/components/card.component.js')).href;

let core;
let metadata;

beforeAll(async () => {
  core = await new AvenxCoreResolver({ preferWorkspace: false }).bundled();
  metadata = await loadLanguageMetadata('/nowhere');
});

/**
 * The hover at the `^` in `source`.
 * @param {string} source
 * @param {object} [options]
 * @param {string} [options.uri]
 * @param {Record<string, string>} [options.files] Other files by path suffix.
 * @param {object[]} [options.diagnostics]
 */
async function hoverAt(source, { uri = CARD_URI, files = {}, diagnostics = [] } = {}) {
  const offset = source.indexOf('^');
  const text = source.replace('^', '');
  const document = new AvenxDocument({ uri, text, version: 1 });
  const read = (path) => {
    const key = Object.keys(files).find((suffix) => path.replace(/\\/g, '/').endsWith(suffix));
    return key === undefined ? null : files[key];
  };
  const result = await computeHover({
    document,
    offset,
    map: getRegions(document, core.markupParser),
    parser: core.markupParser,
    metadata,
    root: ROOT,
    components: async () => [
      { name: 'UserCard', source: 'component', path: resolve(ROOT, 'src/components/user-card.component.js') },
      { name: 'VirtualList', source: 'builtin' },
    ],
    readText: async (path) => read(path),
    explain: (code) => core.explain(code),
    diagnostics,
  });
  return result && { ...result, text: text.slice(result.start, result.end) };
}

describe('hover on names', () => {
  it('shows the initial value and type of a state key in {{ }}', async () => {
    const hover = await hoverAt('<state count="0" />\n<p>{{ co^unt }}</p>');
    expect(hover.text).toBe('count');
    expect(hover.markdown).toContain('(state) count: number = 0');
  });

  it('infers the type as the compiler coerces the value', async () => {
    const source =
      '<state title="Home" open="false" tags=\'["a", "b"]\' user="{ name: \'J\', age: 3 }" />\n<p>{{ ^X }}</p>';
    const markdownOf = async (name) => (await hoverAt(source.replace('^X', `^${name}`))).markdown;
    expect(await markdownOf('title')).toContain('title: string = "Home"');
    expect(await markdownOf('open')).toContain('open: boolean = false');
    expect(await markdownOf('tags')).toContain('tags: string[]');
    expect(await markdownOf('user')).toContain('user: { name: string; age: number }');
  });

  it('uses the JSDoc @type and description of a state key', async () => {
    const hover = await hoverAt(
      '<state\n  /** The visitor. @type {string | null} */\n  name="Alice"\n/>\n<p>{{ state.na^me }}</p>',
    );
    expect(hover.markdown).toContain('(state) name: string | null = "Alice"');
    expect(hover.markdown).toContain('The visitor.');
  });

  it('shows the state key when hovering it in <state>', async () => {
    expect((await hoverAt('<state co^unt="0" />')).markdown).toContain('count: number = 0');
  });

  it("shows a computed value's expression", async () => {
    const hover = await hoverAt('<state a="1" />\n<computed name="double" value="a * 2" />\n<p>{{ dou^ble }}</p>');
    expect(hover.markdown).toContain('(computed) double');
    expect(hover.markdown).toContain('a * 2');
  });

  it("shows an action's signature and first lines", async () => {
    const body = Array.from({ length: 8 }, (_, i) => `  const v${i} = args[${i}];`).join('\n');
    const hover = await hoverAt(`<action name="greet">\n${body}\n</action>\n<button @click="gr^eet(1)">x</button>`);
    expect(hover.markdown).toContain('(action) greet(...args)');
    expect(hover.markdown).toContain('const v0 = args[0];');
    expect(hover.markdown).not.toContain('v7');
  });

  it("shows a resource's handler and poll interval", async () => {
    const hover = await hoverAt(
      '<resource name="posts" handler="fetch(\'/api\')" pollInterval="5000" />\n<p>{{ po^sts }}</p>',
    );
    expect(hover.markdown).toContain("fetch('/api')");
    expect(hover.markdown).toContain('`5000` ms');
  });

  it('shows loop variables and refs, and nothing for other members', async () => {
    expect((await hoverAt('<@for item in items>{{ it^em }}</@for>')).markdown).toContain('Bound by');
    const ref = await hoverAt('<input data-ax-ref="field" />\n<button @click="$refs.fi^eld.focus()">x</button>');
    expect(ref.markdown).toContain('(ref) field');
    expect(await hoverAt('<state count="0" />\n<p>{{ other.co^unt }}</p>')).toBeNull();
  });

  it('leaves bare names in actions to JavaScript, but resolves state. there', async () => {
    const source = '<state count="0" />\n<action name="inc">\n  ^X++;\n</action>';
    expect(await hoverAt(source.replace('^X', 'co^unt'))).toBeNull();
    expect((await hoverAt(source.replace('^X', 'state.co^unt'))).markdown).toContain('count: number');
  });
});

describe('hover on tags and attributes', () => {
  it('describes declaration tags and blocks with a documentation link', async () => {
    const state = await hoverAt('<sta^te count="0" />');
    expect(state.markdown).toContain('`<state>` · Avenx declaration');
    expect(state.markdown).toContain('(https://docs.avenx-js.com/core-concepts/components/)');
    const block = await hoverAt('<@i^f ok>\n</@if>');
    expect(block.text).toBe('@if');
    expect(block.markdown).toContain('(https://docs.avenx-js.com/core-concepts/templates/)');
    expect((await hoverAt('<@if ok>\n</@i^f>')).text).toBe('@if');
  });

  it('describes events and directives', async () => {
    const click = await hoverAt('<button @cli^ck="go()">x</button>');
    expect(click.markdown).toContain('`@click` · Avenx event');
    expect(click.markdown).toContain('core-concepts/events/');
    expect((await hoverAt('<p data-ax-sh^ow="ok">x</p>')).markdown).toContain('Avenx directive');
    expect((await hoverAt('<p data-ax-r^ef="x">x</p>')).markdown).toContain('core-concepts/directives/');
  });

  it('shows the file, state and props of a child component', async () => {
    const hover = await hoverAt('<User^Card name="a" />', {
      files: {
        'user-card.component.js': '<state open="false" />\n<p>{{ props.name }} {{ this.props.role }}</p>',
      },
    });
    expect(hover.markdown).toContain('`src/components/user-card.component.js`');
    expect(hover.markdown).toContain('open: boolean = false');
    expect(hover.markdown).toContain('Props: `name`, `role`');
    expect((await hoverAt('<Virtual^List />')).markdown).toContain('api-reference/virtuallist/');
  });
});

describe('hover on @css', () => {
  const files = {
    'card.component.css': '<@css>\n  card { padding: 0; }\n  title {\n    font-weight: 700;\n  }\n</@css>\n',
  };

  it('shows the rules of the block', async () => {
    const hover = await hoverAt('<h1 @css ti^tle>x</h1>', { files });
    expect(hover.text).toBe('title');
    expect(hover.markdown).toContain('```css\ntitle {\n    font-weight: 700;\n  }\n```');
    expect(hover.markdown).not.toContain('padding');
    expect((await hoverAt('<@css ca^rd />', { files })).markdown).toContain('card { padding: 0; }');
  });

  it('says when the block or the stylesheet is missing', async () => {
    expect((await hoverAt('<h1 @css no^pe>x</h1>', { files })).markdown).toContain('No block `nope`');
    expect((await hoverAt('<h1 @css ti^tle>x</h1>')).markdown).toContain('no stylesheet');
  });
});

describe('hover on diagnostics', () => {
  it('explains a diagnostic code in a comment', async () => {
    const hover = await hoverAt('<!-- see AVX_C0^2 -->\n<p>x</p>');
    expect(hover.text).toBe('AVX_C02');
    expect(hover.markdown).toContain('**AVX_C02**');
    expect(hover.markdown).toContain('**How to fix**');
  });

  it('explains a code in any Avenx file', async () => {
    const hover = await hoverAt('/* AVX_C0^1 */', { uri: CARD_URI.replace(/js$/, 'css') });
    expect(hover.markdown).toContain('**AVX_C01**');
  });

  it('adds the explanation of the diagnostics at the cursor', async () => {
    const diagnostics = [
      { code: 'AVX_C02', range: { start: { line: 1, character: 0 }, end: { line: 1, character: 8 } }, message: 'x' },
    ];
    const hover = await hoverAt('<state count="0" />\n<p>{{ co^unt }}</p>', { diagnostics });
    expect(hover.markdown).toContain('count: number = 0');
    expect(hover.markdown).toContain('---');
    expect(hover.markdown).toContain('**AVX_C02**');

    const alone = await hoverAt('<p>\n<p>te^xt</p>', { diagnostics });
    expect(alone.markdown).toContain('**AVX_C02**');
    expect(alone.text).toBe('<p>text<');
  });
});

describe('helpers', () => {
  it('names the types of coerced values', () => {
    expect(typeOf(1)).toBe('number');
    expect(typeOf(null)).toBe('null');
    expect(typeOf([])).toBe('unknown[]');
    expect(typeOf([1, 'a'])).toBe('(number | string)[]');
    expect(typeOf({ 'a-b': [{ c: 1 }] })).toBe('{ "a-b": { c: number }[] }');
  });

  it('turns Markdown into plain text', () => {
    expect(toPlainText('**AVX_C01** x\n\n```ts\ncount: number\n```\n\n[Documentation](https://d/)')).toBe(
      'AVX_C01 x\n\ncount: number\n\nDocumentation: https://d/',
    );
  });
});
