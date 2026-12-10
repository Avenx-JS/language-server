/**
 * The single place where the server touches avenx-core (NFR-1).
 *
 * Nothing else in the server imports `avenx-core`: when its internal API
 * changes, only this module changes. The server prefers the avenx-core
 * installed in the user's project (resolved like `require.resolve` from the
 * project root) and falls back to the copy bundled with the server.
 *
 * APIs differ between avenx-core versions (the published 1.0.0-rc.1 has no
 * `avenx-core/integration` and no `findAccessibilityIssues`), so every API but
 * `componentNameFromFile` is optional: it is `null` when the loaded version
 * lacks it, and `AvenxCore.missing` lists what is absent.
 *
 * Bridged until avenx-core offers an API (upstream issues, see #5):
 * - The config schema is a copy of `schema/avenx.config.schema.json` from
 *   avenx-js main (generated from CONFIG_SCHEMA, last changed in c6d0995, 2026-11-24):
 *   the published rc.1 package does not contain it.
 * - Project roots are found by `avenx.config.json`. avenx-core's
 *   `findProjectRoot` looks for `package.json` instead.
 * - The component scan follows the compiler (`processComponents` /
 *   `collectComponentNames`: every `*.component.js` below `srcDir`, every
 *   `*.page.js` below `srcDir/pages`). avenx-core's `findRegisteredComponents`
 *   returns names only, scans `src/components` only and caches for 2 s.
 * - The region model (#6) reads markup with avenx-core's own lexer and
 *   declaration scanner (`tokenizeMarkup`, `scanTags`, …). No entry point
 *   exports them, so they are imported by file path, see {@link MarkupParser}.
 * - Diagnostics (#7) run the `avenx check` pipeline on editor text: there is no
 *   in-memory `checkSource` yet. The compiler's Atlas / Rewind reports, its
 *   logger and the diagnostic catalogue are imported by file path, see
 *   {@link AvenxCore#checker} and `check.js`.
 * - Bridges (navigation and hover, #14) are read with the compiler's
 *   `BridgeParser.js`, imported by file path, see {@link AvenxCore#bridgeParser}.
 * - `<action>` / `<resource>` bodies are parsed with the JavaScript parser the
 *   compiler's `codegen/actions.js` uses: avenx-core's own on main, acorn in
 *   1.0.0-rc.1. See {@link AvenxCore#actionParser}.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import semver from 'semver';
import { formatError } from '../logger.js';
import { pathKey } from '../project/paths.js';
import { Checker, CHECK_MODULES, OPTIONAL_CHECK_MODULES, RC1_BUILTIN_COMPONENTS } from './check.js';

export const CONFIG_FILE_NAME = 'avenx.config.json';

/** The compiler's bridge analysis, see {@link AvenxCore#bridgeParser}. */
export const BRIDGE_PARSER_MODULE = 'lib/compiler/BridgeParser.js';

/** The functions of `BridgeParser.js` the server uses; all must be there. */
const BRIDGE_PARSER_FUNCTIONS = ['analyzeBridge', 'resolveBridgeSpecifier', 'memberParams', 'memberBodySpan'];

/**
 * @typedef {object} BridgeMember
 * @property {string} name The member's name.
 * @property {'state' | 'getter' | 'action' | 'property'} kind What declares it.
 * @property {number} valueStart Offset of the member's name in the bridge source.
 * @property {{ start: number, end: number } | null} [body] Of a getter or action.
 */

/**
 * @typedef {object} BridgeParser
 * @property {(filePath: string, source: string) => ({ name: string, members: BridgeMember[] } | null)} analyzeBridge
 *   The bridge a module declares; null when it is not built on `bridge()`.
 * @property {(fromFile: string, specifier: string) => string | null} resolveBridgeSpecifier
 *   The `.bridge.js` file a relative specifier names; null for anything else.
 * @property {(source: string, bodyStart: number) => string} memberParams The parameters of an action.
 * @property {(source: string, valueStart: number) => { start: number, end: number } | null} memberBodySpan
 *   The body of a getter or action.
 */

/**
 * The avenx-core internals an {@link ActionParser} reads, by path inside the
 * package. Both exist on avenx-js main (2026-12); 1.0.0-rc.1 has neither and
 * parses action bodies with acorn, resolved from the package directory.
 */
export const ACTION_PARSER_MODULES = Object.freeze({
  /** avenx-core's own JavaScript parser; `codegen/actions.js` imports it on main. */
  jsParser: 'lib/compiler/parser/js/parser.js',
  /** `toResourceBody`: how a `<resource>` body becomes a function body on main. */
  resourceBody: 'lib/compiler/parser/resourceBody.js',
});

/**
 * The options `compileActionToSource` (`lib/compiler/codegen/actions.js`)
 * parses an action or resource body with. `strict` because the emitted bundle
 * is `'use strict'`; acorn has no such option, so for acorn the source gets a
 * `'use strict'` directive instead, see {@link loadActionParser}.
 */
export const ACTION_PARSE_OPTIONS = Object.freeze({
  ecmaVersion: 'latest',
  sourceType: 'script',
  strict: true,
  allowAwaitOutsideFunction: true,
  allowReturnOutsideFunction: true,
  allowSuperOutsideMethod: false,
});

/** Makes acorn read a body as strict code. Offsets are shifted back by its length. */
const STRICT_DIRECTIVE = "'use strict';";

/**
 * The first syntax error of an action or resource body.
 * @typedef {object} ActionSyntaxError
 * @property {string} message The parser's message, e.g. `Unexpected token (1:8)`.
 * @property {number} pos UTF-16 offset into the parsed source.
 */

/**
 * avenx-core's reading of `<action>` / `<resource>` bodies, as the build does it.
 * @typedef {object} ActionParser
 * @property {'avenx-core' | 'acorn'} name Which parser it is.
 * @property {(source: string) => ActionSyntaxError | null} parse Parses a function
 *   body with {@link ACTION_PARSE_OPTIONS}; null when it parses.
 * @property {(source: string) => string} resourceBody What the compiler parses for
 *   a `<resource>` body (a bare expression gets a `return`); `source` is trimmed.
 */

