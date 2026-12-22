/**
 * The `avenx check` pipeline, run inside the server on editor text.
 *
 * Bridged until avenx-core offers `checkSource` (upstream request, see #5):
 * the compiler reads every source with `fs.readFileSync`, so for the duration
 * of one synchronous check the open documents are laid over the file system
 * ({@link withOverlay}). Nothing else can run while the check does, and the
 * original functions are restored before it returns.
 *
 * Two kinds of check:
 * - a unit check compiles one component or page (with its stylesheet) the way
 *   `analyze()` does, cheap enough to run while typing;
 * - a project check is exactly `avenx check`: `analyze()` followed by the
 *   Atlas and Rewind reports, which need the whole application.
 *
 * Only `adapter.js` imports this module; it hands over the loaded modules.
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathKey } from '../project/paths.js';

/** Fallback when the catalogue has no entry for a code. */
export const ERRORS_DOCS_URL = 'https://docs.avenx-js.com/troubleshooting/errors/';

/**
 * The anchor the documentation gives every avenx-core code (`#avx_w41`), or
 * null for any other: the server's own codes (`AVX_LS01`) are documented in its
 * README. Wins over the catalogue's docsUrl: avenx-core
 * before 1.0.0-rc.2 names avenx-js.com, which serves no documentation.
 * @param {string | number | undefined} code
 * @returns {string | null}
 */
export function errorDocsUrl(code) {
  return typeof code === 'string' && /^AVX_[A-Z]\d+$/.test(code) ? `${ERRORS_DOCS_URL}#${code.toLowerCase()}` : null;
}

/**
 * avenx-core modules the checker needs, by path inside the package. The
 * compiler itself is the package's main entry. Optional modules may be absent
 * (1.0.0-rc.1 has neither the structured diagnostic channel nor warning groups).
 */
export const CHECK_MODULES = {
  atlas: 'lib/compiler/atlas/diagnostics.js',
  rewind: 'lib/compiler/rewind/diagnostics.js',
  logger: 'lib/core/runtime/AvenxLogger.js',
};
export const OPTIONAL_CHECK_MODULES = {
  channel: 'lib/compiler/diagnostics/DiagnosticChannel.js',
  catalogue: 'lib/core/diagnostics/catalogue.js',
  warningOptions: 'lib/core/diagnostics/warningOptions.js',
  errors: 'lib/core/runtime/AvenxError.js',
  builtins: 'lib/compiler/builtinComponents.js',
};

/**
 * Built-in component tags of versions without `builtinComponents.js`
 * (1.0.0-rc.1 ships the virtual list runtime, but its compiler reports
 * `<VirtualList>` as unresolved, AVX_W46).
 */
export const RC1_BUILTIN_COMPONENTS = ['VirtualList'];

/**
 * Names (in `AvenxErrorCodes`) of the codes that are about a stylesheet
 * itself. avenx-core reports them without a file; the server shows them in the
 * component's `.component.css` / `.page.css`.
 */
const STYLESHEET_CODE_NAMES = [
  'COMPILER_PREPROCESSOR_MISSING',
  'COMPILER_PREPROCESSOR_FAILED',
  'COMPILER_UNUSED_STYLE_BLOCK',
];

/**
 * A diagnostic as the server uses it: an avenx-core record with an absolute
 * file path, the configured severity, and where it came from.
 * @typedef {object} CheckRecord
 * @property {string | null} file Absolute path, null when the diagnostic names no file.
 * @property {string} code `AVX_…`
 * @property {'error' | 'warning'} severity After the `warnings` overrides of avenx.config.json.
 * @property {string} message Without ANSI colors, code bracket and code frame.
 * @property {number} [line] 1-based.
 * @property {number} [column] 1-based, UTF-16 code units.
 * @property {number} [endLine] 1-based end line, where avenx-core reports one.
 * @property {number} [endColumn] 1-based end column, where avenx-core reports one.
 * @property {number} [length] Length of the marked text, where avenx-core reports one.
 * @property {string} [frame] The caret code frame, plain text.
 * @property {'unit' | 'project'} origin `project` for diagnostics only the
 *   whole-application analysis (Atlas, Rewind) produces.
 */

/**
 * Runs checks with one loaded avenx-core. Create through `AvenxCore.checker()`.
 */
