import { afterEach, describe, expect, it, vi } from 'vitest';
import { AvenxCoreResolver, bundledAvenxCore, loadMarkupParser } from '../../src/avenx/adapter.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { RegionIndex } from '../../src/regions/index.js';
import { createFixture } from '../helpers/fixture.js';
import { parser } from './helpers.js';

const doc = (text) => new AvenxDocument({ uri: 'file:///app/src/a.component.js', text, version: 1 });
const logger = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() });

describe('RegionIndex', () => {
  it('uses the parser of the project avenx-core', async () => {
    const own = { ...parser };
    const index = new RegionIndex({
      cores: { bundled: vi.fn() },
      projects: { projectFor: () => ({ core: { markupParser: own } }) },
    });
    expect(await index.parserFor('file:///app/src/a.component.js')).toBe(own);
  });

  it('falls back to the bundled avenx-core outside a project, or when the project one lacks a parser', async () => {
    const index = new RegionIndex({
      cores: new AvenxCoreResolver(),
      projects: { projectFor: (uri) => (uri.includes('old') ? { core: { markupParser: null } } : undefined) },
    });
    const bundled = await index.parserFor('file:///elsewhere/a.component.js');
    expect(bundled).toMatchObject({ tokenizeMarkup: expect.any(Function) });
    expect(await index.parserFor('file:///old/a.component.js')).toBe(bundled);
  });

  it('answers getRegionAt and regionsOf', async () => {
    const index = new RegionIndex({ cores: new AvenxCoreResolver() });
    const document = doc('<state a="1" />\n<p>{{ a }}</p>');
    expect(await index.getRegionAt(document, 22)).toMatchObject({
      type: 'expression',
      kind: 'interpolation',
      element: { name: 'p' },
      range: { start: { line: 1, character: 5 }, end: { line: 1, character: 8 } },
    });
    expect(await index.regionsOf(document)).toBe(await index.regionsOf(document));
  });

  it('warns once and degrades to one region without any parser', async () => {
    const log = logger();
    const index = new RegionIndex({ cores: { bundled: () => Promise.reject(new Error('gone')) }, logger: log });
    expect((await index.regionsOf(doc('<p></p>'))).regions).toMatchObject([{ type: 'other' }]);
    await index.parserFor('file:///x');
    expect(log.warn).toHaveBeenCalledTimes(1);
  });
});

describe('loadMarkupParser', () => {
  let fixture;
  afterEach(() => fixture?.dispose());

  it('loads avenx-core internals with their constants', async () => {
    const loaded = await loadMarkupParser(bundledAvenxCore().dir);
    expect([...loaded.declarationTags]).toEqual(expect.arrayContaining(['state', 'action', '@contract']));
    expect(loaded.voidTags.has('img')).toBe(true);
    expect(Object.isFrozen(loaded)).toBe(true);
  });

  it('is null when the internals are missing or incomplete, and tolerates missing constants', async () => {
    fixture = createFixture({
      'none/package.json': { name: 'avenx-core', version: '9.0.0', type: 'module' },
      'partial/package.json': { name: 'avenx-core', version: '9.0.0', type: 'module' },
      'partial/lib/core/utils/markupLexer.js': 'export const tokenizeMarkup = () => [];\n',
      'partial/lib/compiler/parser/tokenizer.js': 'export const scanTags = () => [];\n',
      'minimal/package.json': { name: 'avenx-core', version: '9.0.0', type: 'module' },
      'minimal/lib/core/utils/markupLexer.js':
        'export const tokenizeMarkup = () => [];\nexport const interpolationEnd = () => -1;\n',
      'minimal/lib/compiler/parser/tokenizer.js':
        'export const scanTags = () => [];\nexport const parseAttributeRegion = () => ({});\n',
    });
    expect(await loadMarkupParser(fixture.path('none'))).toBeNull();
    expect(await loadMarkupParser(fixture.path('partial'))).toBeNull();
    const minimal = await loadMarkupParser(fixture.path('minimal'));
    expect([...minimal.declarationTags]).toEqual(['state', 'computed', 'action', 'resource', 'contract', '@contract']);
    expect(minimal.voidTags.size).toBe(0);
  });
});
