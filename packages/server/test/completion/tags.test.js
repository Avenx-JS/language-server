import { beforeAll, describe, expect, it } from 'vitest';
import { InsertTextFormat } from 'vscode-languageserver/node';
import { AvenxCoreResolver, loadLanguageMetadata } from '../../src/avenx/adapter.js';
import { closingTagFor, complete, DECLARATION_TAGS, plain } from '../../src/completion/tags.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { getRegions } from '../../src/regions/model.js';

const BLOCKS = [
  '@if',
  '@elseif',
  '@else',
  '@for',
  '@empty',
  '@defer',
  '@placeholder',
  '@loading',
  '@suspense',
  '@errorBoundary',
  '@deadlock',
  '@fallback',
  'slot',
];

let parser;
let metadata;

beforeAll(async () => {
  const core = await new AvenxCoreResolver({ preferWorkspace: false }).bundled();
  parser = core.markupParser;
  // The bundled copy (avenx-js main) has every block, @loading included.
  metadata = await loadLanguageMetadata('/nowhere');
});

/**
 * Completions at the `^` in `source`.
 * @param {string} source
 * @param {object} [options]
 * @param {boolean} [options.snippets]
 */
function completeAt(source, { snippets = true } = {}) {
  const offset = source.indexOf('^');
  const text = source.replace('^', '');
  const document = new AvenxDocument({ uri: 'file:///p/src/components/card.component.js', text, version: 1 });
  const map = getRegions(document, parser);
  return complete({ document, offset, regionAt: (o) => map.at(o), regions: map.regions, map, metadata, snippets });
}

const labels = (items) => items.map((item) => item.label);

describe('tag completion', () => {
  it('offers all five declaration tags in an empty component', () => {
    expect(labels(completeAt('^'))).toEqual(expect.arrayContaining(DECLARATION_TAGS));
  });

  it('offers declarations first, as snippets with their closing tag', () => {
    const items = completeAt('^');
    expect(labels(items).slice(0, 5)).toEqual(DECLARATION_TAGS);
    const action = items.find((item) => item.label === 'action');
    expect(action).toMatchObject({
      insertTextFormat: InsertTextFormat.Snippet,
      textEdit: { newText: '<action name="$1">\n\t$0\n</action>', range: { start: { line: 0, character: 0 } } },
      documentation: { kind: 'markdown' },
    });
  });

  it('does not offer a second <state>', () => {
    const items = labels(completeAt('<state a="1" />\n^'));
    expect(items).not.toContain('state');
    expect(items).toContain('computed');
  });

  it('lists every control-flow block after <@ in the template, and no declarations', () => {
    const items = completeAt('<state a="1" />\n<div>\n  <@^\n</div>\n');
    expect(labels(items)).toEqual(expect.arrayContaining(BLOCKS));
    expect(labels(items)).not.toEqual(expect.arrayContaining(['action']));
    expect(items.some((item) => DECLARATION_TAGS.includes(item.label))).toBe(false);
    const ifBlock = items.find((item) => item.label === '@if');
    expect(ifBlock.filterText).toBe('<@if');
    expect(ifBlock.textEdit).toEqual({
      range: { start: { line: 2, character: 2 }, end: { line: 2, character: 4 } },
      newText: '<@if ${1:condition}>\n\t$0\n</@if>',
    });
  });

  it('offers no declaration inside a block or element', () => {
    for (const source of ['<div>\n  <^\n</div>', '<@if x>\n  ^\n</@if>', '<p>\n  <ac^\n</p>']) {
      expect(completeAt(source).some((item) => DECLARATION_TAGS.includes(item.label))).toBe(false);
    }
  });

  it('stays out of text, expressions, action bodies and open tags', () => {
    expect(completeAt('<p>Hello wor^</p>')).toEqual([]);
    // In an expression `<` is a comparison: symbols, no tags.
    expect(labels(completeAt('<p>{{ a <^ }}</p>')).filter((l) => l.startsWith('@') || l === 'action')).toEqual([]);
    expect(completeAt('<action name="go">\n  <^\n</action>')).toEqual([]);
    expect(completeAt('<div <^></div>')).toEqual([]);
  });

  it('falls back to plain text without snippet support', () => {
    const action = completeAt('^', { snippets: false }).find((item) => item.label === 'action');
    expect(action.insertTextFormat).toBe(InsertTextFormat.PlainText);
    expect(action.textEdit.newText).toBe('<action name="">\n\t\n</action>');
    expect(plain('<@for ${1:item} in ${2:items}>$0')).toBe('<@for item in items>');
  });
});