export class Checker {
  /**
   * @param {object} modules
   * @param {Function} modules.AvenxCompiler The compiler class (default export of `avenx-core`).
   * @param {{ reportAtlasDiagnostics: Function }} modules.atlas
   * @param {{ reportRewindDiagnostics: Function }} modules.rewind
   * @param {{ logger: object }} modules.logger
   * @param {{ createDiagnosticRecord: Function } | null} [modules.channel]
   * @param {{ getDiagnostic: Function } | null} [modules.catalogue]
   * @param {{ warningSeverity: Function } | null} [modules.warningOptions]
   * @param {{ AvenxErrorCodes?: Record<string, string> } | null} [modules.errors]
   * @param {{ BUILTIN_COMPONENTS?: Iterable<string> } | null} [modules.builtins]
   */
  constructor({
    AvenxCompiler,
    atlas,
    rewind,
    logger,
    channel = null,
    catalogue = null,
    warningOptions = null,
    errors = null,
    builtins = null,
  }) {
    // The real constructor creates distDir; a check must not write anything.
    this._Compiler = class extends AvenxCompiler {
      /** Skips creating distDir. */
      init() {}
    };
    this._atlas = atlas;
    this._rewind = rewind;
    this._logger = logger.logger;
    this._channel = channel;
    this._catalogue = catalogue;
    this._warningOptions = warningOptions;
    const codes = errors?.AvenxErrorCodes ?? {};
    /** @type {Readonly<Record<string, string>>} `AvenxErrorCodes`: code name → `AVX_…`. */
    this.codes = Object.freeze({ ...codes });
    /** @type {ReadonlySet<string>} Component tags the framework provides. */
    this.builtinComponents = new Set(builtins?.BUILTIN_COMPONENTS ?? RC1_BUILTIN_COMPONENTS);
    /** @type {ReadonlySet<string>} */
    this._stylesheetCodes = new Set(STYLESHEET_CODE_NAMES.map((name) => codes[name]).filter(Boolean));
    /**
     * True when avenx-core reports through the structured diagnostic channel,
     * as `avenx check --json` on main does. Older versions only log, and the
     * log is parsed the way their `check --json` does.
     */
    this.structured = typeof channel?.createDiagnosticRecord === 'function';
  }

  /**
   * Compiles one component or page and returns what that reports for it and
   * its stylesheet.
   * @param {object} options
   * @param {string} options.root Project root.
   * @param {object} options.config Parsed avenx.config.json (the open text wins).
   * @param {Map<string, string>} options.overlay pathKey → text of open documents.
   * @param {string} options.filePath The `.component.js` / `.page.js` file.
   * @param {'component' | 'page'} options.kind
   * @param {Iterable<string>} [options.componentNames] The registered component and page names, when the
   *   caller knows them: saves walking `src/components` and `src/pages` on every check.
   * @returns {CheckRecord[]}
   */
  checkUnit({ root, config, overlay, filePath, kind, componentNames }) {
    return this._run({ root, config, overlay, dir: dirname(filePath) }, (compiler, phase) => {
      // The preparation analyze() does before compiling units. Its own
      // diagnostics are about other files and are dropped by the caller.
      compiler.styleProcessor?.reset?.();
      compiler.componentParser.expressionGaps = [];
      compiler.beginModel?.();
      // processBridges reads every component and page to check their bridge
      // imports: hundreds of files per keystroke. Only this unit's own
      // findings are kept, so only its imports need checking. Another file's
      // broken import no longer empties the bridges of this one either.
      compiler.findBridgeConsumerFiles = () => [filePath];
      const bridges = phase(() => compiler.processBridges());
      compiler.componentParser.setBridges(bridges?.bridges ?? new Map());
      if (componentNames && typeof compiler.componentParser.setComponentNames === 'function') {
        compiler.componentParser.setComponentNames(new Set(componentNames));
      } else {
        phase(() => compiler.collectComponentNames());
      }
      phase(() => compiler.componentParser.setRouteParams(compiler.collectRouteParams()));
      compiler.componentParser.setIncrementalSession?.(null);
      phase(() => compiler.componentParser.parse(filePath, kind));
      if (this.structured) {
        phase(() => compiler.reportExpressionGaps?.({ forceWarning: true }));
      }
    }).map((record) => ({ ...record, origin: 'unit' }));
  }

