import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cssDiagnostics } from '../../src/css/features.js';
import { CssRegistry } from '../../src/css/registry.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { computeRegions } from '../../src/regions/model.js';

const URI = pathToFileURL(resolve('/p/src/components/a/a.component.css')).href;

/** A registry whose one project uses `preprocessor`. */
function registry(preprocessor, load) {
  const project = { config: { style: { preprocessor } } };
  return new CssRegistry({ projects: { projectFor: () => project }, ...(load ? { load } : {}) });
}

const open = (text) => {
  const document = new AvenxDocument({ uri: URI, text, version: 1 });
  return { document, map: computeRegions(text, document.kind, null) };
};

const SCSS = [
  '<@global>',
  '  $gap: 4px;',
  '  @def primary #6366f1;',
  '</@global>',
  '<@css>',
  '  button {',
  '    margin: $gap * 2;',
  '    &:hover { color: @primary; }',
  '    .icon { padding: $gap; }',
  '  }',
  '</@css>',
].join('\n');

describe('the CSS registry', () => {
  it('reads SCSS with the SCSS service when the project uses that preprocessor', async () => {
    const { document, map } = open(SCSS);
    const scss = await registry('scss').contextFor(document, map);
    expect(scss.language).toBe('scss');
    expect(cssDiagnostics(scss, document)).toEqual([]);

    // The plain CSS service does not know `$gap`.
    const css = await registry('none').contextFor(document, map);
    expect(cssDiagnostics(css, document).length).toBeGreaterThan(0);
  });

  it('gives the indented sass syntax no CSS features and loads nothing for it', async () => {
    let loads = 0;
    const sass = registry('sass', async () => {
      loads++;
      throw new Error('must not load');
    });
    const { document, map } = open(SCSS);
    expect(sass.virtualCss(document, map)).toBeNull();
    expect(await sass.contextFor(document, map)).toBeNull();
    expect(loads).toBe(0);
  });

  it('loads nothing for a document without CSS', async () => {
    let loads = 0;
    const css = registry('none', async () => {
      loads++;
      throw new Error('must not load');
    });
    const { document, map } = open('/* no sections */\n');
    expect(await css.contextFor(document, map)).toBeNull();
    expect(loads).toBe(0);
  });
});