/** The expression language's global lists, see {@link AvenxCore#globalRules}. */
export const EXPRESSION_OPS_MODULE = 'lib/core/expression/ops.js';

/**
 * @typedef {object} GlobalRules See {@link AvenxCore#globalRules}.
 * @property {string[] | null} allowed `ALLOWED_GLOBALS`: all a template expression may name.
 * @property {string[] | null} restricted `RESTRICTED_GLOBALS`: refused in expressions by name.
 * @property {string[] | null} dynamicCode `DYNAMIC_CODE_GLOBALS`: refused everywhere.
 */

/** Compiler defaults for the options the project model reads. */
export const CONFIG_DEFAULTS = Object.freeze({ srcDir: 'src', distDir: 'dist' });

/** Directory below `srcDir` the compiler scans for pages. */
export const PAGES_DIR = 'pages';

let schema;

/**
 * The avenx.config.json JSON schema (draft-07).
 * @returns {object}
 */
export function configSchema() {
  schema ??= JSON.parse(readFileSync(new URL('./avenx.config.schema.json', import.meta.url), 'utf8'));
  return schema;
}

const serverPackage = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

/**
 * The avenx-core versions the server supports: the range it depends on itself.
 * A workspace avenx-core outside it is still used, with a warning.
 */
export const SUPPORTED_RANGE = serverPackage.dependencies['avenx-core'];

/**
 * @param {string} version
 * @returns {boolean} Whether `version` lies in {@link SUPPORTED_RANGE}, pre-releases included.
 */
export function isSupportedVersion(version) {
  return semver.satisfies(version, SUPPORTED_RANGE, { includePrerelease: true });
}

/**
 * @typedef {object} AvenxCoreLocation
 * @property {string} version From the package's `package.json`.
 * @property {string} dir The package directory.
 */

/**
 * Finds the `avenx-core` package Node would resolve from `fromDir`, the way a
 * project's own build would see it.
 *
 * Only `package.json` is read; nothing from the package is executed.
 * `require.resolve('avenx-core/package.json')` is not used because
 * avenx-core's `exports` map does not expose it.
 * @param {string} fromDir
 * @returns {AvenxCoreLocation | null}
 */
export function resolveAvenxCore(fromDir) {
  const lookupPaths = createRequire(join(resolve(fromDir), 'noop.js')).resolve.paths('avenx-core') ?? [];
  for (const nodeModules of lookupPaths) {
    const dir = join(nodeModules, 'avenx-core');
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) {
      continue;
    }
    try {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      if (pkg.name === 'avenx-core' && typeof pkg.version === 'string') {
        return { version: pkg.version, dir };
      }
    } catch {
      // An unreadable or broken manifest is not a usable avenx-core; keep looking.
    }
  }
  return null;
}

/**
 * The avenx-core bundled with the server (its own dependency).
 * @returns {AvenxCoreLocation | null} Null only for a broken server installation.
 */
export function bundledAvenxCore() {
  return resolveAvenxCore(dirname(fileURLToPath(import.meta.url)));
}

/**
 * The avenx-core the server would use for a project at `root`: the workspace
 * installation if there is one, else the bundled one. Reads `package.json`
 * files only, so it is safe for `--version`.
 * @param {string} root
 * @param {{ preferWorkspace?: boolean }} [options]
 * @returns {(AvenxCoreLocation & { source: 'workspace' | 'bundled', supported: boolean }) | null}
 */
export function locateAvenxCore(root, { preferWorkspace = true } = {}) {
  const workspace = preferWorkspace ? resolveAvenxCore(root) : null;
  if (workspace) {
    return { ...workspace, source: 'workspace', supported: isSupportedVersion(workspace.version) };
  }
  const bundled = bundledAvenxCore();
  return bundled && { ...bundled, source: 'bundled', supported: isSupportedVersion(bundled.version) };
}

/**
 * One-line description of a located avenx-core, as used in the log and in
 * `--version`: `avenx-core 1.0.0 (workspace, /path/to/avenx-core)`.
 * @param {{ version: string, dir: string, source: string, supported: boolean }} core
 * @returns {string}
 */
export function describeAvenxCore(core) {
  const text = `avenx-core ${core.version} (${core.source}, ${core.dir})`;
  return core.supported ? text : `${text}, outside the supported range ${SUPPORTED_RANGE}`;
}

/**
 * Structured diagnostic record of the avenx-core diagnostic channel
 * (`lib/compiler/diagnostics/diagnostic.schema.json`). `line` and `column`
 * are 1-based, columns in UTF-16 code units; see `AvenxDocument.rangeAt*`.
 * @typedef {object} AvenxDiagnosticRecord
 * @property {string | null} file The file path, or null if unknown.
 * @property {string} code `AVX_…`
 * @property {'warning' | 'error'} severity Severity level.
 * @property {string} message Message text without colors, code bracket or code frame.
 * @property {number} [line] 1-based line, where available.
 * @property {number} [column] 1-based column, where available.
 * @property {string} [frame] Caret-formatted code frame, if available.
 */

/**
 * One finding of avenx-core's static accessibility checks. `line` / `column`
 * are 1-based; `length` covers the tag name.
 * @typedef {object} AccessibilityIssue
 * @property {string} code `AVX_W65`…`AVX_W75`.
 * @property {string} message Includes what to do about it.
 * @property {string} [remedy] The fix on its own.
 * @property {number} [line] 1-based line.
 * @property {number} [column] 1-based column.
 * @property {number} [length] Length of the marked text.
 */

