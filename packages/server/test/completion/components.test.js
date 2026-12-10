import { beforeAll, describe, expect, it } from 'vitest';
import { AvenxCoreResolver, loadLanguageMetadata } from '../../src/avenx/adapter.js';
import { companionCssPath, isComponentTag, propsReadBy, styleBlockNameStart } from '../../src/completion/components.js';
import { complete, completeStylesheet } from '../../src/completion/tags.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { getRegions } from '../../src/regions/model.js';

let core;
let metadata;

beforeAll(async () => {
  core = await new AvenxCoreResolver({ preferWorkspace: false }).bundled();
  metadata = await loadLanguageMetadata('/nowhere');
});

const CROSS_FILE = {
  components: [
    { name: 'UserCard', source: 'component', path: '/p/src/components/user-card.component.js' },
    { name: 'VirtualList', source: 'builtin' },
  ],
  props: null,
  cssBlocks: { names: ['card', 'title'], file: 'card.component.css' },
};

/**
 * Completions at the `^` in `source`.
 * @param {string} source
 * @param {object} [options]
 * @param {string} [options.uri]
 * @param {object} [options.crossFile]
 */
function completeAt(source, { uri = 'file:///p/src/components/card.component.js', crossFile = CROSS_FILE } = {}) {
  const offset = source.indexOf('^');
  const text = source.replace('^', '');
  const document = new AvenxDocument({ uri, text, version: 1 });
  const map = getRegions(document, core.markupParser);
  const context = { document, offset, regionAt: (o) => map.at(o), regions: map.regions, map, metadata, snippets: true };
  return document.kind === 'component' ? complete({ ...context, crossFile }) : completeStylesheet(context);
}

const labels = (items) => items.map((item) => item.label);

describe('cross-file helpers', () => {
  it('reads the props a component uses', () => {
    const text =
      '<computed name="x" value="props.a + this.props.b" />\n<p>{{ props?.c }} {{ other.props.d }} {{ props.a }}</p>';
    expect(propsReadBy(text)).toEqual(['a', 'b', 'c']);
  });

  it('finds the companion stylesheet of components and pages', () => {
    expect(companionCssPath('/p/src/a.component.js')).toBe('/p/src/a.component.css');
    expect(companionCssPath('/p/src/pages/home.page.js')).toBe('/p/src/pages/home.page.css');
    expect(companionCssPath('/p/src/main.app.js')).toBeNull();
    expect(companionCssPath('/p/src/.component.js')).toBeNull();
    expect(companionCssPath('/p/src/a.component.avx')).toBe('/p/src/a.component.css');
    expect(companionCssPath('/p/src/pages/home.page.avx')).toBe('/p/src/pages/home.page.css');
  });

  it('tells component tags from elements', () => {
    expect(isComponentTag('UserCard')).toBe(true);
    expect(isComponentTag('div')).toBe(false);
    expect(isComponentTag('@if')).toBe(false);
  });

  it('finds the block name after @css, also in an unfinished tag', () => {
    for (const source of [
      '<div @css ^>x</div>',
      '<div @css ^\n<p>x</p>',
      '<div class="a" @css ca^>x</div>',
      '<@css ^ />',
    ]) {
      const offset = source.indexOf('^');
      const text = source.replace('^', '');
      const map = getRegions(
        new AvenxDocument({ uri: 'file:///p/a.component.js', text, version: 1 }),
        core.markupParser,
      );
      expect(styleBlockNameStart(text, map.at(offset), offset), source).toBe(text.slice(0, offset).search(/[\w-]*$/));
    }
  });

  it('loads the built-in components of avenx-core', async () => {
    expect(await core.builtinComponents()).toContain('VirtualList');
  });
});

describe('cross-file completion', () => {
  it('offers child components after the blocks, inserted self-closing', () => {
    const items = completeAt('<div>\n  <^\n</div>');
    expect(labels(items).slice(-2)).toEqual(['UserCard', 'VirtualList']);
    expect(items.at(-2)).toMatchObject({ filterText: '<UserCard', textEdit: { newText: '<UserCard$1 />' } });
  });

  it('offers child components at the top level too, but not inside a tag', () => {
    expect(labels(completeAt('<^'))).toContain('UserCard');
    expect(labels(completeAt('<div ^></div>'))).not.toContain('UserCard');
  });

  it('offers block names after @css, replacing the typed part', () => {
    const items = completeAt('<p @css ti^>x</p>');
    expect(labels(items)).toEqual(['card', 'title']);
    expect(items[1].textEdit.range).toEqual({ start: { line: 0, character: 8 }, end: { line: 0, character: 10 } });
  });

  it('does not offer blocks after other attributes', () => {
    expect(labels(completeAt('<p class="a" ^>x</p>'))).not.toContain('card');
  });

  it('offers props first in a component tag, without those passed', () => {
    const crossFile = { ...CROSS_FILE, props: ['name', 'role', 'size'] };
    const items = completeAt('<UserCard name="a" data-props-size="1" ^ />', { crossFile });
    expect(labels(items).slice(0, 1)).toEqual(['role']);
    expect(labels(items)).not.toContain('name');
    expect(labels(items)).not.toContain('size');
  });

  it('offers no props in a plain element or inside a value', () => {
    const crossFile = { ...CROSS_FILE, props: ['name'] };
    expect(labels(completeAt('<div ^></div>', { crossFile }))).not.toContain('name');
    expect(labels(completeAt('<UserCard title="^" />', { crossFile }))).toEqual([]);
  });
});

describe('stylesheet completion', () => {
  const css = (source) => completeAt(source, { uri: 'file:///p/src/components/card.component.css' });

  it('offers the sections in an empty stylesheet and between sections', () => {
    expect(labels(css('^'))).toEqual(['@css', '@global']);
    expect(labels(css('<@global>\n</@global>\n<^'))).toEqual(['@css', '@global']);
  });

  it('replaces from the < and keeps a plain-text fallback', () => {
    const [item] = css('<@c^');
    expect(item.textEdit.range).toEqual({ start: { line: 0, character: 0 }, end: { line: 0, character: 3 } });
    expect(item.filterText).toBe('<@css');
  });

  it('offers nothing inside a section', () => {
    expect(css('<@css>\n  ^\n</@css>')).toEqual([]);
    expect(css('<@global>\n  :root { ^ }\n</@global>')).toEqual([]);
  });
});
