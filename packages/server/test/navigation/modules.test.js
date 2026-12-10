// Imports and bridges for navigation and hover (src/navigation/modules.js).
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AvenxCoreResolver } from '../../src/avenx/adapter.js';
import { literalType } from '../../src/hover/hover.js';
import {
  analyzeBridge,
  blankComments,
  exportLocation,
  importAt,
  importReferenceAt,
  importStatements,
  jsDocBefore,
  moduleCandidates,
  moduleReferenceAt,
} from '../../src/navigation/modules.js';

const parser = await (await new AvenxCoreResolver().bundled()).bridgeParser();

/** The statements of a whole text, with each binding and the specifier as written. */
const statementsOf = (text) => importStatements(text, [{ start: 0, end: text.length }]);
const shown = (text, statement) => ({
  specifier: text.slice(statement.specifierStart, statement.specifierEnd),
  bindings: statement.bindings.map((b) => [text.slice(b.start, b.end), b.imported]),
  statement: text.slice(statement.start, statement.end),
});

describe('importStatements', () => {
  it('reads default, named, renamed and namespace bindings with their offsets', () => {
    const text = [
      "import session from '../global/session.bridge.js';",
      "import Guard, { helper, other as alias } from './helpers.js'",
      'import * as all from "./all.js";',
      "import './side-effect.js';",
    ].join('\n');
    expect(statementsOf(text).map((statement) => shown(text, statement))).toEqual([
      {
        specifier: '../global/session.bridge.js',
        bindings: [['session', 'default']],
        statement: "import session from '../global/session.bridge.js'",
      },
      {
        specifier: './helpers.js',
        bindings: [
          ['Guard', 'default'],
          ['helper', 'helper'],
          ['alias', 'other'],
        ],
        statement: "import Guard, { helper, other as alias } from './helpers.js'",
      },
      { specifier: './all.js', bindings: [['all', '*']], statement: 'import * as all from "./all.js"' },
      { specifier: './side-effect.js', bindings: [], statement: "import './side-effect.js'" },
    ]);
  });

  it('reads multi-line clauses', () => {
    const text = "import {\n  first,\n  second as two,\n} from './x.js';";
    expect(shown(text, statementsOf(text)[0]).bindings).toEqual([
      ['first', 'first'],
      ['two', 'second'],
    ]);
  });

  it('skips comments, import.meta and dynamic imports', () => {
    const text = [
      '/**',
      " *   import session from '../global/session.bridge.js';",
      ' */',
      "// import other from './other.js';",
      'const url = import.meta.url;',
      "const lazy = import('./lazy.js');",
      'const text = \'import fake from "./fake.js"\';',
    ].join('\n');
    expect(statementsOf(text)).toEqual([]);
  });

  it('only looks inside the given ranges, offsets included', () => {
    const text = "<p>x</p>\nimport a from './a.js';\nimport b from './b.js';";
    const start = text.indexOf('import b');
    const [statement] = importStatements(text, [{ start, end: text.length }]);
    expect(shown(text, statement).bindings).toEqual([['b', 'default']]);
  });
});

it('blanks comments, keeping offsets, line breaks and strings', () => {
  const text = "a /* x\ny */ b // c\n'// d' `/* e */`";
  const blank = blankComments(text);
  expect(blank).toHaveLength(text.length);
  expect(blank).toBe("a     \n     b     \n'// d' `/* e */`");
  expect(blankComments('/* open')).toBe('       ');
  expect(blankComments(text, { strings: true })).toBe("a     \n     b     \n'    ' `       `");
});

describe('importAt and importReferenceAt', () => {
  const text =
    "import session from './session.bridge.js';\nsession.value; session?.signIn(); a.session.value; f().value; other";
  const statements = statementsOf(text);
  const at = (needle, delta = 1) => text.indexOf(needle) + delta;

  it('finds the binding or the specifier of a statement', () => {
    expect(importAt(statements, at('session from'))).toMatchObject({ binding: { local: 'session' }, member: null });
    expect(importAt(statements, at('./session'))).toMatchObject({ binding: null, start: text.indexOf('./session') });
    expect(importAt(statements, at(' from'))).toBeNull(); // between binding and specifier
    expect(importAt(statements, at('other'))).toBeNull();
  });

  it('finds an imported name and a member of it', () => {
    const line = text.indexOf('\n') + 1;
    const reference = (needle, delta) => importReferenceAt(text, line, at(needle, delta), statements);
    expect(reference('session.value', 2)).toMatchObject({ binding: { local: 'session' }, member: null });
    expect(reference('value;', 2)).toMatchObject({ member: 'value', start: text.indexOf('value;') });
    expect(reference('signIn', 2)).toMatchObject({ member: 'signIn' });
    // Not the import: a member of a member, of a call result, an unknown name, a number.
    expect(reference('session?.', 2)).toMatchObject({ binding: { local: 'session' }, member: null });
    expect(importReferenceAt(text, line, text.lastIndexOf('value') + 1, statements)).toBeNull();
    expect(importReferenceAt(text, line, text.indexOf('a.session') + 4, statements)).toBeNull();
    expect(reference('other', 2)).toBeNull();
    expect(importReferenceAt('1', 0, 0, statements)).toBeNull();
  });
});