/** Where each API comes from: entry point and export name. */
const APIS = {
  componentNameFromFile: ['tooling', 'componentNameFromFile'],
  findProjectRoot: ['tooling', 'findProjectRoot'],
  findRegisteredComponents: ['tooling', 'findRegisteredComponents'],
  findInvalidComponentTags: ['tooling', 'findInvalidComponentTags'],
  findAccessibilityIssues: ['tooling', 'findAccessibilityIssues'],
  extractLintableTemplate: ['tooling', 'extractLintableTemplate'],
  avenxTemplateParser: ['tooling', 'avenxTemplateParser'],
  ComponentParser: ['integration', 'ComponentParser'],
  StyleProcessor: ['integration', 'StyleProcessor'],
  BuildError: ['integration', 'BuildError'],
  AvenxErrorCodes: ['integration', 'AvenxErrorCodes'],
};

/** Entry points loaded with the core. `tooling` must load, the others may be absent. */
const ENTRIES = { tooling: 'avenx-core/tooling', integration: 'avenx-core/integration' };

/** Loaded on demand: it imports `prettier`, which avenx-core does not depend on. */
const PRETTIER_PLUGIN_ENTRY = 'avenx-core/tooling/prettierPlugin';

/**
 * The avenx-core internals that make up a {@link MarkupParser}, by path inside
 * the package. Identical in 1.0.0-rc.1 and on avenx-js main (2026-11).
 */
const PARSER_MODULES = {
  markupLexer: 'lib/core/utils/markupLexer.js',
  tagScanner: 'lib/compiler/parser/tokenizer.js',
  htmlTree: 'lib/compiler/parser/htmlTree.js',
  declarations: 'lib/compiler/parser/declarations.js',
};

/** `DECLARATION_TAGS` of 1.0.0-rc.1, which does not export it (main does). */
const RC1_DECLARATION_TAGS = ['state', 'computed', 'action', 'resource', 'contract', '@contract'];

/**
 * avenx-core's own readers for template markup and declarations, as the
 * compiler uses them. All offsets are UTF-16 offsets into the string passed in.
 * @typedef {object} MarkupParser
 * @property {(source: string) => object[]} tokenizeMarkup The one template lexer
 *   (`lib/core/utils/markupLexer.js`); never throws, tokens tile the source.
 * @property {(source: string, start: number) => number} interpolationEnd End of the
 *   `{{ }}` / `{{{ }}}` / `{% %}` opening at `start`, or -1.
 * @property {(source: string, wanted: Set<string>) => object[]} scanTags The quote-aware
 *   declaration scanner `parseDeclarations` uses (`lib/compiler/parser/tokenizer.js`).
 * @property {(source: string, start: number, end: number) => object} parseAttributeRegion
 *   Reads the attributes between two offsets, as `scanTags` does.
 * @property {ReadonlySet<string>} declarationTags Lower-case declaration tag names.
 * @property {ReadonlySet<string>} voidTags Lower-case HTML void element names.
 * @property {((raw: string) => { value: unknown }) | null} readStateValue How the compiler
 *   coerces a `<state>` value (`"0"` → `0`), `readStateValue` / `coerceValue` of
 *   `declarations.js`; null when this version has neither.
 */

/**
 * Loads the {@link MarkupParser} of the avenx-core package in `dir`.
 * @param {string} dir
 * @returns {Promise<MarkupParser | null>} Null when this version does not have the internals.
 */
export async function loadMarkupParser(dir) {
  const load = (path) => import(pathToFileURL(join(dir, ...path.split('/'))).href);
  try {
    const [lexer, scanner] = await Promise.all([load(PARSER_MODULES.markupLexer), load(PARSER_MODULES.tagScanner)]);
    // Constants only; a version without them still has a usable parser.
    const [htmlTree, declarations] = await Promise.all(
      [PARSER_MODULES.htmlTree, PARSER_MODULES.declarations].map((path) => load(path).catch(() => ({}))),
    );
    const parser = {
      tokenizeMarkup: lexer.tokenizeMarkup,
      interpolationEnd: lexer.interpolationEnd,
      scanTags: scanner.scanTags,
      parseAttributeRegion: scanner.parseAttributeRegion,
      declarationTags: new Set(declarations.DECLARATION_TAGS ?? RC1_DECLARATION_TAGS),
      voidTags: new Set(htmlTree.DEFAULT_VOID_TAGS ?? []),
      readStateValue:
        typeof declarations.readStateValue === 'function'
          ? declarations.readStateValue
          : typeof declarations.coerceValue === 'function'
            ? (raw) => ({ value: declarations.coerceValue(raw) })
            : null,
    };
    const complete = ['tokenizeMarkup', 'interpolationEnd', 'scanTags', 'parseAttributeRegion'].every(
      (name) => typeof parser[name] === 'function',
    );
    return complete ? Object.freeze(parser) : null;
  } catch {
    return null;
  }
}

/**
 * Loads the {@link ActionParser} of the avenx-core package in `dir`: its own
 * JavaScript parser where it has one (avenx-js main), else the acorn it
 * depends on (1.0.0-rc.1), resolved from the package directory as its
 * `codegen/actions.js` resolves it. The server has no parser of its own, so
 * the editor and the build cannot disagree.
 *
 * `compileActionToSource` itself is not used: its `ExpressionCodegenError`
 * keeps only the message, not the position (1.0.0-rc.1 and main, 2026-12),
 * and in 1.0.0-rc.1 it reads the body as sloppy code, although the bundle is
 * strict.
 * @param {string} dir
 * @returns {Promise<ActionParser | null>} Null when this version has neither parser.
 */
