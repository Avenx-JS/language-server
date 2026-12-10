import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectFileKind } from '../documents/fileKind.js';
import { formatError } from '../logger.js';
import { isInside, pathKey, pathToUri, uriToPath } from '../project/paths.js';
import { Project } from '../project/project.js';
import { ProjectChecks } from '../avenx/projectChecks.js';
import { DEFAULT_SETTINGS } from '../settings.js';
import { toDiagnostic } from './convert.js';
import { actionBodies, computeRegions, getRegions } from '../regions/model.js';
import { Debouncer } from './debouncer.js';
import { cssDiagnostics } from '../css/features.js';
import { ActionSyntaxCheck, typeCheckRecords } from './javascript.js';
import { lintFile } from './lint.js';
import { placeUnitRecords } from './place.js';

/** Default delay between the last edit and the check, in ms (`avenx.diagnostics.debounceMs`, #23). */
export const DEFAULT_DEBOUNCE_MS = DEFAULT_SETTINGS.diagnostics.debounceMs;

const UNIT_KINDS = new Set(['component', 'page', 'componentCss', 'pageCss']);

/**
 * @typedef {object} Unit What one unit check compiles: a component or page and its stylesheet.
 * @property {string} key pathKey of the `.js` file.
 * @property {Project} project The project that compiles it.
 * @property {string} jsPath The `.component.js` / `.page.js` file.
 * @property {string} cssPath The companion stylesheet, whether it exists or not.
 * @property {'component' | 'page'} kind How the compiler registers it.
 */

/**
 * Keeps the `avenx check` diagnostics of the open documents current.
 *
 * Two kinds of checks feed it (see `avenx/check.js`):
 * - a unit check per open component / page, after every edit of the
 *   `.js` file or its stylesheet, debounced per unit;
 * - a project check (`avenx check` itself) on open, save and project changes,
 *   in a worker thread (see `avenx/projectChecks.js`),
 *   debounced per project, for what only the whole application shows
 *   (Atlas, Rewind) and for files that are not units (bridges, guards, …).
 *
 * The diagnostics of a document are its unit check's plus the project-only
 * ones of the last project check. They are pushed (`publish`) or, when the
 * client pulls, returned by {@link DiagnosticsService#pull}.
 */
export class DiagnosticsService {
  /**
   * @param {object} options
   * @param {import('../documents/store.js').DocumentStore} options.documents
   * @param {import('../project/model.js').ProjectModel} options.projects
   * @param {import('../logger.js').Logger} [options.logger]
   * @param {number | null} [options.debounceMs] A fixed delay instead of `avenx.diagnostics.debounceMs`.
   * @param {((params: import('vscode-languageserver/node').PublishDiagnosticsParams) => void) | null} [options.publish]
   *   Push mode; null when the client pulls.
   * @param {(() => void) | null} [options.refresh] Pull mode: asks the client to pull again.
   * @param {boolean} [options.relatedInformation] Whether the client shows `relatedInformation`.
   * @param {ProjectChecks} [options.projectChecks] Runs whole-project checks; in a worker thread by default.
   * @param {import('../settings.js').SettingsStore | null} [options.settings] Whether diagnostics are on,
   *   their delay and which static checks run; the defaults without.
   * @param {() => import('../javascript/registry.js').JavaScriptRegistry | undefined} [options.javascript]
   *   The JavaScript services, for the type check (`avenx.diagnostics.typeCheck`); none without.
   * @param {() => import('../css/registry.js').CssRegistry | undefined} [options.css]
   *   The CSS language service, for CSS validation (`avenx.diagnostics.css`); none without.
   */
  constructor({
    documents,
    projects,
    logger,
    debounceMs = null,
    publish = null,
    refresh = null,
    relatedInformation = false,
    settings = null,
    projectChecks = new ProjectChecks({ logger }),
    javascript = () => undefined,
    css = () => undefined,
  }) {
    this._javascript = javascript;
    this._css = css;
    this._projectChecks = projectChecks;
    this._documents = documents;
    this._projects = projects;
    this._logger = logger;
    this._publish = publish;
    this._refresh = refresh;
    this._relatedInformation = relatedInformation;
    this._settings = settings;
    settings?.onDidChange(() => this.settingsChanged());
    this.debounceMs = debounceMs;
    const onError = (error) => this._logger?.error(`Checking failed: ${formatError(error)}`);
    this._unitTimers = new Debouncer(() => this._delay(), onError);
    this._projectTimers = new Debouncer(() => this._delay(), onError);
    /** @type {Map<string, { unit: Unit, records: import('../avenx/check.js').CheckRecord[], stamp: string }>} */
    this._unitResults = new Map();
    /** @type {Map<string, { project: Project, records: import('../avenx/check.js').CheckRecord[] }>} */
    this._projectResults = new Map();
    /** @type {Map<string, string>} URI → pathKey of the documents with diagnostics on the client. */
    this._published = new Map();
    /** @type {WeakMap<object, import('../avenx/check.js').Checker | null>} core → checker */
    this._checkers = new WeakMap();
    /** @type {WeakMap<object, import('../avenx/adapter.js').ActionParser | null>} core → action parser */
    this._actionParsers = new WeakMap();
    this._actionSyntax = new ActionSyntaxCheck();
    /** @type {Map<string, { version: number | null, text: string, diagnostics: import('vscode-languageserver/node').Diagnostic[] }>} URI → CSS validation */
    this._cssResults = new Map();
    /** Number of checks run, for tests and logs. */
    this.stats = { unitChecks: 0, projectChecks: 0 };
  }