  /**
   * `avenx check` for a whole project.
   * @param {object} options
   * @param {string} options.root
   * @param {object} options.config
   * @param {Map<string, string>} options.overlay
   * @returns {CheckRecord[]}
   */
  checkProject({ root, config, overlay }) {
    let analyzed = 0;
    const records = this._run({ root, config, overlay }, (compiler, phase, count) => {
      const model = phase(() => compiler.analyze());
      if (model && !this.structured) {
        // Older versions keep phase failures on the model; their check prints them.
        for (const failure of model.errors ?? []) {
          phase(() => {
            throw Object.assign(new Error(`[${failure.code}] ${failure.message}`), { code: failure.code });
          });
        }
      }
      analyzed = count();
      if (model) {
        phase(() => this._atlas.reportAtlasDiagnostics(model, compiler.config));
        phase(() => this._rewind.reportRewindDiagnostics(model, compiler.config));
      }
    });
    return records.map((record, index) => ({ ...record, origin: index < analyzed ? 'unit' : 'project' }));
  }

  /**
   * True for codes about a stylesheet itself (preprocessor, unused block).
   * @param {string} code
   * @returns {boolean}
   */
  isStylesheetCode(code) {
    return this._stylesheetCodes.has(code);
  }

  /**
   * The severity of a finding after the `warnings` overrides of avenx.config.json.
   * Errors stay errors.
   * @param {object} config Parsed avenx.config.json.
   * @param {string} code
   * @param {'error' | 'warning'} severity As reported.
   * @returns {'error' | 'warning' | null} Null when the configuration turns it off.
   */
  configuredSeverity(config, code, severity) {
    if (severity === 'error') {
      return 'error';
    }
    const override = this._override(config?.warnings, code);
    if (override === 'off' || override === 'ignore') {
      return null;
    }
    return override === 'error' ? 'error' : 'warning';
  }

  /**
   * The documentation page of a code.
   * @param {string} code
   * @returns {string}
   */
  docsUrl(code) {
    const url = this._entry(code)?.docsUrl;
    return errorDocsUrl(code) ?? (typeof url === 'string' && url ? url : ERRORS_DOCS_URL);
  }

  /**
   * The catalogue's remedies for a code.
   * @param {string} code
   * @returns {string[]}
   */
  remedies(code) {
    const remedies = this._entry(code)?.remedies;
    return Array.isArray(remedies) ? remedies.filter((r) => typeof r === 'string') : [];
  }