export async function loadActionParser(dir) {
  const path = (module) => join(dir, ...module.split('/'));
  const load = (module) => import(pathToFileURL(path(module)).href);
  try {
    let parse;
    let name;
    if (existsSync(path(ACTION_PARSER_MODULES.jsParser))) {
      const module = await load(ACTION_PARSER_MODULES.jsParser);
      if (typeof module.parse !== 'function') {
        return null;
      }
      name = 'avenx-core';
      parse = (source) => syntaxErrorOf(() => module.parse(source, ACTION_PARSE_OPTIONS), 0);
    } else {
      // From the real directory, as Node resolves avenx-core's own imports:
      // a linked avenx-core (pnpm, npm link) has acorn next to its target.
      const acorn = createRequire(join(realpathSync(dir), 'package.json'))('acorn');
      if (typeof acorn?.parse !== 'function') {
        return null;
      }
      const { strict, ...options } = ACTION_PARSE_OPTIONS;
      name = 'acorn';
      parse = (source) =>
        syntaxErrorOf(() => acorn.parse(strict ? STRICT_DIRECTIVE + source : source, options), STRICT_DIRECTIVE.length);
    }
    const resource = existsSync(path(ACTION_PARSER_MODULES.resourceBody))
      ? await load(ACTION_PARSER_MODULES.resourceBody).catch(() => ({}))
      : {};
    const resourceBody =
      typeof resource.toResourceBody === 'function'
        ? (source) => String(resource.toResourceBody(source))
        : rc1ResourceBody;
    return Object.freeze({ name, parse, resourceBody });
  } catch {
    return null;
  }
}

/**
 * Runs a parse and turns a syntax error into an {@link ActionSyntaxError}.
 * Anything else (a crash inside the parser, a stack overflow) is no finding.
 * @param {() => unknown} run
 * @param {number} shift Characters the parser saw in front of the body.
 * @returns {ActionSyntaxError | null}
 */
function syntaxErrorOf(run, shift) {
  try {
    run();
    return null;
  } catch (error) {
    if (!(error instanceof SyntaxError) || !Number.isInteger(error.pos)) {
      return null;
    }
    return { message: String(error.message), pos: Math.max(0, error.pos - shift) };
  }
}

/**
 * How 1.0.0-rc.1's `parseDeclarations` turns a `<resource>` body into a
 * function body (inline there, not exported): one without `;` that does not
 * start with `return` is returned.
 * @param {string} source
 * @returns {string}
 */
function rc1ResourceBody(source) {
  const body = source.trim();
  return !body.startsWith('return') && !body.includes(';') ? `return ${body};` : body;
}

/**
 * A loaded avenx-core. Use the methods and API properties of this object;
 * never import avenx-core anywhere else.
 */
export class AvenxCore {
  /**
   * @param {AvenxCoreLocation & { source: 'workspace' | 'bundled' }} location
   * @param {Record<string, object | null>} modules The loaded entry points, `null` when absent.
   * @param {MarkupParser | null} [markupParser]
   */
  constructor(location, modules, markupParser = null) {
    /** @type {'workspace' | 'bundled'} */
    this.source = location.source;
    this.version = location.version;
    this.dir = location.dir;
    this.supported = isSupportedVersion(location.version);
    /** @type {string[]} Names of the APIs this version does not offer. */
    this.missing = [];

    /** @type {((fileName: string) => string)} */
    this._componentNameFromFile = undefined;
    /** @type {((projectRoot: string, componentsDir?: string) => string[]) | null} */
    this.findRegisteredComponents = null;
    /** @type {((filePath: string, fallbackRoot: string) => string) | null} */
    this.findProjectRoot = null;
    /** @type {Function | null} */
    this.findInvalidComponentTags = null;
    /** @type {Function | null} */
    this.findAccessibilityIssues = null;
    /** @type {((source: string) => string) | null} */
    this.extractLintableTemplate = null;
    /** @type {object | null} */
    this.avenxTemplateParser = null;
    /** @type {Function | null} */
    this.ComponentParser = null;
    /** @type {Function | null} */
    this.StyleProcessor = null;
    /** @type {Function | null} */
    this.BuildError = null;
    /** @type {Record<string, string> | null} */
    this.AvenxErrorCodes = null;

    for (const [api, [entry, name]] of Object.entries(APIS)) {
      const value = modules[entry]?.[name];
      if (value === undefined) {
        this.missing.push(api);
      }
      this[api === 'componentNameFromFile' ? '_componentNameFromFile' : api] = value ?? null;
    }
    if (typeof this._componentNameFromFile !== 'function') {
      throw new Error('avenx-core/tooling does not export componentNameFromFile.');
    }
    /** @type {MarkupParser | null} */
    this.markupParser = markupParser;
    if (!markupParser) {
      this.missing.push('markupParser');
    }
    this._prettierPlugin = undefined;
    this._checker = undefined;
    this._metadata = undefined;
    this._builtins = undefined;
    this._catalogue = undefined;
    this._bridgeParser = undefined;
    this._actionParser = undefined;
    this._globalRules = undefined;
  }

  /**
   * Avenx's tags, their attributes and the lifecycle action names, from this
   * avenx-core where it has them (the VS Code html-data it ships and
   * `LIFECYCLE_HOOK_KEYS`), else from the copy bundled with the server.
   * @returns {Promise<LanguageMetadata>}
   */
  async languageMetadata() {
    this._metadata ??= loadLanguageMetadata(this.dir);
    return this._metadata;
  }

  /**
   * The component tags the framework provides (`<VirtualList>`), from
   * `builtinComponents.js` of this avenx-core; versions without it get the
   * list 1.0.0-rc.1 ships. Only that module is loaded, not the compiler.
   * @returns {Promise<ReadonlyArray<string>>}
   */
  async builtinComponents() {
    this._builtins ??= import(pathToFileURL(join(this.dir, ...OPTIONAL_CHECK_MODULES.builtins.split('/'))).href)
      .then((module) => [...(module.BUILTIN_COMPONENTS ?? [])].filter((name) => typeof name === 'string'))
      .catch(() => null)
      .then((names) => Object.freeze(names?.length ? names : [...RC1_BUILTIN_COMPONENTS]));
    return this._builtins;
  }

