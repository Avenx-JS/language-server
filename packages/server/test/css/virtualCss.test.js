import { beforeAll, describe, expect, it } from 'vitest';
import { AvenxCoreResolver } from '../../src/avenx/adapter.js';
import { stylesheetLanguage } from '../../src/css/registry.js';
import { inCss, styleAttributes, stylesheetCss, templateCss } from '../../src/css/virtualCss.js';
import { computeRegions } from '../../src/regions/model.js';

let parser;
beforeAll(async () => {
  parser = (await new AvenxCoreResolver({ preferWorkspace: false }).bundled()).markupParser;
});

const STYLESHEET = [
  '<@global>',
  '  @def primary #6366f1;',
  '  body { margin: 0; }',
  '</ @global>',
  '<@css>',
  '  button {',
  '    background: @primary;',
  '    border: 1px solid @missing;',
  '  }',
  '  @media (max-width: 600px) { button { padding: 0; } }',
  '</@css>',
  '',
].join('\r\n');

describe('virtual CSS of a stylesheet', () => {
  const css = stylesheetCss(computeRegions(STYLESHEET, 'componentCss', null));
  const lines = (text) => text.split(/\r?\n/);

  it('keeps the length and the line breaks, so offsets need no mapping', () => {
    expect(css.text).toHaveLength(STYLESHEET.length);
    expect(css.text.match(/\r\n/g)).toHaveLength(STYLESHEET.match(/\r\n/g).length);
  });

  it('keeps the section bodies and blanks the section tags', () => {
    const virtual = lines(css.text);
    expect(virtual[0].trim()).toBe('');
    expect(virtual[3].trim()).toBe('');
    expect(virtual[2]).toBe('  body { margin: 0; }');
    expect(virtual[5]).toBe('  button {');
    expect(virtual[9]).toBe('  @media (max-width: 600px) { button { padding: 0; } }');
  });

  it('blanks @def declarations and rewrites token references to identifiers of the same length', () => {
    const virtual = lines(css.text);
    expect(virtual[1].trim()).toBe('');
    expect(virtual[6]).toBe('    background: _primary;');
    expect(virtual[7]).toBe('    border: 1px solid _missing;');
    expect(css.masked.map(({ start, end }) => STYLESHEET.slice(start, end))).toEqual(['@primary', '@missing']);
  });

  it('knows where CSS is written', () => {
    expect(inCss(css, STYLESHEET.indexOf('button {'))).toBe(true);
    expect(inCss(css, STYLESHEET.indexOf('<@css>'))).toBe(false);
  });

  it('keeps characters outside the BMP at their UTF-16 offsets', () => {
    const text = '<@css>\n  a { content: "😀"; color: red; }\n</@css>';
    const virtual = stylesheetCss(computeRegions(text, 'componentCss', null));
    expect(virtual.text).toHaveLength(text.length);
    expect(virtual.text.indexOf('color')).toBe(text.indexOf('color'));
  });
});

describe('virtual CSS of a template', () => {
  const regions = (text) => computeRegions(text, 'component', parser);

  it('turns each static style attribute into a rule in place of its =" and closing quote', () => {
    const text = '<state a="1" />\n\n<div style="color: red" title="x">\n  <p style=\'margin: 0\'>t</p>\n</div>';
    const css = templateCss(regions(text));
    expect(css.text).toHaveLength(text.length);
    const at = text.indexOf('style="') + 'style'.length;
    expect(css.text.slice(at, at + 'x{color: red}'.length)).toBe('x{color: red}');
    expect(css.text.replace(/\s+/g, ' ').trim()).toBe('x{color: red} x{margin: 0}');
  });

  it('leaves out style values with {{ }}, unquoted values and other attributes', () => {
    const text =
      '<state c="red" />\n\n<div style="{{ c }}" data-style="color: red">\n  <p style=margin:0>t</p>\n</div>';
    expect(styleAttributes(regions(text))).toEqual([]);
    expect(templateCss(regions(text)).text.trim()).toBe('');
  });
});

describe('the language of a project’s stylesheets', () => {
  const project = (preprocessor) => ({ config: { style: { preprocessor } } });

  it('follows style.preprocessor', () => {
    expect(stylesheetLanguage(undefined)).toBe('css');
    expect(stylesheetLanguage(project('none'))).toBe('css');
    expect(stylesheetLanguage(project('postcss'))).toBe('css');
    expect(stylesheetLanguage(project('scss'))).toBe('scss');
    expect(stylesheetLanguage(project('less'))).toBe('less');
    expect(stylesheetLanguage(project('sass'))).toBeNull(); // indented syntax: no service reads it
  });

  it('reads a ${NAME} placeholder from the environment', () => {
    process.env.AVENX_TEST_PREPROCESSOR = 'less';
    try {
      expect(stylesheetLanguage(project('${AVENX_TEST_PREPROCESSOR}'))).toBe('less');
      expect(stylesheetLanguage(project('$AVENX_TEST_PREPROCESSOR'))).toBe('less');
    } finally {
      delete process.env.AVENX_TEST_PREPROCESSOR;
    }
    expect(stylesheetLanguage(project('${AVENX_TEST_PREPROCESSOR}'))).toBe('css');
  });
});
