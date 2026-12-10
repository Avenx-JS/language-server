/**
 * The CSS language service (`vscode-css-languageservice`) on the virtual CSS
 * documents of stylesheets and templates (see `virtualCss.js`).
 *
 * The package is imported on the first CSS request, never at startup:
 * {@link loadCssLanguageService} is the only place that imports it.
 *
 * Which service reads a stylesheet follows the project's
 * `style.preprocessor` in `avenx.config.json`: `scss` the SCSS service,
 * `less` the LESS one, anything else plain CSS. The indented `sass` syntax has
 * no service: such stylesheets get no CSS features. `style` attributes are
 * never preprocessed, so they are always plain CSS.
 */
import { inCss, stylesheetCss, templateCss } from './virtualCss.js';

/** @typedef {'css' | 'scss' | 'less'} CssLanguage */

/** @type {Promise<any> | null} */
let loading = null;
let loaded = false;

/**
 * Imports `vscode-css-languageservice` once.
 * @returns {Promise<any>} Its exports.
 */
export function loadCssLanguageService() {
  loading ??= import('vscode-css-languageservice').then((module) => {
    loaded = true;
    // A CommonJS package: its exports are the default export.
    return module.getCSSLanguageService ? module : module.default;
  });
  return loading;
}

/** @returns {boolean} Whether `vscode-css-languageservice` was imported. */
export const isCssLanguageServiceLoaded = () => loaded;

const STYLESHEET_KINDS = new Set(['componentCss', 'pageCss']);
const TEMPLATE_KINDS = new Set(['component', 'page']);

/**
 * The language a project's stylesheets are written in.
 * @param {import('../project/project.js').Project | undefined} project
 * @returns {CssLanguage | null} Null for the indented `sass` syntax.
 */
export function stylesheetLanguage(project) {
  let preprocessor = project?.config?.style?.preprocessor;
  // `${NAME}` / `$NAME`: read from the environment, as avenx-core does.
  const variable = typeof preprocessor === 'string' ? /^\$\{?([A-Za-z_]\w*)\}?$/.exec(preprocessor) : null;
  if (variable) {
    preprocessor = process.env[variable[1]];
  }
  switch (preprocessor) {
    case 'scss':
      return 'scss';
    case 'less':
      return 'less';
    case 'sass':
      return null;
    default:
      return 'css';
  }
}

/**
 * Everything a CSS request needs for one document version.
 * @typedef {object} CssContext
 * @property {any} service The language service (`LanguageService` of the package).
 * @property {any} cssService The plain CSS service, for single values (`@def` values).
 * @property {any} textDocument The virtual text as the package's `TextDocument`.
 * @property {any} stylesheet The parsed virtual text.
 * @property {import('./virtualCss.js').VirtualCss} css The virtual text and where CSS is written.
 * @property {CssLanguage} language The syntax the service reads.
 * @property {any} api The package's exports.
 */

/** The CSS services and the parsed virtual documents. */
export class CssRegistry {
  /**
   * @param {object} options
   * @param {import('../project/model.js').ProjectModel} options.projects
   * @param {() => Promise<any>} [options.load] Imports the package; for tests.
   */
  constructor({ projects, load = loadCssLanguageService }) {
    this._projects = projects;
    this._load = load;
    /** @type {Map<CssLanguage, any>} */
    this._services = new Map();
    /** @type {WeakMap<object, CssContext>} region map → context */
    this._contexts = new WeakMap();
    /** @type {WeakMap<object, { language: CssLanguage | null, css: import('./virtualCss.js').VirtualCss | null }>} region map → virtual CSS */
    this._virtual = new WeakMap();
  }

  /**
   * The virtual CSS of a document, without loading anything.
   * @param {import('../documents/document.js').AvenxDocument} document
   * @param {import('../regions/model.js').RegionMap} map
   * @returns {import('./virtualCss.js').VirtualCss | null} Null for other files, and for
   *   stylesheets the service cannot read (`sass`).
   */
  virtualCss(document, map) {
    const language = this._languageOf(document);
    const cached = this._virtual.get(map);
    if (cached && cached.language === language) {
      return cached.css;
    }
    let css = null;
    if (language && STYLESHEET_KINDS.has(document.kind)) {
      css = stylesheetCss(map);
    } else if (language && TEMPLATE_KINDS.has(document.kind)) {
      css = templateCss(map);
    }
    this._virtual.set(map, { language, css });
    return css;
  }

  /**
   * @param {import('../documents/document.js').AvenxDocument} document
   * @returns {CssLanguage | null} Null for files without CSS the service reads.
   */
  _languageOf(document) {
    if (STYLESHEET_KINDS.has(document.kind)) {
      return stylesheetLanguage(this._projects.projectFor(document.uri));
    }
    return TEMPLATE_KINDS.has(document.kind) ? 'css' : null;
  }

  /**
   * The CSS context when `offset` is in CSS: loads the package only then.
   * @param {import('../documents/document.js').AvenxDocument} document
   * @param {import('../regions/model.js').RegionMap} map
   * @param {number} offset
   * @returns {Promise<CssContext | null>}
   */
  async contextAt(document, map, offset) {
    const css = this.virtualCss(document, map);
    return css && inCss(css, offset) ? this.contextFor(document, map) : null;
  }

  /**
   * The CSS context of a document version, loading the package the first time.
   * @param {import('../documents/document.js').AvenxDocument} document
   * @param {import('../regions/model.js').RegionMap} map Its regions.
   * @returns {Promise<CssContext | null>} Null when the document has no CSS.
   */
  async contextFor(document, map) {
    const language = this._languageOf(document);
    const cached = this._contexts.get(map);
    if (cached?.language === language) {
      return cached;
    }
    const css = this.virtualCss(document, map);
    if (!css || css.ranges.length === 0) {
      return null;
    }
    const api = await this._load();
    const computed = this._contexts.get(map);
    if (computed?.language === language) {
      return computed; // computed while loading
    }
    const service = this._serviceFor(api, language);
    const textDocument = api.TextDocument.create(document.uri, language, document.version ?? 0, css.text);
    const context = {
      service,
      cssService: this._serviceFor(api, 'css'),
      textDocument,
      stylesheet: service.parseStylesheet(textDocument),
      css,
      language,
      api,
    };
    this._contexts.set(map, context);
    return context;
  }

  /**
   * @param {any} api
   * @param {CssLanguage} language
   */
  _serviceFor(api, language) {
    let service = this._services.get(language);
    if (!service) {
      const create = {
        css: api.getCSSLanguageService,
        scss: api.getSCSSLanguageService,
        less: api.getLESSLanguageService,
      }[language];
      service = create();
      service.configure({ validate: true });
      this._services.set(language, service);
    }
    return service;
  }
}
