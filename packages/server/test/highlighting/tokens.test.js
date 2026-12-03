import { beforeAll, describe, expect, it } from 'vitest';
import { SemanticTokensBuilder } from 'vscode-languageserver/node';
import { AvenxCoreResolver, loadLanguageMetadata } from '../../src/avenx/adapter.js';
import { AvenxDocument } from '../../src/documents/document.js';
import { computeTokens, LEGEND, pushTokens, TOKEN_MODIFIERS, TOKEN_TYPES } from '../../src/highlighting/tokens.js';
import { getRegions } from '../../src/regions/model.js';

let parser;
let hooks;

beforeAll(async () => {
  parser = (await new AvenxCoreResolver({ preferWorkspace: false }).bundled()).markupParser;
  hooks = (await loadLanguageMetadata('/nowhere')).lifecycleHooks;
});

const open = (text, name = 'card.component.js') =>
  new AvenxDocument({ uri: `file:///p/src/components/${name}`, text, version: 1 });

/** Each token as `text:type[.modifier…]`. */
const tokens = (text, name, builtins = []) => {
  const document = open(text, name);
  return computeTokens(getRegions(document, parser), document.kind, {
    lifecycleHooks: hooks,
    builtins: new Set(builtins),
  }).map((token) => [text.slice(token.start, token.end), token.type, ...token.modifiers].join(':'));
};

describe('semantic tokens', () => {
  it('has a legend with every type and modifier', () => {
    expect(LEGEND.tokenTypes).toEqual(TOKEN_TYPES);
    expect(LEGEND.tokenModifiers).toEqual(['declaration', 'readonly', 'defaultLibrary']);
  });

  it('tells state keys from actions inside {{ }}, and leaves unknown names alone', () => {
    const text =
      '<state count="0" />\n<action name="reset">count = 0;</action>\n<p>{{ count }} {{ reset }} {{ nope }}</p>\n';
    const found = tokens(text);
    expect(found).toContain('count:stateKey');
    expect(found).toContain('reset:action');
    expect(found.some((token) => token.startsWith('nope'))).toBe(false);
  });

  it('marks declarations, readonly computed values and resources', () => {
    const text = [
      '<state a="1" b="2" />',
      '<computed name="double" value="a * 2" />',
      '<action name="go">load();</action>',
      '<action name="onMount">init();</action>',
      '<resource name="users" handler="loadUsers" />',
      '<p>{{ double }} {{ users }} {{ state.b }} {{ this.go }}</p>',
      '',
    ].join('\n');
    expect(tokens(text)).toEqual([
      'a:stateKey:declaration',
      'b:stateKey:declaration',
      'double:computed:declaration:readonly',
      'a:stateKey',
      'go:action:declaration',
      'users:resource:declaration',
      'double:computed:readonly',
      'users:resource',
      'b:stateKey',
      'go:action',
    ]);
  });

  it('colors loop variables, control flow and directives', () => {
    const text = [
      '<state items="[]" />',
      '<ul>',
      '  <@for item in items>',
      '    <li data-ax-ref="row" @css row>{{ item }}</li>',
      '  </@for>',
      '</ul>',
      '',
    ].join('\n');
    expect(tokens(text)).toEqual([
      'items:stateKey:declaration',
      '@for:controlFlow',
      'item:loopVariable:declaration',
      'in:controlFlow',
      'items:stateKey',
      'data-ax-ref:directive',
      '@css:directive',
      'row:styleBlock',
      'item:loopVariable',
      '@for:controlFlow',
    ]);
  });

  it('colors component tags, built-ins with defaultLibrary', () => {
    const text = '<div>\n  <UserCard />\n  <Link to="/">x</Link>\n</div>\n';
    expect(tokens(text, undefined, ['Link'])).toEqual([
      'UserCard:component',
      'Link:component:defaultLibrary',
      'Link:component:defaultLibrary',
    ]);
  });

  it('declares the blocks of a stylesheet', () => {
    const text = '<@css>\n  title {\n    color: red;\n  }\n</@css>\n';
    expect(tokens(text, 'card.component.css')).toEqual(['title:styleBlock:declaration']);
  });

  it('encodes tokens relative to each other, optionally in a range', () => {
    const text = '<state count="0" />\n<p>{{ count }}</p>\n';
    const document = open(text);
    const found = computeTokens(getRegions(document, parser), document.kind, {
      lifecycleHooks: hooks,
      builtins: new Set(),
    });
    const declaration = 1 << TOKEN_MODIFIERS.indexOf('declaration');
    const stateKey = TOKEN_TYPES.indexOf('stateKey');

    const full = new SemanticTokensBuilder();
    pushTokens(document, found, full);
    expect(full.build().data).toEqual([0, 7, 5, stateKey, declaration, 1, 6, 5, stateKey, 0]);

    const second = new SemanticTokensBuilder();
    pushTokens(document, found, second, { start: { line: 1, character: 0 }, end: { line: 2, character: 0 } });
    expect(second.build().data).toEqual([1, 6, 5, stateKey, 0]);
  });
});