  /** @returns {number | null} The fixed delay, null when the setting decides. */
  get debounceMs() {
    return this._debounceMs;
  }

  /** @param {number | null} value A fixed delay; null, negative or non-numeric values use the setting. */
  set debounceMs(value) {
    this._debounceMs = Number.isFinite(value) && value >= 0 ? value : null;
  }

  /**
   * The delay before checking a file: `avenx.diagnostics.debounceMs` of its
   * workspace folder, unless a fixed one is set.
   * @param {string} [uri]
   * @returns {number}
   */
  _delay(uri) {
    return this._debounceMs ?? this._settings?.peek(uri).diagnostics.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  /**
   * @param {string} [uri]
   * @returns {Promise<import('../settings.js').Settings['diagnostics']>}
   */
  async _settingsFor(uri) {
    return this._settings ? (await this._settings.get(uri)).diagnostics : DEFAULT_SETTINGS.diagnostics;
  }

  // ---- events ----

  /** @param {import('../documents/document.js').AvenxDocument} document */
  documentOpened(document) {
    // Read now, so the delay of the first edit is the folder's.
    this._settings?.peek(document.uri);
    this._scheduleUnitOf(document.uri);
    this._scheduleProjectOf(document.uri);
  }

  /** @param {import('../documents/document.js').AvenxDocument} document */
  documentChanged(document) {
    this._scheduleUnitOf(document.uri);
  }

  /** @param {string} uri */
  documentSaved(uri) {
    this._scheduleUnitOf(uri);
    this._scheduleProjectOf(uri);
  }

  /** @param {import('../documents/document.js').AvenxDocument} document */
  documentClosed(document) {
    this._clear(document.uri);
    this._cssResults.delete(document.uri);
    const open = this._openByPath();
    const unit = this._unitFor(document.uri);
    if (unit && !open.has(unit.key) && !open.has(pathKey(unit.cssPath))) {
      this._unitTimers.cancel(unit.key);
      this._unitResults.delete(unit.key);
      this._actionSyntax.forget(unit.jsPath);
    }
    const project = this._projects.projectFor(document.uri);
    if (project && !this._openDocumentsOf(project).length) {
      const key = pathKey(project.root);
      this._projectTimers.cancel(key);
      this._projectChecks.cancel(key);
      this._projectResults.delete(key);
    }
  }

  /** @param {import('../project/model.js').ProjectChange} change */
  projectChanged({ project, reason, openDocuments }) {
    const key = pathKey(project.root);
    if (reason === 'removed') {
      this._projectTimers.cancel(key);
      this._projectChecks.cancel(key);
      this._projectResults.delete(key);
      for (const [unitKey, { unit }] of this._unitResults) {
        if (unit.project === project) {
          this._unitTimers.cancel(unitKey);
          this._unitResults.delete(unitKey);
          this._actionSyntax.forget(unit.jsPath);
        }
      }
      for (const [uri, path] of [...this._published]) {
        if (isInside(project.root, path)) {
          this._clear(uri);
          // A project above may own the file now.
          this._scheduleUnitOf(uri);
          this._scheduleProjectOf(uri);
        }
      }
      return;
    }
    // Config (severities, srcDir) or the set of components changed: all of it again.
    for (const document of openDocuments) {
      this._scheduleUnitOf(document.uri);
    }
    if (openDocuments.length > 0) {
      this._scheduleProject(project);
    }
  }

  /**
   * The editor settings changed: check every open unit and project again, so
   * a check turned off disappears and one turned on appears. The settings
   * are read first, so the new delay applies.
   * @returns {Promise<void>}
   */
  async settingsChanged() {
    const documents = this._documents.all();
    await Promise.all(documents.map((document) => this._settings?.get(document.uri)));
    const projects = new Set(documents.map((document) => this._projects.projectFor(document.uri)).filter(Boolean));
    const checks = [
      ...documents.map((document) => this._scheduleUnitOf(document.uri)),
      ...[...projects].map((project) => this._scheduleProject(project)),
    ];
    await Promise.all(checks);
    if (!this._publish) {
      this._refresh?.();
    }
  }

  /**
   * A file changed on disk. When it is not open, but the other file of its
   * unit is, that unit is checked again (a renamed block in a closed
   * stylesheet shows in the open template), and so is the project.
   * @param {string} path
   */
  fileChanged(path) {
    const open = this._openByPath();
    if (open.has(pathKey(path))) {
      return; // the editor's text is what counts
    }
    const uri = pathToUri(path);
    const unit = this._unitFor(uri);
    if (unit && (open.has(unit.key) || open.has(pathKey(unit.cssPath)))) {
      this._unitTimers.schedule(unit.key, () => this._checkUnit(unit), this._delay(uri));
    }
    const project = this._projects.projectFor(uri);
    if (project && this._openDocumentsOf(project, open).length > 0) {
      this._scheduleProject(project);
    }
  }

  /** @param {string} path A deleted file or folder. */
  pathDeleted(path) {
    for (const [uri, published] of [...this._published]) {
      if (isInside(path, published)) {
        this._clear(uri);
      }
    }
    for (const [key, { unit }] of [...this._unitResults]) {
      if (isInside(path, unit.jsPath)) {
        this._unitTimers.cancel(key);
        this._unitResults.delete(key);
        this._actionSyntax.forget(unit.jsPath);
      }
    }
  }

  /**
   * The diagnostics of a document for `textDocument/diagnostic`. Waits for a
   * check already scheduled instead of starting another one.
   * @param {string} uri
   * @returns {Promise<import('vscode-languageserver/node').Diagnostic[]>}
   */
  async pull(uri) {
    const document = this._documents.get(uri);
    const project = this._projects.projectFor(uri);
    if (!document || !project || document.kind === 'config') {
      return [];
    }
    const unit = this._unitFor(uri);
    if (unit) {
      const pending = this._unitTimers.pending(unit.key);
      if (pending) {
        await pending;
      } else if (this._unitResults.get(unit.key)?.stamp !== this._stamp(unit)) {
        await this._unitTimers.run(unit.key, () => this._checkUnit(unit));
      }
    }
    const projectKey = pathKey(project.root);
    if (!this._projectResults.has(projectKey)) {
      const pending = this._projectTimers.pending(projectKey) ?? this._scheduleProjectOf(uri);
      // Without refresh the client would never see the result: wait for it.
      if (!this._refresh) {
        await pending;
      }
    }
    const current = this._documents.get(uri);
    return current ? this._diagnosticsFor(current) : [];
  }

  /** Stops all pending checks. */
  dispose() {
    this._disposed = true;
    this._unitTimers.dispose();
    this._projectTimers.dispose();
    this._projectChecks.dispose();
  }

  // ---- checks ----

  /**
   * @param {string} uri
   * @returns {Promise<void> | undefined}
   */
  _scheduleUnitOf(uri) {
    const unit = this._unitFor(uri);
    return unit && this._unitTimers.schedule(unit.key, () => this._checkUnit(unit), this._delay(uri));
  }

  /**
   * @param {string} uri
   * @returns {Promise<void> | undefined}
   */
  _scheduleProjectOf(uri) {
    const project = this._projects.projectFor(uri);
    return project && this._scheduleProject(project);
  }

  /**
   * @param {Project} project
   * @returns {Promise<void>}
   */
  _scheduleProject(project) {
    const uri = pathToUri(project.root);
    return this._projectTimers.schedule(pathKey(project.root), () => this._checkProject(project), this._delay(uri));
  }

  /**
   * @param {Unit} unit
   */
  async _checkUnit(unit) {
    const settings = await this._settingsFor(pathToUri(unit.jsPath));
    const checker = settings.enable ? await this._checkerFor(unit.project) : null;
    const actionParser = settings.enable ? await this._actionParserFor(unit.project) : null;
    if ((settings.enable && !checker) || this._disposed || !this._isCurrentProject(unit.project, unit.jsPath)) {
      return;
    }
    const open = this._openByPath();
    if (!open.has(unit.key) && !open.has(pathKey(unit.cssPath))) {
      return; // closed while waiting
    }
    let records = [];
    if (!settings.enable) {
      // `avenx.diagnostics.enable` is off: an empty result, so what was shown goes away.
      await this._cssCheck(unit, open, false);
      this._setUnitResult(unit, [], open);
      return;
    }
    if (open.has(unit.key) || existsSync(unit.jsPath)) {
      const started = performance.now();
      records = checker.checkUnit({
        root: unit.project.root,
        config: unit.project.config,
        overlay: this._overlay(open),
        filePath: unit.jsPath,
        kind: unit.kind,
        componentNames: registeredNames(unit.project),
      });
      const document = open.get(unit.key);
      const text = document?.text ?? readText(unit.jsPath);
      if (text !== null) {
        records.push(...this._actionSyntaxRecords(unit, document, text, actionParser, records));
        records.push(
          ...lintFile({
            core: unit.project.core,
            checker,
            project: unit.project,
            filePath: unit.jsPath,
            text,
            settings,
          }),
        );
      }
      if (settings.typeCheck !== 'off' && document) {
        const typeErrors = await this._typeCheck(unit, document, settings.typeCheck);
        if (typeErrors === null) {
          return; // the text changed meanwhile; its own check follows
        }
        records.push(...typeErrors);
      }
      this.stats.unitChecks++;
      this._logger?.debug(`Checked ${unit.jsPath} in ${Math.round(performance.now() - started)} ms.`);
    }
    const files = new Set([unit.key, pathKey(unit.cssPath)]);
    // A record without a file is about this unit: its stylesheet for style
    // compiler problems (when there is one), else the .js file.
    const hasCss = open.has(pathKey(unit.cssPath)) || existsSync(unit.cssPath);
    records = records.map((record) => {
      if (record.file) {
        return record;
      }
      return { ...record, file: hasCss && checker.isStylesheetCode(record.code) ? unit.cssPath : unit.jsPath };
    });
    records = placeUnitRecords(records, {
      codes: checker.codes,
      builtins: checker.builtinComponents,
      jsPath: unit.jsPath,
      cssPath: unit.cssPath,
      jsText: open.get(unit.key)?.text ?? readText(unit.jsPath),
      cssText: hasCss ? (open.get(pathKey(unit.cssPath))?.text ?? readText(unit.cssPath)) : null,
    });
    await this._cssCheck(unit, open, settings.css);
    this._setUnitResult(
      unit,
      records.filter((record) => files.has(pathKey(record.file))),
      open,
    );
  }

  /**
   * The CSS service's validation of a unit's open files: its stylesheet's
   * sections and its template's `style` attributes (`avenx.diagnostics.css`).
   * Loads the service the first time a file has CSS. Kept per document
   * version; {@link DiagnosticsService#_diagnosticsFor} adds them.
   * @param {Unit} unit
   * @param {Map<string, import('../documents/document.js').AvenxDocument>} open
   * @param {boolean} enabled Off: what was kept is dropped.
   */
  async _cssCheck(unit, open, enabled) {
    const registry = this._css();
    for (const key of [unit.key, pathKey(unit.cssPath)]) {
      const document = open.get(key);
      if (!document) {
        continue;
      }
      let diagnostics = [];
      if (enabled && registry) {
        try {
          const map = getRegions(document, unit.project.core.markupParser ?? null);
          const context = await registry.contextFor(document, map);
          diagnostics = context ? cssDiagnostics(context, document) : [];
        } catch (error) {
          this._logger?.debug(`CSS validation of ${document.uri} failed: ${formatError(error)}`);
        }
      }
      this._cssResults.set(document.uri, { version: document.version, text: document.text, diagnostics });
    }
  }

  /**
   * Keeps the result of a unit check and sends it (push mode).
   * @param {Unit} unit
   * @param {import('../avenx/check.js').CheckRecord[]} records
   * @param {Map<string, import('../documents/document.js').AvenxDocument>} open
   */
  _setUnitResult(unit, records, open) {
    this._unitResults.set(unit.key, { unit, records, stamp: this._stamp(unit, open) });
    if (this._publish) {
      for (const key of [unit.key, pathKey(unit.cssPath)]) {
        const document = open.get(key);
        if (document) {
          this._publishDocument(document);
        }
      }
    }
  }

  /**
   * @param {Project} project
   */
  async _checkProject(project) {
    const { enable } = await this._settingsFor(pathToUri(project.root));
    const checker = enable ? await this._checkerFor(project) : null;
    if ((enable && !checker) || this._disposed || !this._projects.all().includes(project)) {
      return;
    }
    const open = this._openByPath();
    let records = [];
    if (!enable) {
      // A check started before diagnostics were turned off must not bring them back.
      this._projectChecks.cancel(pathKey(project.root));
    } else {
      const started = performance.now();
      records = await this._projectChecks.run({
        key: pathKey(project.root),
        core: project.core,
        root: project.root,
        config: project.config,
        overlay: this._overlay(open),
      });
      if (records === null || this._disposed || !this._projects.all().includes(project)) {
        return; // superseded by a newer check, or the project is gone
      }
      this.stats.projectChecks++;
      this._logger?.debug(`Checked project ${project.root} in ${Math.round(performance.now() - started)} ms.`);
    }

    const kept = records.filter((record) => {
      if (!record.file) {
        this._logger?.debug(`Not shown, no file: [${record.code}] ${record.message.split('\n')[0]}`);
        return false;
      }
      // Unit checks report these, from the current text.
      return record.origin === 'project' || !isUnitFile(project, record.file);
    });
    this._projectResults.set(pathKey(project.root), { project, records: kept });

    if (this._publish) {
      // What is open now: the check ran in the worker meanwhile.
      const open = this._openByPath();
      for (const document of this._openDocumentsOf(project, open)) {
        const unit = this._unitFor(document.uri);
        const result = unit && this._unitResults.get(unit.key);
        if (result && result.stamp !== this._stamp(unit, open)) {
          // Edited meanwhile: its unit result is of the old text and would be
          // sent under the new version. The unit check scheduled for the edit
          // publishes both.
          continue;
        }
        this._publishDocument(document);
      }
    } else {
      this._refresh?.();
    }
  }

  /**
   * @param {Project} project
   * @returns {Promise<import('../avenx/check.js').Checker | null>}
   */
  async _checkerFor(project) {
    if (!this._checkers.has(project.core)) {
      const checker = await project.core.checker();
      if (!checker && !this._checkers.has(project.core)) {
        this._logger?.warn(`${project.core.describe()} cannot run checks; no diagnostics for ${project.root}.`);
      }
      this._checkers.set(project.core, checker);
    }
    return this._checkers.get(project.core);
  }

  /**
   * The parser the project's avenx-core reads action bodies with. A version
   * without one is logged once (debug); its bodies are then not checked.
   * @param {Project} project
   * @returns {Promise<import('../avenx/adapter.js').ActionParser | null>}
   */
  async _actionParserFor(project) {
    if (!this._actionParsers.has(project.core)) {
      const parser = typeof project.core.actionParser === 'function' ? await project.core.actionParser() : null;
      if (!parser && !this._actionParsers.has(project.core)) {
        this._logger?.debug(
          `${project.core.describe()} has no parser for action bodies; their syntax errors are not reported.`,
        );
      }
      this._actionParsers.set(project.core, parser);
    }
    return this._actionParsers.get(project.core);
  }

  /**
   * Syntax errors in the `<action>` / `<resource>` bodies of a unit's `.js` file.
   * @param {Unit} unit
   * @param {import('../documents/document.js').AvenxDocument | undefined} document The open document, if any.
   * @param {string} text Its text, or the file's.
   * @param {import('../avenx/adapter.js').ActionParser | null} parser
   * @param {import('../avenx/check.js').CheckRecord[]} compilerRecords
   * @returns {import('./javascript.js').JavaScriptRecord[]}
   */
  _actionSyntaxRecords(unit, document, text, parser, compilerRecords) {
    const markup = unit.project.core.markupParser;
    if (!parser || !markup) {
      return [];
    }
    const regions = document ? getRegions(document, markup) : computeRegions(text, unit.kind, markup);
    return this._actionSyntax.check({
      parser,
      filePath: unit.jsPath,
      text,
      bodies: actionBodies(regions),
      compilerRecords,
    });
  }

  /**
   * TypeScript's type errors in an open component (#39). Waits for the
   * project's JavaScript service, loading TypeScript the first time. The check
   * stops (null) when the document changes meanwhile, like a superseded unit
   * check.
   * @param {Unit} unit
   * @param {import('../documents/document.js').AvenxDocument} document
   * @param {'warning' | 'error'} severity
   * @returns {Promise<import('./javascript.js').JavaScriptRecord[] | null>}
   */
  async _typeCheck(unit, document, severity) {
    const registry = this._javascript();
    if (!registry) {
      return [];
    }
    const outdated = () => this._disposed || this._documents.get(document.uri)?.version !== document.version;
    try {
      const service = await registry.serviceFor(document.uri);
      if (!service || outdated()) {
        return service ? null : [];
      }
      return await typeCheckRecords({
        service,
        uri: document.uri,
        filePath: unit.jsPath,
        severity,
        isCurrent: (checked) => checked.version === document.version && checked.text === document.text,
        token: {
          get isCancellationRequested() {
            return outdated();
          },
        },
      });
    } catch (error) {
      if (outdated()) {
        return null; // cancelled by the next edit
      }
      this._logger?.debug(`Type check of ${unit.jsPath} failed: ${formatError(error)}`);
      return [];
    }
  }

  // ---- results ----

  /**
   * The diagnostics last computed for an open document, as the client was
   * sent them (or will pull them). Starts no check.
   * @param {import('../documents/document.js').AvenxDocument} document
   * @returns {import('vscode-languageserver/node').Diagnostic[]}
   */
  current(document) {
    return document.kind === 'config' ? [] : this._diagnosticsFor(document);
  }

  /**
   * @param {import('../documents/document.js').AvenxDocument} document
   * @returns {import('vscode-languageserver/node').Diagnostic[]}
   */
  _diagnosticsFor(document) {
    const project = this._projects.projectFor(document.uri);
    const options = {
      catalogue: this._checkers.get(project?.core) ?? null,
      relatedInformation: this._relatedInformation,
    };
    const converted = this.recordsFor(document.uri).map((record) => ({
      lint: record.origin === 'lint',
      diagnostic: toDiagnostic(record, document, options),
    }));
    // The compiler runs the same accessibility rules; a finding the static
    // check reports too (same code, same line) is shown once, with the
    // static check's exact range.
    const where = ({ code, range }) => `${code}|${range.start.line}`;
    const linted = new Set(converted.filter((entry) => entry.lint).map((entry) => where(entry.diagnostic)));
    const diagnostics = converted
      .filter((entry) => entry.lint || !linted.has(where(entry.diagnostic)))
      .map((entry) => entry.diagnostic);
    // The CSS service's findings of this very text, on lines `avenx check` has nothing to say about.
    const css = this._cssResults.get(document.uri);
    if (css && css.version === document.version && css.text === document.text) {
      const lines = new Set(diagnostics.map((diagnostic) => diagnostic.range.start.line));
      diagnostics.push(...css.diagnostics.filter((diagnostic) => !lines.has(diagnostic.range.start.line)));
    }
    return diagnostics;
  }

  /**
   * The check records last computed for a file: its unit check's plus the
   * project-only ones of the last project check.
   * @param {string} uri
   * @returns {import('../avenx/check.js').CheckRecord[]}
   */
  recordsFor(uri) {
    const path = uriToPath(uri);
    const project = this._projects.projectFor(uri);
    if (path === null || !project || detectFileKind(uri) === 'config') {
      return [];
    }
    const key = pathKey(path);
    const unit = this._unitFor(uri);
    return [
      ...((unit && this._unitResults.get(unit.key)?.records) ?? []),
      ...(this._projectResults.get(pathKey(project.root))?.records ?? []),
    ].filter((record) => pathKey(record.file) === key);
  }

  /**
   * @param {import('../documents/document.js').AvenxDocument} document
   */
  _publishDocument(document) {
    const path = uriToPath(document.uri);
    if (document.kind === 'config' || path === null) {
      return; // the projects feature owns avenx.config.json
    }
    const diagnostics = this._diagnosticsFor(document);
    if (diagnostics.length > 0) {
      this._published.set(document.uri, path);
    } else {
      this._published.delete(document.uri);
    }
    this._publish({
      uri: document.uri,
      ...(document.version !== null ? { version: document.version } : {}),
      diagnostics,
    });
  }

  /**
   * Removes the diagnostics of a URI from the client (push mode).
   * @param {string} uri
   */
  _clear(uri) {
    this._published.delete(uri);
    if (this._publish && detectFileKind(uri) !== 'config') {
      this._publish({ uri, diagnostics: [] });
    }
  }

  // ---- helpers ----

  /**
   * The unit a component, page or stylesheet belongs to, if the compiler compiles it.
   * @param {string} uri
   * @returns {Unit | null}
   */
  _unitFor(uri) {
    const project = this._projects.projectFor(uri);
    const path = uriToPath(uri);
    if (!project || path === null) {
      return null;
    }
    const jsPath = Project.jsPathForCss(path) ?? path;
    const entry = UNIT_KINDS.has(detectFileKind(uri)) ? project.classify(jsPath) : null;
    return entry && { key: pathKey(jsPath), project, jsPath, cssPath: entry.cssPath, kind: entry.kind };
  }

  /**
   * Which text a unit result was computed from.
   * @param {Unit} unit
   * @param {Map<string, import('../documents/document.js').AvenxDocument>} [open]
   * @returns {string}
   */
  _stamp(unit, open = this._openByPath()) {
    return [unit.key, pathKey(unit.cssPath)].map((key) => open.get(key)?.version ?? 'disk').join('|');
  }

  /** @returns {Map<string, import('../documents/document.js').AvenxDocument>} pathKey → open document. */
  _openByPath() {
    const open = new Map();
    for (const document of this._documents.all()) {
      const path = uriToPath(document.uri);
      if (path !== null) {
        open.set(pathKey(path), document);
      }
    }
    return open;
  }

  /**
   * @param {Map<string, import('../documents/document.js').AvenxDocument>} open
   * @returns {Map<string, string>} What the compiler reads instead of the disk.
   */
  _overlay(open) {
    return new Map([...open].map(([key, document]) => [key, document.text]));
  }

  /**
   * @param {Project} project
   * @param {Map<string, import('../documents/document.js').AvenxDocument>} [open]
   * @returns {import('../documents/document.js').AvenxDocument[]}
   */
  _openDocumentsOf(project, open = this._openByPath()) {
    return [...open.values()].filter((document) => this._projects.projectFor(document.uri) === project);
  }

  /**
   * @param {Project} project
   * @param {string} path
   * @returns {boolean} Whether `path` still belongs to `project`.
   */
  _isCurrentProject(project, path) {
    return this._projects.projectFor(pathToUri(path)) === project;
  }
}

/**
 * The names `collectComponentNames` of the compiler finds, from the project's
 * registry: components below `srcDir/components`, pages below `srcDir/pages`.
 * @param {Project} project
 * @returns {string[]}
 */
export function registeredNames(project) {
  const components = join(project.srcPath, 'components');
  return project.registry
    .all()
    .filter((entry) => entry.kind === 'page' || isInside(components, entry.jsPath))
    .map((entry) => entry.name);
}

/**
 * @param {Project} project
 * @param {string} path
 * @returns {boolean} Whether a unit check covers `path`.
 */
function isUnitFile(project, path) {
  return Boolean(project.classify(Project.jsPathForCss(path) ?? path));
}

/**
 * @param {string} path
 * @returns {string | null} The file's text, null when it cannot be read.
 */
function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}