it('resolves relative specifiers only', () => {
  const from = resolve('/project/src/components/card.component.js');
  const base = resolve('/project/src/global/session');
  expect(moduleCandidates(from, '../global/session')).toEqual([base, `${base}.js`, join(base, 'index.js')]);
  expect(moduleCandidates(from, 'avenx-core/runtime')).toEqual([]);
  expect(moduleCandidates(from, '/absolute.js')).toEqual([]);
});

describe('exportLocation', () => {
  const source = [
    '// export default nothing',
    'export const helper = 1;',
    'export async function load() {}',
    'export function* items() {}',
    'export class Store {}',
    'export default class AuthGuard {}',
  ].join('\n');
  const located = (imported) => {
    const at = exportLocation(source, imported);
    return at && source.slice(at.start, at.end);
  };

  it('finds the default export and named declarations', () => {
    expect(located('default')).toBe('export default');
    expect(exportLocation(source, 'default').start).toBe(source.lastIndexOf('export default'));
    expect([located('helper'), located('load'), located('items'), located('Store')]).toEqual([
      'helper',
      'load',
      'items',
      'Store',
    ]);
  });

  it('is null for what it cannot place', () => {
    expect(located('missing')).toBeNull();
    expect(located('*')).toBeNull();
    expect(exportLocation('const a = 1;', 'default')).toBeNull();
  });
});

describe('analyzeBridge', () => {
  const source = [
    "import { bridge } from 'avenx-core/runtime';",
    '',
    'export default bridge({',
    '  state: {',
    '    /** @type {string[]} The items, newest first. */',
    '    items: [],',
    "    label: 'a, b',",
    '    filters: { open: true, tags: [1, 2] },',
    '    count: 0,',
    "    'last-seen': null,",
    '  },',
    '',
    '  /** True without items. */',
    '  get isEmpty() {',
    '    return this.items.length === 0;',
    '  },',
    '',
    '  /**',
    '   * Adds an item.',
    '   * @param {string} item',
    '   */',
    '  async add(item, { first = false } = {}) {',
    '    this.items.push(item);',
    '  },',
    '',
    '  setup() {},',
    '});',
  ].join('\n');

  it('lists the members the compiler sees, with values, parameters and JSDoc', () => {
    const bridge = analyzeBridge(parser, '/p/cart.bridge.js', source);
    expect(bridge.name).toBe('cart');
    expect(bridge.members.map((member) => [member.kind, member.name, source.slice(member.start, member.end)])).toEqual([
      ['state', 'items', 'items'],
      ['state', 'label', 'label'],
      ['state', 'filters', 'filters'],
      ['state', 'count', 'count'],
      ['state', 'last-seen', 'last-seen'],
      ['getter', 'isEmpty', 'isEmpty'],
      ['action', 'add', 'add'],
    ]);
    const member = (name) => bridge.members.find((candidate) => candidate.name === name);
    expect(member('items')).toMatchObject({
      value: '[]',
      jsdoc: { type: 'string[]', description: 'The items, newest first.' },
    });
    expect(member('label').value).toBe("'a, b'");
    expect(member('filters').value).toBe('{ open: true, tags: [1, 2] }');
    expect(member('count')).toMatchObject({ value: '0', jsdoc: null });
    expect(member('last-seen').value).toBe('null');
    expect(member('isEmpty')).toMatchObject({ value: null, jsdoc: { description: 'True without items.' } });
    expect(member('add')).toMatchObject({
      params: 'item, { first = false } = {}',
      jsdoc: { description: 'Adds an item.' },
    });
  });

  it('is null for a module that is not a bridge, or when the parser fails', () => {
    expect(analyzeBridge(parser, '/p/x.bridge.js', 'export default {};')).toBeNull();
    const throwing = {
      ...parser,
      analyzeBridge: () => {
        throw new Error('boom');
      },
    };
    expect(analyzeBridge(throwing, '/p/x.bridge.js', source)).toBeNull();
    const failingParams = {
      ...parser,
      memberParams: () => {
        throw new Error('boom');
      },
    };
    expect(analyzeBridge(failingParams, '/p/x.bridge.js', source).members.at(-1).params).toBeNull();
  });
});

