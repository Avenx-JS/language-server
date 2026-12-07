/**
 * TypeScript diagnostics the type check (`avenx.diagnostics.typeCheck`, #39)
 * never reports: they repeat an Avenx check, or the generated file causes
 * them by design rather than the user's code. One entry per code, with why.
 *
 * Implicit-any errors (7005, 7006, 7031, 7034) are not listed: the service
 * compiles with `noImplicitAny: false` (see `compilerOptions` in
 * `service.js`), so TypeScript does not produce them.
 * @type {ReadonlyMap<number, string>}
 */
export const SUPPRESSED_CODES = new Map([
  // "Cannot find name 'x'." avenx-core reports undeclared names itself, as AVX_W03.
  [2304, 'Cannot find name: reported by avenx-core as AVX_W03.'],
  // "Cannot find name 'x'. Did you mean 'y'?" The same, with a suggestion.
  [2552, 'Cannot find name (with a suggestion): reported by avenx-core as AVX_W03.'],
  // "The 'this' context of type 'void' is not assignable …": a bare action call
  // (`@click="reset()"`) calls a function the generated file declares with a
  // `this` type; avenx-core binds `this` to the component for it.
  [2684, "The 'this' context of a bare action call: avenx-core binds it to the component."],
]);

/**
 * @param {number} code TypeScript's diagnostic code.
 * @returns {boolean} Whether the type check drops it.
 */
export function isSuppressed(code) {
  return SUPPRESSED_CODES.has(code);
}
