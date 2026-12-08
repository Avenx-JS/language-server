import { describe, expect, it } from 'vitest';
import {
  configLinks,
  cssUrlLinks,
  importLinks,
  isRelativeUrl,
  markupLinks,
  stylesheetLinks,
  urlPath,
} from '../../src/navigation/links.js';
import { importStatements } from '../../src/navigation/modules.js';
import { regionsOf } from '../regions/helpers.js';

/** The references with the text their range covers. */
const shown = (text, links) => links.map((link) => [link.kind, link.reference, text.slice(link.start, link.end)]);

describe('importLinks', () => {
  it('keeps relative specifiers and drops packages', () => {
    const text = [
      "import { AvenxApp } from 'avenx-core/runtime';",
      "import session from '../global/session.bridge.js';",
      'import "./side-effect.js";',
      "import * as utils from '..';",
    ].join('\n');
    const links = importLinks(importStatements(text, [{ start: 0, end: text.length }]));
    expect(shown(text, links)).toEqual([
      ['module', '../global/session.bridge.js', '../global/session.bridge.js'],
      ['module', './side-effect.js', './side-effect.js'],
      ['module', '..', '..'],
    ]);
  });

  it('skips imports in comments', () => {
    const text = "// import a from './a.js';\nimport b from './b.js';";
    expect(importLinks(importStatements(text, [{ start: 0, end: text.length }])).map((l) => l.reference)).toEqual([
      './b.js',
    ]);
  });
});

describe('markupLinks', () => {
  const links = (text) => shown(text, markupLinks(text, regionsOf('card.component.js', text)));

  it('links src and href values', () => {
    const text = '<div>\n  <img src="./logo.svg" alt="">\n  <a href="docs/help.html">Help</a>\n</div>\n';
    expect(links(text)).toEqual([
      ['asset', './logo.svg', './logo.svg'],
      ['asset', 'docs/help.html', 'docs/help.html'],
    ]);
  });

  it('skips values with an expression', () => {
    const text = '<div>\n  <img src="{{ dynamicSrc }}" alt="">\n  <img src="./img/{{ name }}.png" alt="">\n</div>\n';
    expect(links(text)).toEqual([]);
  });

  it('skips bindings and other attributes', () => {
    const text = '<state src="./a.png" />\n\n<div title="./x.png" data-src="./y.png">x</div>\n';
    expect(links(text)).toEqual([]);
  });

  it('links every image of a srcset', () => {
    const text = '<img srcset="./a.png 1x, ./b.png 2x,./c.png" alt="">\n';
    expect(links(text)).toEqual([
      ['asset', './a.png', './a.png'],
      ['asset', './b.png', './b.png'],
      ['asset', './c.png', './c.png'],
    ]);
  });

  it('links url() in a style attribute', () => {
    const text = '<div style="background: url(\'./bg.png\')">x</div>\n';
    expect(links(text)).toEqual([['asset', './bg.png', './bg.png']]);
  });

  it('leaves URL filtering to isRelativeUrl', () => {
    const text = '<a href="https://example.com">x</a>\n';
    expect(links(text)).toEqual([['asset', 'https://example.com', 'https://example.com']]);
  });
});

describe('cssUrlLinks', () => {
  it('reads quoted and unquoted urls and skips comments', () => {
    const css = "a { background: url('./bg.png'); }\n/* url(./old.png) */\nb { src: url(  fonts/x.woff2?v=1 ); }";
    expect(shown(css, cssUrlLinks(css, 0, css.length))).toEqual([
      ['asset', './bg.png', './bg.png'],
      ['asset', 'fonts/x.woff2?v=1', 'fonts/x.woff2?v=1'],
    ]);
  });

  it('ignores an empty url()', () => {
    expect(cssUrlLinks('a { b: url(); c: url("") }', 0, 26)).toEqual([]);
  });
});

describe('stylesheetLinks', () => {
  it('reads the <@css> and <@global> blocks', () => {
    const text =
      "<@css>\nbox { background: url('./bg.png'); }\n</@css>\n<@global>\nbody { background: url(./g.png); }\n</@global>\n";
    expect(shown(text, stylesheetLinks(text, regionsOf('card.component.css', text)))).toEqual([
      ['asset', './bg.png', './bg.png'],
      ['asset', './g.png', './g.png'],
    ]);
  });
});

describe('configLinks', () => {
  it('links the path settings', () => {
    const text = JSON.stringify(
      {
        srcDir: 'app',
        distDir: 'build',
        templatesDir: '.tpl',
        scaffold: { template: 'x' },
        server: { cert: 'c.pem', key: 'k.pem' },
      },
      null,
      2,
    );
    expect(shown(text, configLinks(text))).toEqual([
      ['directory', 'app', 'app'],
      ['directory', 'build', 'build'],
      ['directory', '.tpl', '.tpl'],
      ['file', 'c.pem', 'c.pem'],
      ['file', 'k.pem', 'k.pem'],
    ]);
  });

  it('decodes escapes, takes the last of a repeated key and tolerates comments', () => {
    const text = '{\n  // where the sources are\n  "srcDir": "old",\n  "srcDir": "s\\u0072c",\n}';
    expect(shown(text, configLinks(text))).toEqual([['directory', 'src', 's\\u0072c']]);
  });

  it('ignores other types, empty values and broken files', () => {
    expect(configLinks('{ "srcDir": 1, "distDir": "", "server": "x" }')).toEqual([]);
    expect(configLinks('[]')).toEqual([]);
    expect(configLinks('')).toEqual([]);
  });
});

describe('isRelativeUrl', () => {
  it.each([
    ['./logo.svg', true],
    ['../img/a.png', true],
    ['logo.svg', true],
    ['https://example.com/a.png', false],
    ['data:image/png;base64,xx', false],
    ['mailto:a@b.c', false],
    ['//cdn.example.com/a.js', false],
    ['/logo.svg', false],
    ['#top', false],
    ['?q=1', false],
    ['', false],
    ['./{{ x }}.png', false],
  ])('%s → %s', (url, expected) => {
    expect(isRelativeUrl(url)).toBe(expected);
  });
});

describe('urlPath', () => {
  it('drops query and fragment and decodes', () => {
    expect(urlPath('./my%20logo.svg?v=2#icon')).toBe('./my logo.svg');
    expect(urlPath('./bad%E0.png')).toBe('./bad%E0.png');
  });
});
