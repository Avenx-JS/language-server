/**
 * The ambient declaration file of the JavaScript service: what avenx-core
 * provides at run time on top of `lib.es2023`.
 */
import { readFileSync } from 'node:fs';

/** The fixed part: `console`, `$emit`, `$refs`. */
const STATIC = readFileSync(new URL('./ambient.d.ts', import.meta.url), 'utf8');

/** Names {@link STATIC} declares. */
const DECLARED = new Set(['console', '$emit', '$refs', 'props']);

/**
 * Global values of `lib.es2023`; an allowed global among them needs no
 * declaration. Only what avenx-core could list is here.
 */
const ES_GLOBALS = new Set(
  (
    'Math JSON Array Object String Number Boolean Date Error Map Set WeakMap WeakSet Promise RegExp Symbol BigInt ' +
    'Intl Proxy Reflect ArrayBuffer DataView Atomics SharedArrayBuffer Int8Array Uint8Array Uint8ClampedArray ' +
    'Int16Array Uint16Array Int32Array Uint32Array Float32Array Float64Array BigInt64Array BigUint64Array ' +
    'EvalError RangeError ReferenceError SyntaxError TypeError URIError AggregateError WeakRef FinalizationRegistry ' +
    'parseInt parseFloat isNaN isFinite decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape ' +
    'eval Function globalThis undefined NaN Infinity'
  ).split(' '),
);

/** The fallback when avenx-core does not expose its list (`ALLOWED_GLOBALS` of 1.0.0-rc.1). */
export const DEFAULT_ALLOWED_GLOBALS = Object.freeze(
  (
    'Math JSON Array Object String Number Boolean Date Error Map Set Promise console parseInt parseFloat isNaN ' +
    'isFinite decodeURI decodeURIComponent encodeURI encodeURIComponent undefined NaN Infinity'
  ).split(' '),
);

/**
 * The ambient file: the fixed declarations plus `declare var name: any;` for
 * every allowed global and bare helper (`$route`, `$watch`, …) that neither
 * they nor the ES library declare.
 * @param {object} [options]
 * @param {ReadonlyArray<string> | null} [options.allowedGlobals] avenx-core's `ALLOWED_GLOBALS`.
 * @param {ReadonlyArray<string>} [options.bareHelpers] `$…` names actions and expressions use without `this.`.
 * @returns {string}
 */
export function ambientDeclarations({ allowedGlobals = null, bareHelpers = [] } = {}) {
  const extra = [...(allowedGlobals ?? DEFAULT_ALLOWED_GLOBALS), ...bareHelpers].filter(
    (name, index, all) =>
      /^[A-Za-z_$][\w$]*$/.test(name) && !DECLARED.has(name) && !ES_GLOBALS.has(name) && all.indexOf(name) === index,
  );
  const lines = extra.map((name) => `declare var ${name}: any;`);
  return lines.length ? `${STATIC}\n// From the project's avenx-core.\n${lines.join('\n')}\n` : STATIC;
}