  /**
   * The entry of `avenx explain <code>`: avenx-core's diagnostic catalogue,
   * loaded on its own (not with the compiler).
   * @param {string} code `AVX_W29`, also `W29` / `avx_w29`.
   * @returns {Promise<CatalogueEntry | null>} Null for an unknown code or a version without the catalogue.
   */
  async explain(code) {
    this._catalogue ??= import(pathToFileURL(join(this.dir, ...OPTIONAL_CHECK_MODULES.catalogue.split('/'))).href)
      .then((module) => (typeof module.getDiagnostic === 'function' ? module.getDiagnostic : null))
      .catch(() => null);
    const getDiagnostic = await this._catalogue;
    let entry;
    try {
      entry = getDiagnostic?.(code);
    } catch {
      return null;
    }
    if (!entry || typeof entry.code !== 'string' || typeof entry.summary !== 'string') {
      return null;
    }
    const text = (value) => (typeof value === 'string' ? value : undefined);
    return {
      code: entry.code,
      name: text(entry.name),
      severity: text(entry.severity),
      summary: entry.summary,
      causes: stringList(entry.causes) ?? [],
      remedies: stringList(entry.remedies) ?? [],
      docsUrl: text(entry.docsUrl),
    };
  }

  /**
   * Runs `avenx check` on editor text, see `check.js`. Loaded on first use,
   * because it pulls in the whole compiler.
   * @returns {Promise<Checker | null>} Null when this version lacks a needed module.
   */
  async checker() {
    this._checker ??= loadChecker(this.dir).catch(() => null);
    return this._checker;
  }

  /**
   * The compiler's static analysis of bridge modules (`BridgeParser.js`),
   * loaded on its own: it needs neither the rest of the compiler nor a build.
   * @returns {Promise<BridgeParser | null>} Null when this version lacks it.
   */
  async bridgeParser() {
    this._bridgeParser ??= import(pathToFileURL(join(this.dir, ...BRIDGE_PARSER_MODULE.split('/'))).href)
      .then((module) => {
        const functions = BRIDGE_PARSER_FUNCTIONS.map((name) => [name, module[name]]);
        return functions.every(([, value]) => typeof value === 'function')
          ? Object.freeze(Object.fromEntries(functions))
          : null;
      })
      .catch(() => null);
    return this._bridgeParser;
  }

  /**
   * Which globals JavaScript in a component may name, from
   * `lib/core/expression/ops.js` (the same lists in 1.0.0-rc.1 and on main),
   * loaded on first use: `allowed` (`ALLOWED_GLOBALS`, all a template
   * expression may name), `restricted` (`RESTRICTED_GLOBALS`, refused in
   * expressions by name) and `dynamicCode` (`DYNAMIC_CODE_GLOBALS`, refused
   * in action bodies too). A list this avenx-core lacks is null.
   * @returns {Promise<GlobalRules>}
   */
  async globalRules() {
    const list = (value) =>
      value instanceof Set || Array.isArray(value) ? [...value].filter((name) => typeof name === 'string') : null;
    this._globalRules ??= import(pathToFileURL(join(this.dir, ...EXPRESSION_OPS_MODULE.split('/'))).href)
      .then((module) => ({
        allowed: list(module.ALLOWED_GLOBALS),
        restricted: list(module.RESTRICTED_GLOBALS),
        dynamicCode: list(module.DYNAMIC_CODE_GLOBALS),
      }))
      .catch(() => ({ allowed: null, restricted: null, dynamicCode: null }));
    return this._globalRules;
  }

  /**
   * The parser the compiler reads `<action>` / `<resource>` bodies with, see
   * {@link loadActionParser}. Loaded on first use, then cached.
   * @returns {Promise<ActionParser | null>} Null when this version lacks it.
   */
  async actionParser() {
    this._actionParser ??= loadActionParser(this.dir);
    return this._actionParser;
  }

  /**
   * The registered name of a component or page file, as the compiler derives
   * it (`user-card.component.js` → `UserCard`, `home.page.js` → `Home`; the
   * same for `.avx`).
   * @param {string} fileName A base name ending in `.component.js`, `.page.js`,
   *   `.component.avx` or `.page.avx`.
   * @returns {string}
   */
  componentNameFromFile(fileName) {
    // avenx-core only strips ".component.js": hand it that spelling of an
    // .avx component, and strip ".page.js" / ".page.avx" first so pages get
    // the same PascalCase derivation the compiler applies to them.
    return this._componentNameFromFile(
      fileName.replace(/\.page\.(?:js|avx)$/, '').replace(/\.component\.avx$/, '.component.js'),
    );
  }

  /**
   * The static accessibility checks the ESLint rule `template-accessibility`
   * runs, on a whole component or page file.
   * @param {string} source The file's text.
   * @param {object} options
   * @param {string} options.fileName Base name, for the component name in messages.
   * @param {string[]} [options.customVoidTags] `voidTags` of avenx.config.json.
   * @returns {AccessibilityIssue[] | null} Null when this avenx-core lacks the checks.
   */
  accessibilityIssues(source, { fileName, customVoidTags = [] }) {
    if (typeof this.findAccessibilityIssues !== 'function' || typeof this.extractLintableTemplate !== 'function') {
      return null;
    }
    try {
      // Declarations are blanked out with their line breaks kept, so the
      // issues' positions are positions in the file.
      const template = this.extractLintableTemplate(source);
      const lines = template.split(/\r\n|\r|\n/);
      const issues = this.findAccessibilityIssues(template, {
        componentName: this.componentNameFromFile(fileName),
        customVoidTags: Array.isArray(customVoidTags) ? customVoidTags : [],
      });
      return (Array.isArray(issues) ? issues : [])
        .filter((issue) => typeof issue?.code === 'string')
        .map((issue) => ({
          code: issue.code,
          message: String(issue.message ?? issue.code),
          remedy: typeof issue.remedy === 'string' ? issue.remedy : undefined,
          line: issue.line,
          column: issue.column,
          length: elementLength(lines, issue),
        }));
    } catch {
      return [];
    }
  }

