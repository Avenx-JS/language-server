// What TypeScript's completions may offer where (#37): the filter rules, and a
// sweep over every position of the doc fixtures.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completionAt, filterEntries, withoutFrame } from '../../src/javascript/features.js';
import { DEFAULT_GLOBAL_RULES, globalRulesOf } from '../../src/javascript/globals.js';
import { fixtures, regionsOf } from '../regions/helpers.js';
import { createWorkspace } from './helpers.js';

const RULES = await globalRulesOf(null);
const STATEMENT_KEYWORDS = new Set(
  (
    'if else for while do switch case default break continue return throw try catch finally const let var ' +
    'function class import export debugger with await yield async'
  ).split(' '),
);

/** @param {string} name @param {string} kind @param {string} [sortText] */
const entry = (name, kind, sortText = '15') => ({ name, kind, sortText });

describe('filterEntries', () => {
  const entries = [
    entry('words', 'warning', '18'),
    entry('__ax_each', 'function', '11'),
    entry('arguments', 'local var', '11'),
    entry('count', 'let', '11'),
    entry('console', 'var'),
    entry('fetch', 'function'),
    entry('Intl', 'module'),
    entry('eval', 'function'),
    entry('$route', 'var'),
    entry('escape', 'function', 'z15'),
    entry('if', 'keyword'),
    entry('await', 'keyword'),
    entry('typeof', 'keyword'),
  ];
  const names = (options) =>
    filterEntries(entries, { rules: RULES, bareHelpers: ['$route'], member: false, ...options }).map((e) => e.name);

  it('keeps action bodies to what avenx-core resolves there: the page globals, not eval', () => {
    expect(names({ expression: false })).toEqual([
      'count',
      'console',
      'fetch',
      'Intl',
      '$route',
      'escape',
      'if',
      'await',
      'typeof',
    ]);
  });

  it('keeps template expressions to the allowed globals, the helpers and expression keywords', () => {
    expect(names({ expression: true })).toEqual(['count', 'console', '$route', 'typeof']);
  });

  it('keeps every member but frame names and warnings', () => {
    expect(names({ expression: true, member: true })).toEqual(
      entries.map((e) => e.name).filter((name) => name !== 'words' && name !== '__ax_each'),
    );
  });
});

describe('globalRulesOf', () => {
  it("uses avenx-core's lists, and the 1.0.0-rc.1 lists without one", async () => {
    expect([...RULES.allowed]).toEqual(DEFAULT_GLOBAL_RULES.allowed);
    const core = { globalRules: async () => ({ allowed: ['Math'], restricted: null, dynamicCode: ['eval'] }) };
    const rules = await globalRulesOf(core);
    expect([...rules.allowed]).toEqual(['Math']);
    expect([...rules.restricted]).toEqual(DEFAULT_GLOBAL_RULES.restricted);
    expect(await globalRulesOf(core)).toBe(rules);
    const broken = await globalRulesOf({ globalRules: async () => Promise.reject(new Error('x')) });
    expect([...broken.dynamicCode]).toEqual(['eval', 'Function']);
  });
});

describe('withoutFrame', () => {
  it("drops the frame's this parameter", () => {
    expect(withoutFrame('function load(this: __ax_Component, event: any): Promise<void>')).toBe(
      'function load(event: any): Promise<void>',
    );
    expect(withoutFrame('function load(this: __ax_Component): Promise<void>')).toBe('function load(): Promise<void>');
  });
});

describe('every position of the doc fixtures', () => {
  const components = fixtures('docs').filter(([name]) => name.endsWith('.js'));
  let workspace;
  beforeAll(async () => {
    workspace = await createWorkspace(
      Object.fromEntries(components.map(([name, text]) => [`src/components/${name}`, text])),
    );
  });
  afterAll(() => workspace.dispose());

  it.each(components)(
    '%s offers no frame name, warning or refused name, and no statement in an expression',
    async (name, text) => {
      const uri = workspace.open(`src/components/${name}`);
      const document = workspace.documents.get(uri);
      const service = await workspace.registry.serviceFor(uri);
      const map = regionsOf(name, text);
      let asked = 0;
      for (let offset = 0; offset <= text.length; offset++) {
        const hit = map.at(offset);
        if (!hit || (hit.type !== 'expression' && hit.type !== 'actionBody')) {
          continue;
        }
        const answer = await completionAt(
          { service, document, offset, hit },
          { rules: RULES, bareHelpers: ['$route', '$emit'], snippets: true },
        );
        asked++;
        for (const { label } of answer?.items ?? []) {
          expect(label.startsWith('__ax_'), `${label} at ${offset}`).toBe(false);
          expect(label, `at ${offset}`).not.toBe('arguments');
          expect(RULES.dynamicCode.has(label) && !answer.member, `${label} at ${offset}`).toBe(false);
          if (hit.type === 'expression' && !answer.member) {
            expect(STATEMENT_KEYWORDS.has(label), `${label} at ${offset}`).toBe(false);
            expect(RULES.restricted.has(label), `${label} at ${offset}`).toBe(false);
          }
        }
      }
      expect(asked).toBeGreaterThan(0);
    },
    60000,
  );
});
