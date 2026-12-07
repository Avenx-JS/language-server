/**
 * Which globals JavaScript in a component may name, by avenx-core's rules
 * (`lib/core/expression/ops.js`):
 *
 * - a **template expression** (`{{ }}`, `@click="…"`, `data-ax-*`, `<@if>`,
 *   `<computed value>`) may name only `ALLOWED_GLOBALS`; every other global
 *   the host defines is refused at run time, `RESTRICTED_GLOBALS` by name at
 *   compile time;
 * - an **action or resource body** is ordinary JavaScript: a free name
 *   resolves to the page's global (`fetch`, `window`, `setTimeout`, …), except
 *   `DYNAMIC_CODE_GLOBALS` (`eval`, `Function`), refused everywhere.
 */

/**
 * The lists of avenx-core 1.0.0-rc.1, for a version that does not export them.
 * @type {Readonly<{ allowed: ReadonlyArray<string>, restricted: ReadonlyArray<string>, dynamicCode: ReadonlyArray<string> }>}
 */
export const DEFAULT_GLOBAL_RULES = Object.freeze({
  allowed: Object.freeze(
    (
      'Math JSON Array Object String Number Boolean Date Error Map Set Promise console parseInt parseFloat isNaN ' +
      'isFinite decodeURI decodeURIComponent encodeURI encodeURIComponent undefined NaN Infinity'
    ).split(' '),
  ),
  restricted: Object.freeze(
    (
      'window document localStorage sessionStorage location navigator history fetch alert confirm prompt ' +
      'setTimeout setInterval clearTimeout clearInterval XMLHttpRequest WebSocket global globalThis process eval ' +
      'Function Reflect Proxy Symbol require import structuredClone'
    ).split(' '),
  ),
  dynamicCode: Object.freeze(['eval', 'Function']),
});

/**
 * @typedef {object} GlobalRules
 * @property {ReadonlySet<string>} allowed What a template expression may name.
 * @property {ReadonlySet<string>} restricted What a template expression is refused by name.
 * @property {ReadonlySet<string>} dynamicCode What no JavaScript of a component may name.
 */

/** @type {WeakMap<object, Promise<GlobalRules>>} */
const cache = new WeakMap();

/**
 * The global rules of an avenx-core, its own lists where it exports them.
 * @param {import('../avenx/adapter.js').AvenxCore | null | undefined} core
 * @returns {Promise<GlobalRules>}
 */
export function globalRulesOf(core) {
  if (!core) {
    return Promise.resolve(toRules({}));
  }
  let rules = cache.get(core);
  if (!rules) {
    rules = Promise.resolve(typeof core.globalRules === 'function' ? core.globalRules() : null)
      .catch(() => null)
      .then((lists) => toRules(lists ?? {}));
    cache.set(core, rules);
  }
  return rules;
}

/**
 * @param {{ allowed?: string[] | null, restricted?: string[] | null, dynamicCode?: string[] | null }} lists
 * @returns {GlobalRules}
 */
function toRules({ allowed, restricted, dynamicCode }) {
  return {
    allowed: new Set(allowed ?? DEFAULT_GLOBAL_RULES.allowed),
    restricted: new Set(restricted ?? DEFAULT_GLOBAL_RULES.restricted),
    dynamicCode: new Set(dynamicCode ?? DEFAULT_GLOBAL_RULES.dynamicCode),
  };
}