  /**
   * Component tags written in another casing than the registered name, as the
   * ESLint rule `component-tag-naming` finds them.
   * @param {string} source The file's text.
   * @param {Iterable<string>} componentNames Registered component names.
   * @returns {Array<{ tagName: string, expectedName: string, offset: number }> | null}
   *   `offset` is where the tag name starts. Null when this avenx-core lacks the check.
   */
  invalidComponentTags(source, componentNames) {
    if (typeof this.findInvalidComponentTags !== 'function') {
      return null;
    }
    try {
      const found = this.findInvalidComponentTags(source, new Set(componentNames));
      return (Array.isArray(found) ? found : [])
        .filter((tag) => typeof tag?.tagName === 'string' && Number.isInteger(tag.index))
        .map((tag) => ({ tagName: tag.tagName, expectedName: String(tag.expectedName), offset: tag.index }));
    } catch {
      return [];
    }
  }

  /**
   * The Prettier plugin for Avenx templates. Loaded on first use, because it
   * needs `prettier`, which only the project may have installed.
   * @returns {Promise<object | null>} Null when it cannot be loaded.
   */
  async prettierPlugin() {
    this._prettierPlugin ??= importEntry(this.dir, PRETTIER_PLUGIN_ENTRY).then(
      (module) => module.default ?? module,
      () => null,
    );
    return this._prettierPlugin;
  }

  /** @returns {string} See {@link describeAvenxCore}. */
  describe() {
    return describeAvenxCore(this);
  }
}

/**
 * Loads (executes) the avenx-core package at `location.dir`.
 * @param {AvenxCoreLocation & { source: 'workspace' | 'bundled' }} location
 * @returns {Promise<AvenxCore>} Rejects when `avenx-core/tooling` cannot be loaded.
 */
export async function loadAvenxCore(location) {
  const modules = {};
  for (const [entry, specifier] of Object.entries(ENTRIES)) {
    try {
      modules[entry] = await importEntry(location.dir, specifier);
    } catch (error) {
      if (entry === 'tooling') {
        throw error;
      }
      modules[entry] = null;
    }
  }
  return new AvenxCore(location, modules, await loadMarkupParser(location.dir));
}

/**
 * @typedef {object} TagAttribute
 * @property {string} name As written in the tag.
 * @property {string} [description] Markdown.
 * @property {string} [valueSet] `v`: written without a value.
 * @property {Array<{ name: string, url: string }>} [references] Documentation links (html-data).
 * @property {Array<{ name: string, description?: string }>} [values] The values it takes.
 */

/**
 * @typedef {object} TagMetadata
 * @property {string} name `state`, `@if`, `slot`, …
 * @property {string} [description] Markdown.
 * @property {Array<{ name: string, url: string }>} [references] Documentation links (html-data).
 * @property {TagAttribute[]} attributes The attributes it takes.
 */

/**
 * What `avenx explain` shows for a diagnostic code.
 * @typedef {object} CatalogueEntry
 * @property {string} code `AVX_…`
 * @property {string} [name] E.g. `CompilerSrcDirMissing`.
 * @property {string} [severity] `error` / `warning`, by default.
 * @property {string} summary One sentence.
 * @property {string[]} causes Common causes.
 * @property {string[]} remedies How to fix it.
 * @property {string} [docsUrl] Its documentation section.
 */

/**
 * @typedef {object} LanguageMetadata
 * @property {TagMetadata[]} tags Declaration tags, template blocks (`@…`) and `slot`.
 * @property {TagAttribute[]} globalAttributes Events (`@click`) and directives (`data-ax-*`) of template elements.
 * @property {string[]} lifecycleHooks Action names the runtime calls.
 * @property {string[]} bareHelpers `$emit`, `$refs`, …: in expressions and actions without `this.`.
 * @property {string[]} thisMembers `$destroy`, `$parent`, …: only as `this.$…`.
 * @property {Record<'tags' | 'globalAttributes' | 'lifecycleHooks' | 'bareHelpers' | 'thisMembers', 'core' | 'bundled'>} source
 *   Where each came from.
 * @property {(name: string) => string | undefined} docsUrl The documentation page of a tag
 *   (`state`, `@if`, `VirtualList`) or template attribute (`@click`, `data-ax-show`).
 */

/** Paths inside the avenx-core package. All are on main; 1.0.0-rc.1 has only the html-data. */
const HTML_DATA = 'templates/vscode/avenx.html-data.json.template';
const LIFECYCLE_HOOKS = 'lib/core/runtime/lifecycleHooks.js';
const COMPONENT_HELPERS = 'lib/core/runtime/componentHelpers.js';

/**
 * A file inside the avenx-core package that the server reads by path, outside
 * the package's `exports`, see {@link AVENX_CORE_INTERNALS}.
 * @typedef {object} AvenxCoreInternal
 * @property {string} path Inside the package, with forward slashes.
 * @property {string[]} names The exports the server uses; `a.b` is the member `b` of
 *   the export `a`. Empty for a data file, which must parse as JSON.
 * @property {'main'} [since] Not in 1.0.0-rc.1, only on avenx-js main: the server falls
 *   back without it, so only an avenx-core newer than rc.1 must have it.
 */

/**
 * Everything the server imports from avenx-core by file path, because
 * avenx-core has no public API for it yet (#5), and the names it uses from
 * each. A rename upstream breaks the server for every project that installs
 * that avenx-core; `test/avenx/internals.test.js` checks this list against
 * the bundled avenx-core and, nightly, against avenx-js main. Built from the
 * same constants the loaders use, so the paths cannot drift; when a loader
 * starts using another name, add it here.
 * @type {ReadonlyArray<Readonly<AvenxCoreInternal>>}
 */