describe('attribute completion in declarations', () => {
  it('offers the attributes of each declaration tag', () => {
    expect(labels(completeAt('<computed ^ />'))).toEqual(['name', 'value']);
    expect(labels(completeAt('<action ^>\n</action>'))).toEqual(['name', 'atomic', 'onConflict']);
    expect(labels(completeAt('<resource ^ />'))).toEqual(['name', 'handler', 'pollInterval']);
    expect(labels(completeAt('<contract ^ />'))).toEqual(['static', 'pure', 'deterministic', 'isolated']);
  });

  it('leaves out attributes already written, but not the one being typed', () => {
    expect(labels(completeAt('<contract pure ^ />'))).toEqual(['static', 'deterministic', 'isolated']);
    expect(labels(completeAt('<action name="x" on^>\n</action>'))).toEqual(['atomic', 'onConflict']);
  });

  it('inserts name="" for valued attributes and the bare name for flags', () => {
    const items = completeAt('<action ^>\n</action>');
    expect(items.find((i) => i.label === 'name').textEdit.newText).toBe('name="$1"');
    expect(items.find((i) => i.label === 'atomic').textEdit.newText).toBe('atomic');
  });

  it('offers the lifecycle actions for <action name="…">', () => {
    const items = completeAt('<action name="on^">\n</action>');
    expect(labels(items)).toEqual(expect.arrayContaining(['onBeforeMount', 'onMount', 'onUpdate', 'onUnmount']));
    expect(items[0].textEdit.range).toEqual({ start: { line: 0, character: 14 }, end: { line: 0, character: 16 } });
  });

  it('offers the values of onConflict, and nothing for free values', () => {
    expect(labels(completeAt('<action name="x" onConflict="^">\n</action>'))).toEqual(['safe', 'force', 'abort']);
    expect(completeAt('<computed name="^" />')).toEqual([]);
  });

  it('has nothing for <state>, whose attributes are the state keys', () => {
    expect(completeAt('<state ^ />')).toEqual([]);
  });
});

describe('closingTagFor', () => {
  /** The closing tag added when `>` was typed at the `^`. */
  const close = (source) => {
    const offset = source.indexOf('^');
    const text = source.replace('^', '');
    const document = new AvenxDocument({ uri: 'file:///p/a.component.js', text, version: 1 });
    const map = getRegions(document, parser);
    return closingTagFor(text, offset, (o) => map.at(o));
  };

  it('closes a block or declaration with a body', () => {
    expect(close('<div>\n  <@if user>^\n</div>')).toBe('</@if>');
    expect(close('<@for item in items>^')).toBe('</@for>');
    expect(close('<action name="go">^')).toBe('</action>');
    expect(close('<slot name="x">^')).toBe('</slot>');
  });

  it('leaves alone what needs no closing tag or has one', () => {
    expect(close('<@if a>\n  x\n<@else>^\n</@if>')).toBeNull();
    expect(close('<@if user>^\n  x\n</@if>')).toBeNull();
    expect(close('<@if a>\n  <@if b>^\n  </@if>\n</@if>')).toBeNull();
    expect(close('<@if a>\n  <@if b>^\n</@if>')).toBe('</@if>');
    expect(close('<resource name="r" handler="load()" />^')).toBeNull();
    expect(close('<div>^')).toBeNull();
    expect(close('<p>{{ a }}^')).toBeNull();
  });

  it('waits for the end of a bracketed condition', () => {
    expect(close('<@if (count >^')).toBeNull();
    expect(close('<@if (count > 3)>^')).toBe('</@if>');
  });
});

describe('language metadata', () => {
  it('takes the tags from avenx-core and the lifecycle actions from the bundled copy for 1.0.0-rc.1', async () => {
    const core = await new AvenxCoreResolver({ preferWorkspace: false }).bundled();
    const loaded = await core.languageMetadata();
    expect(loaded.source).toEqual({
      tags: 'core',
      globalAttributes: 'core',
      lifecycleHooks: 'bundled',
      bareHelpers: 'bundled',
      thisMembers: 'bundled',
    });
    expect(loaded.tags.map((tag) => tag.name)).toEqual(expect.arrayContaining(DECLARATION_TAGS));
    expect(loaded.lifecycleHooks).toEqual(
      expect.arrayContaining(['onBeforeMount', 'onMount', 'onUpdate', 'onUnmount']),
    );
    expect(await core.languageMetadata()).toBe(loaded);
  });

  it('uses the bundled copy when avenx-core has none', () => {
    expect(Object.values(metadata.source)).toEqual(Array(5).fill('bundled'));
    expect(metadata.tags.map((tag) => tag.name)).toEqual(expect.arrayContaining(BLOCKS));
  });
});