  /**
   * @param {string} code
   * @returns {object | undefined}
   */
  _entry(code) {
    try {
      return this._catalogue?.getDiagnostic?.(code) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Runs `body` against a fresh compiler with the overlay in place and
   * collects every diagnostic it reports.
   * @param {{ root: string, config: object, overlay: Map<string, string>, dir?: string }} options
   *   `dir`: where a bare file name (`card.component.js`, as older versions
   *   report some) is; without it such a record names no file.
   * @param {(compiler: object, phase: (run: () => any) => any, count: () => number) => void} body
   *   `phase` runs one step, recording what it throws, like `analyze()` does.
   * @returns {Omit<CheckRecord, 'origin'>[]}
   */
  _run({ root, config, overlay, dir }, body) {
    const records = [];
    const logged = [];
    const options = {
      ...config,
      rootDir: root,
      watch: false,
      json: true,
      ...(this.structured
        ? { diagnostics: records, logging: { silent: true } }
        : { logging: { level: 'warn', silent: false } }),
    };

    withOverlay(overlay, () => {
      const logger = this._logger;
      const previous = logger.config;
      // Older versions report warnings only through the logger: capture it
      // instead of printing (stdout is the LSP channel).
      logger.configure({
        transports: [
          (level, _formatted, args) => {
            if (!this.structured && (level === 'warn' || level === 'error' || level === 'fatal')) {
              logged.push({ severity: level === 'warn' ? 'warning' : 'error', args });
            }
          },
        ],
      });
      try {
        const compiler = new this._Compiler(options, config);
        const phase = (run) => {
          try {
            return run();
          } catch (error) {
            if (this.structured) {
              if (!error?.__avenxRecorded) {
                records.push(this._channel.createDiagnosticRecord('error', error));
                if (error && typeof error === 'object') {
                  error.__avenxRecorded = true;
                }
              }
            } else {
              logged.push({ severity: 'error', args: [error] });
            }
            return null;
          }
        };
        body(compiler, phase, () => (this.structured ? records.length : logged.length));
      } finally {
        logger.config = previous;
      }
    });

    const raw = this.structured ? records : logged.map(({ severity, args }) => recordFromLog(severity, args));
    return raw.map((record) => this._normalize(record, { root, dir }, config)).filter(Boolean);
  }

  /**
   * Absolute file, clean message, configured severity; null when the
   * configuration turns the warning off.
   * @param {object} record
   * @param {{ root: string, dir?: string }} base Where relative and bare file names are.
   * @param {object} config
   * @returns {Omit<CheckRecord, 'origin'> | null}
   */
  _normalize(record, base, config) {
    const code = typeof record.code === 'string' && record.code ? record.code : 'AVX_UNK';
    const severity = this.configuredSeverity(config, code, record.severity === 'error' ? 'error' : 'warning');
    if (severity === null) {
      return null;
    }
    const split = splitCodeFrame(stripAnsi(String(record.message ?? '')));
    let file = resolveFile(record.file, base);
    // A file that is missing or a bare name that cannot be placed (rc.1
    // reports AVX_W41 on `bridge.js`): the message may still carry the real
    // location as a `(path:line[:column])` reference.
    const reference = file === null ? messageReference(split.message) : null;
    if (reference) {
      file = resolveFile(reference.file, base);
    }
    const result = {
      file,
      code,
      severity,
      message: split.message.replace(new RegExp(`^\\[?${code}\\]?\\s*:?\\s*`), '').trim() || code,
    };
    const frame = typeof record.frame === 'string' && record.frame ? stripAnsi(record.frame) : split.frame;
    if (frame) {
      result.frame = frame;
    }
    if (reference && file !== null) {
      // The record's own position, if any, belongs to the file it could not name.
      for (const key of ['line', 'column']) {
        if (reference[key] !== undefined) {
          result[key] = reference[key];
        }
      }
    } else {
      for (const key of ['line', 'column', 'endLine', 'endColumn', 'length']) {
        if (Number.isFinite(record[key])) {
          result[key] = record[key];
        }
      }
    }
    return result;
  }

  /**
   * The configured severity of a warning: the exact code, else (where
   * avenx-core supports them) its rule name or category.
   * @param {unknown} warnings
   * @param {string} code
   * @returns {string | undefined} Lower case.
   */
  _override(warnings, code) {
    if (!warnings || typeof warnings !== 'object') {
      return undefined;
    }
    let value;
    try {
      value = this._warningOptions?.warningSeverity
        ? this._warningOptions.warningSeverity(warnings, code)
        : warnings[code];
    } catch {
      value = warnings[code];
    }
    return typeof value === 'string' ? value.trim().toLowerCase() : undefined;
  }
}

/**
 * Lays `overlay` over `fs.readFileSync` / `fs.existsSync` while `fn` runs.
 * `fn` must be synchronous.
 * @template T
 * @param {Map<string, string>} overlay pathKey → text.
 * @param {() => T} fn
 * @returns {T}
 */
export function withOverlay(overlay, fn) {
  if (!overlay || overlay.size === 0) {
    return fn();
  }
  const { readFileSync, existsSync } = fs;
  const lookup = (path) => {
    if (typeof path === 'string' || path instanceof URL) {
      try {
        return overlay.get(pathKey(path instanceof URL ? fileURLToPath(path) : path));
      } catch {
        return undefined;
      }
    }
    return undefined;
  };
  fs.readFileSync = function overlayReadFileSync(path, options) {
    const text = lookup(path);
    if (text === undefined) {
      return readFileSync.apply(this, arguments);
    }
    const encoding = typeof options === 'string' ? options : options?.encoding;
    return encoding ? Buffer.from(text, 'utf8').toString(encoding) : Buffer.from(text, 'utf8');
  };
  fs.existsSync = function overlayExistsSync(path) {
    return lookup(path) !== undefined || existsSync.apply(this, arguments);
  };
  syncBuiltinESMExports();
  try {
    return fn();
  } finally {
    fs.readFileSync = readFileSync;
    fs.existsSync = existsSync;
    syncBuiltinESMExports();
  }
}

/**
 * A record from a logged warning or error, for versions without the
 * structured channel. Follows `parseDiagnostic` of their `check --json`, and
 * also reads the location from an error object or a `(file:line)` reference.
 * @param {'error' | 'warning'} severity
 * @param {unknown[]} args
 * @returns {object}
 */
export function recordFromLog(severity, args) {
  const first = args?.[0];
  const record = { severity, file: null, code: null, message: '' };
  if (first instanceof Error) {
    record.message = first.message || String(first);
    record.code = typeof first.code === 'string' ? first.code : null;
    record.file = first.filePath || first.fileName || first.filename || first.file || null;
    for (const key of ['line', 'column']) {
      if (Number.isFinite(first[key])) {
        record[key] = first[key];
      }
    }
    if (typeof first.frame === 'string') {
      record.frame = first.frame;
    }
  } else {
    record.message = (args ?? [])
      .map((arg) => (typeof arg === 'object' && arg !== null ? (arg.message ?? JSON.stringify(arg)) : String(arg)))
      .join(' ');
  }
  const message = stripAnsi(record.message).replace(/^❌\s*/u, '');
  record.message = message;
  record.code ??= /\[?(AVX_[A-Z0-9]+)\]?/.exec(message)?.[1] ?? null;
  if (!record.file) {
    const reference = messageReference(message);
    if (reference) {
      record.file = reference.file;
      if (reference.line !== undefined) {
        record.line ??= reference.line;
      }
      if (reference.column !== undefined) {
        record.column ??= reference.column;
      }
    }
  }
  return record;
}

/**
 * The first `(file.js:line:column)` reference in a message; line and column
 * are optional.
 * @param {string} message
 * @returns {{ file: string, line?: number, column?: number } | null}
 */
export function messageReference(message) {
  const match = /\(([^()\s]+?\.(?:js|css))(?::(\d+)(?::(\d+))?)?\)/.exec(String(message ?? ''));
  if (!match) {
    return null;
  }
  const reference = { file: match[1] };
  if (match[2]) {
    reference.line = Number(match[2]);
  }
  if (match[3]) {
    reference.column = Number(match[3]);
  }
  return reference;
}

/**
 * @param {unknown} file
 * @param {{ root: string, dir?: string }} base
 * @returns {string | null}
 */
function resolveFile(file, { root, dir }) {
  if (typeof file !== 'string' || file === '') {
    return null;
  }
  if (isAbsolute(file)) {
    return resolve(file);
  }
  if (!/[\\/]/.test(file)) {
    return dir ? resolve(dir, file) : null;
  }
  return resolve(root, file);
}

// eslint-disable-next-line no-control-regex -- matching ANSI escapes is the point
const ANSI = /(?:\u001b|\u009b)[[(#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

/**
 * @param {string} text
 * @returns {string}
 */
export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI, '');
}

/**
 * Splits a trailing caret code frame (` 4 | …` / `   | ^^^`) off a message.
 * @param {string} message
 * @returns {{ message: string, frame: string | null }}
 */
export function splitCodeFrame(message) {
  const lines = message.split(/\r?\n/);
  const isFrameLine = (line) => /^\s*(?:\d+\s*)?\|/.test(line);
  let start = lines.length;
  while (start > 0 && (isFrameLine(lines[start - 1]) || (lines[start - 1].trim() === '' && start < lines.length))) {
    start--;
  }
  if (!lines.slice(start).some(isFrameLine)) {
    return { message, frame: null };
  }
  return {
    message: lines.slice(0, start).join('\n').trimEnd(),
    frame:
      lines
        .slice(start)
        .join('\n')
        .replace(/^\n+|\n+$/g, '') || null,
  };
}

/**
 * Reads the marked line out of a caret code frame.
 * @param {string | undefined} frame
 * @returns {{ line: number, text: string, column: number, length: number } | null}
 *   `column` is 1-based in `text`.
 */
export function parseCodeFrame(frame) {
  if (typeof frame !== 'string') {
    return null;
  }
  const lines = frame.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const caret = /^\s*\|\s?( *)(\^+)\s*$/.exec(lines[i]);
    const source = caret && /^\s*>?\s*(\d+)\s*\|\s?(.*)$/.exec(lines[i - 1]);
    if (source) {
      return {
        line: Number(source[1]),
        text: source[2],
        column: caret[1].length + 1,
        length: caret[2].length,
      };
    }
  }
  return null;
}