export const AVENX_CORE_INTERNALS = Object.freeze(
  [
    // Region model (MarkupParser)
    { path: PARSER_MODULES.markupLexer, names: ['tokenizeMarkup', 'interpolationEnd'] },
    { path: PARSER_MODULES.tagScanner, names: ['scanTags', 'parseAttributeRegion'] },
    { path: PARSER_MODULES.htmlTree, names: ['DEFAULT_VOID_TAGS'] },
    { path: PARSER_MODULES.declarations, names: ['readStateValue'] },
    { path: PARSER_MODULES.declarations, names: ['DECLARATION_TAGS'], since: 'main' },
    // Bridges, action bodies, globals
    { path: BRIDGE_PARSER_MODULE, names: BRIDGE_PARSER_FUNCTIONS },
    { path: ACTION_PARSER_MODULES.jsParser, names: ['parse'], since: 'main' },
    { path: ACTION_PARSER_MODULES.resourceBody, names: ['toResourceBody'], since: 'main' },
    { path: EXPRESSION_OPS_MODULE, names: ['ALLOWED_GLOBALS', 'RESTRICTED_GLOBALS', 'DYNAMIC_CODE_GLOBALS'] },
    // Language metadata
    { path: HTML_DATA, names: [] },
    { path: LIFECYCLE_HOOKS, names: ['LIFECYCLE_HOOK_KEYS'], since: 'main' },
    { path: COMPONENT_HELPERS, names: ['BARE_DOLLAR_HELPERS', 'THIS_ONLY_DOLLAR_MEMBERS'], since: 'main' },
    // `avenx check` (check.js)
    { path: CHECK_MODULES.atlas, names: ['reportAtlasDiagnostics'] },
    { path: CHECK_MODULES.rewind, names: ['reportRewindDiagnostics'] },
    { path: CHECK_MODULES.logger, names: ['logger.configure'] },
    { path: OPTIONAL_CHECK_MODULES.channel, names: ['createDiagnosticRecord'], since: 'main' },
    { path: OPTIONAL_CHECK_MODULES.catalogue, names: ['getDiagnostic'] },
    { path: OPTIONAL_CHECK_MODULES.warningOptions, names: ['warningSeverity'], since: 'main' },
    { path: OPTIONAL_CHECK_MODULES.errors, names: ['AvenxErrorCodes'] },
    { path: OPTIONAL_CHECK_MODULES.builtins, names: ['BUILTIN_COMPONENTS'], since: 'main' },
  ].map((internal) => Object.freeze({ ...internal, names: Object.freeze([...internal.names]) })),
);

/**
 * @param {string} dir The avenx-core package.
 * @returns {Promise<LanguageMetadata>}
 */
export async function loadLanguageMetadata(dir) {
  const bundled = JSON.parse(readFileSync(new URL('./language-metadata.json', import.meta.url), 'utf8'));
  let html = {};
  try {
    html = JSON.parse(readFileSync(join(dir, ...HTML_DATA.split('/')), 'utf8'));
  } catch {
    // Not shipped, or not JSON: use the bundled copy.
  }
  const load = (path) => import(pathToFileURL(join(dir, ...path.split('/'))).href).catch(() => ({}));
  const [lifecycle, helpers] = await Promise.all([load(LIFECYCLE_HOOKS), load(COMPONENT_HELPERS)]);

  const found = {
    tags: normalizeTags(html.tags),
    globalAttributes: normalizeAttributes(html.globalAttributes),
    lifecycleHooks: stringList(lifecycle.LIFECYCLE_HOOK_KEYS),
    bareHelpers: stringList(helpers.BARE_DOLLAR_HELPERS),
    thisMembers: stringList(helpers.THIS_ONLY_DOLLAR_MEMBERS),
  };
  const fallback = {
    tags: normalizeTags(bundled.tags),
    globalAttributes: normalizeAttributes(bundled.globalAttributes),
    lifecycleHooks: bundled.lifecycleHooks,
    bareHelpers: bundled.bareHelpers,
    thisMembers: bundled.thisMembers,
  };
  const metadata = { source: {} };
  for (const key of Object.keys(found)) {
    metadata[key] = found[key] ?? fallback[key];
    metadata.source[key] = found[key] ? 'core' : 'bundled';
  }
  metadata.docsUrl = docsUrls(bundled.docs, metadata.tags, metadata.globalAttributes);
  return Object.freeze(metadata);
}

/**
 * Looks up documentation pages: the html-data `references` URL of a tag or
 * attribute, else the bundled page list, else the events page for `@…`
 * attributes and the directives page for `data-ax-*`.
 * @param {{ base: string, pages: Record<string, string>, events: string, directives: string }} docs
 * @param {TagMetadata[]} tags
 * @param {TagAttribute[]} attributes
 * @returns {(name: string) => string | undefined}
 */
function docsUrls(docs, tags, attributes) {
  const referenced = new Map();
  for (const entry of [...tags, ...attributes]) {
    if (entry.references?.[0]) {
      referenced.set(entry.name, entry.references[0].url);
    }
  }
  const tagNames = new Set(tags.map((tag) => tag.name));
  return (name) => {
    let page = docs.pages[name];
    if (!page && name.startsWith('@') && !tagNames.has(name)) {
      page = docs.events;
    } else if (!page && name.startsWith('data-ax-')) {
      page = docs.directives;
    }
    return referenced.get(name) ?? (page ? new URL(page, docs.base).href : undefined);
  };
}

/**
 * @param {unknown} references html-data `references`.
 * @returns {Array<{ name: string, url: string }> | undefined}
 */
function normalizeReferences(references) {
  const list = Array.isArray(references)
    ? references.filter((reference) => typeof reference?.url === 'string' && reference.url)
    : [];
  return list.length ? list.map(({ name, url }) => ({ name: String(name ?? url), url })) : undefined;
}

/**
 * @param {unknown} list
 * @returns {string[] | null}
 */
function stringList(list) {
  return Array.isArray(list) && list.every((item) => typeof item === 'string') ? [...list] : null;
}

/**
 * @param {unknown} tags
 * @returns {TagMetadata[] | null} Null when it is not a list of named tags.
 */
function normalizeTags(tags) {
  if (!Array.isArray(tags) || !tags.every((tag) => typeof tag?.name === 'string')) {
    return null;
  }
  return tags.map((tag) => ({
    name: tag.name,
    description: typeof tag.description === 'string' ? tag.description : undefined,
    references: normalizeReferences(tag.references),
    attributes: normalizeAttributes(tag.attributes) ?? [],
  }));
}

