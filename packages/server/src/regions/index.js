import { getRegionAt, getRegions } from './model.js';

export { actionBodies, computeRegions, findRecoveryPoint, getRegionAt, getRegions, RegionMap } from './model.js';
export { CodeBuilder, createVirtualDocument, VirtualDocument } from './virtual.js';

/**
 * The region model for the server's documents: picks the markup parser of the
 * avenx-core a document's project uses (the bundled one outside a project, or
 * when that avenx-core lacks it) and caches regions per document version.
 */
export class RegionIndex {
  /**
   * @param {object} options
   * @param {import('../avenx/adapter.js').AvenxCoreResolver} options.cores
   * @param {{ projectFor(uri: string): { core: import('../avenx/adapter.js').AvenxCore } | undefined }} [options.projects]
   * @param {import('../logger.js').Logger} [options.logger]
   */
  constructor({ cores, projects, logger }) {
    this._cores = cores;
    this._projects = projects;
    this._logger = logger;
    this._warned = false;
  }

  /**
   * @param {string} uri
   * @returns {Promise<import('../avenx/adapter.js').MarkupParser | null>}
   */
  async parserFor(uri) {
    const own = this._projects?.projectFor(uri)?.core.markupParser;
    if (own) {
      return own;
    }
    const bundled = await this._cores.bundled().then(
      (core) => core.markupParser,
      () => null,
    );
    if (!bundled && !this._warned) {
      this._warned = true;
      this._logger?.warn('No avenx-core markup parser available; Avenx files are not split into regions.');
    }
    return bundled;
  }

  /**
   * @param {import('../documents/document.js').AvenxDocument} document
   * @returns {Promise<import('./model.js').RegionMap>}
   */
  async regionsOf(document) {
    return getRegions(document, await this.parserFor(document.uri));
  }

  /**
   * What lies at `offset` in `document`: region type, range, and the element
   * and attribute around it.
   * @param {import('../documents/document.js').AvenxDocument} document
   * @param {number} offset
   * @returns {Promise<ReturnType<typeof getRegionAt>>}
   */
  async getRegionAt(document, offset) {
    return getRegionAt(document, offset, await this.parserFor(document.uri));
  }
}