it('reads the JSDoc right before a name only', () => {
  expect(jsDocBefore('/** Doc. */\nname', 12)).toEqual({ description: 'Doc.' });
  expect(jsDocBefore('/** Doc. */\nx;\nname', 15)).toBeNull();
  expect(jsDocBefore('/** @param {string} a */\nname', 26)).toBeNull();
});

it('gives the type of a literal state value', () => {
  expect(
    [
      "'x'",
      '"x"',
      '`x`',
      'true',
      'null',
      '-1.5',
      '1_000',
      '[1, 2]',
      '[a]',
      '{"a": 1}',
      '{ a: 1 }',
      'new Map()',
      null,
    ].map(literalType),
  ).toEqual([
    'string',
    'string',
    'string',
    'boolean',
    'null',
    'number',
    'number',
    'number[]',
    'unknown[]',
    '{ a: number }',
    'object',
    null,
    null,
  ]);
});

describe('uses of an imported name in a module', () => {
  const HEAD = "import Card from './card.component.js';\n";
  /**
   * Whether the name at `at` (`|` the cursor) in `HEAD + body` resolves to the import.
   * @param {string} body
   * @param {string} at
   */
  const resolves = (body, at) => {
    const text = HEAD + body;
    const offset = text.indexOf(at.replace('|', ''), HEAD.length) + at.indexOf('|');
    return moduleReferenceAt(text, offset, statementsOf(text)) !== null;
  };

  it.each([
    ['app.register("Card", Card);', 'Ca|rd)'],
    ['app.route({ guards: [Card] });', '[Ca|rd]'],
    ['app.register({ Card });', '{ Ca|rd }'],
    ['x = cond ? Card : null;', '? Ca|rd :'],
    ['class X { m() { return Card; } }', 'return Ca|rd'],
    ['if (Card) { use(Card); }', 'use(Ca|rd)'],
    ['x = (a, Card);', '(a, Ca|rd)'],
    ['for (const Card of list) { }\nuse(Card);', 'use(Ca|rd)'],
    ['if (x) { const Card = 1; }\nuse(Card);', 'use(Ca|rd)'],
    ['{ const a = 1, Card = 2; }\nuse(Card);', 'use(Ca|rd)'],
    ['const f = ({ Card }) => Card;\nuse(Card);', 'use(Ca|rd)'],
    ['const f = Card => Card + 1;\nuse(Card);', 'use(Ca|rd)'],
  ])('resolves %j at %j', (body, at) => {
    expect(resolves(body, at)).toBe(true);
  });

  it.each([
    ['function f(Card) { return Card; }', 'f(Ca|rd)'],
    ['function f(Card) { return Card; }', 'return Ca|rd'],
    ['function f({ Card }) { return Card; }', 'return Ca|rd'],
    ['function f({ x: Card = 1 }) { return Card; }', 'return Ca|rd'],
    ['function f(a, Card = 1) { return Card; }', 'return Ca|rd'],
    ['const f = ({ Card }) => Card;', '=> Ca|rd'],
    ['const f = (Card) => Card.name;', '=> Ca|rd'],
    ['catch (Card) { use(Card); }', 'use(Ca|rd)'],
    ['for (const Card of list) { use(Card); }', 'use(Ca|rd)'],
    ['if (x) { const Card = 1; use(Card); }', 'use(Ca|rd)'],
    ['{ const a = 1, Card = 2; use(Card); }', 'use(Ca|rd)'],
    ['class X { Card() { return 1; } }', 'X { Ca|rd()'],
    ['use(this.Card);', 'this.Ca|rd'],
    ['const o = { Card: 1 };', '{ Ca|rd:'],
    ["use('Card');", "'Ca|rd'"],
    ['// Card', '// Ca|rd'],
  ])('does not resolve %j at %j', (body, at) => {
    expect(resolves(body, at)).toBe(false);
  });
});