/**
 * @param {unknown} attributes
 * @returns {TagAttribute[] | null} Null when it is not a list.
 */
function normalizeAttributes(attributes) {
  if (!Array.isArray(attributes)) {
    return null;
  }
  return attributes
    .filter((attribute) => typeof attribute?.name === 'string')
    .map((attribute) => ({
      name: attribute.name,
      description: typeof attribute.description === 'string' ? attribute.description : undefined,
      valueSet: typeof attribute.valueSet === 'string' ? attribute.valueSet : undefined,
      references: normalizeReferences(attribute.references),
      values: Array.isArray(attribute.values)
        ? attribute.values.filter((value) => typeof value?.name === 'string')
        : undefined,
    }));
}

/**
 * Loads the modules a {@link Checker} needs from the avenx-core package in `dir`.
 * @param {string} dir
 * @returns {Promise<Checker>}
 */
export async function loadChecker(dir) {
  const load = (path) => import(pathToFileURL(join(dir, ...path.split('/'))).href);
  const compiler = await importEntry(dir, 'avenx-core');
  const modules = { AvenxCompiler: compiler.default ?? compiler.AvenxCompiler };
  if (typeof modules.AvenxCompiler !== 'function') {
    throw new Error('avenx-core does not export the compiler.');
  }
  for (const [name, path] of Object.entries(CHECK_MODULES)) {
    modules[name] = await load(path);
  }
  for (const [name, path] of Object.entries(OPTIONAL_CHECK_MODULES)) {
    modules[name] = await load(path).catch(() => null);
  }
  return new Checker(modules);
}

/**
 * Imports an export of the avenx-core package in `dir`. The specifier is
 * resolved from inside the package (self-reference), so it honours the
 * package's `exports` map and cannot pick up another installation.
 * @param {string} dir
 * @param {string} specifier
 * @returns {Promise<object>}
 */
async function importEntry(dir, specifier) {
  const resolved = createRequire(join(dir, 'package.json')).resolve(specifier);
  return import(pathToFileURL(resolved).href);
}

/**
 * Hands out the avenx-core for each project root, loading every installation
 * once. A workspace installation that cannot be loaded, or lacks
 * `componentNameFromFile`, falls back to the bundled one.
 */
export class AvenxCoreResolver {
  /**
   * @param {object} [options]
   * @param {import('../logger.js').Logger} [options.logger]
   * @param {boolean} [options.preferWorkspace] False: always use the bundled avenx-core
   *   (e.g. for an untrusted workspace, since loading the workspace copy runs its code).
   * @param {(message: string) => void} [options.warn] Shows a warning to the user
   *   (`window/showMessage`); called once per installation outside {@link SUPPORTED_RANGE}.
   */
  constructor({ logger, preferWorkspace = true, warn } = {}) {
    this._logger = logger;
    this._preferWorkspace = preferWorkspace;
    this._warn = warn;
    /** @type {Map<string, Promise<AvenxCore>>} pathKey(dir) → core */
    this._cores = new Map();
    /** @type {Promise<AvenxCore> | undefined} */
    this._bundled = undefined;
  }

  /**
   * The avenx-core for a project root.
   * @param {string} root
   * @returns {Promise<AvenxCore>} Rejects only when the bundled avenx-core is broken.
   */
  async forRoot(root) {
    const workspace = this._preferWorkspace ? resolveAvenxCore(root) : null;
    if (workspace) {
      const core = await this._load({ ...workspace, source: 'workspace' }).catch(() => null);
      if (core) {
        return core;
      }
    }
    return this.bundled();
  }

  /** @returns {Promise<AvenxCore>} The avenx-core bundled with the server. */
  bundled() {
    this._bundled ??= (async () => {
      const location = bundledAvenxCore();
      if (!location) {
        throw new Error('The bundled avenx-core is missing; reinstall avenx-language-server.');
      }
      return this._load({ ...location, source: 'bundled' });
    })();
    return this._bundled;
  }

  /**
   * @param {AvenxCoreLocation & { source: 'workspace' | 'bundled' }} location
   * @returns {Promise<AvenxCore>}
   */
  _load(location) {
    const key = pathKey(location.dir);
    let loading = this._cores.get(key);
    if (!loading) {
      loading = loadAvenxCore(location).then(
        (core) => {
          this._loaded(core);
          return core;
        },
        (error) => {
          this._logger?.warn(
            `Cannot load avenx-core ${location.version} (${location.source}, ${location.dir}); ` +
              `${location.source === 'workspace' ? 'using the bundled avenx-core instead' : 'no avenx-core available'}: ` +
              formatError(error),
          );
          throw error;
        },
      );
      this._cores.set(key, loading);
    }
    return loading;
  }

  /**
   * @param {AvenxCore} core
   */
  _loaded(core) {
    this._logger?.info(`Using ${core.describe()}.`);
    if (core.missing.length > 0) {
      this._logger?.debug(`avenx-core ${core.version} does not provide: ${core.missing.join(', ')}.`);
    }
    if (!core.supported) {
      const message =
        `The project's avenx-core ${core.version} is outside the range ${SUPPORTED_RANGE} this Avenx language ` +
        'server supports. Some features may not work; update avenx-core or the language server.';
      this._logger?.warn(message);
      this._warn?.(message);
    }
  }
}

/**
 * The length of what an accessibility issue marks. avenx-core points at the
 * `<` of the element but gives the length of the tag name; the range then
 * covers `<img` rather than `<im`.
 * @param {string[]} lines The checked text, by line.
 * @param {{ line?: number, column?: number, length?: number }} issue
 * @returns {number | undefined}
 */
function elementLength(lines, { line, column, length }) {
  if (!Number.isInteger(length) || !Number.isInteger(line) || !Number.isInteger(column)) {
    return length;
  }
  return lines[line - 1]?.[column - 1] === '<' ? length + 1 : length;
}
