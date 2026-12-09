/**
 * Import specifiers that follow moved files (`workspace/willRenameFiles`).
 *
 * VS Code's TypeScript updates imports on a move only inside `javascript`
 * documents; components and pages are `avenx` documents, and bridges, guards
 * and app files may be too. So for every moved file (a folder: every file
 * below it) the server rewrites
 * - the relative specifiers of the project's Avenx modules that resolve to it,
 * - the relative specifiers of a moved module itself, so they keep their targets
 *   (also targets moved in the same batch).
 * Specifiers resolve as for go to definition (`moduleCandidates`); package
 * specifiers (`avenx-core/runtime`) are never touched. A rewritten specifier
 * keeps the importer's style: with or without `.js`, a folder for its
 * `index.js`, `/` separators, a `./` prefix for siblings.
 */
import { basename, dirname, join, relative, sep } from 'node:path';
import { detectFileKind } from '../documents/fileKind.js';
import { pathKey, pathToUri } from '../project/paths.js';
import { walk } from '../project/project.js';
import { importsOf, moduleCandidates } from './modules.js';

/** The Avenx files that import modules. */
const MODULE_KINDS = new Set(['component', 'page', 'app', 'bridge', 'guard']);
/** Of those, the files whose imports are only in their import lines. */
const MARKUP_KINDS = new Set(['component', 'page']);

/**
 * @typedef {object} Move
 * @property {string} from The path before the rename.
 * @property {string} to The path after it.
 */

/**
 * The file moves of a rename request: a file as given, a folder as every file
 * below it (`node_modules` and `.git` excepted).
 * @param {ReadonlyArray<{ from: string, to: string }>} renames Absolute paths.
 * @param {(path: string) => Promise<'file' | 'directory' | null>} stat Before the rename.
 * @returns {Promise<Map<string, Move>>} pathKey(from) → move.
 */
export async function expandMoves(renames, stat) {
  const moves = new Map();
  const add = (from, to) => moves.set(pathKey(from), { from, to });
  for (const { from, to } of renames) {
    const kind = await stat(from);
    if (kind === 'directory') {
      await walk(
        from,
        () => false,
        (file) => add(file, join(to, relative(from, file))),
      );
    } else if (kind === 'file') {
      add(from, to);
    }
  }
  return moves;
}

/**
 * @param {string} path
 * @returns {boolean} Whether `path` is an Avenx module that may import others.
 */
export const importsModules = (path) => MODULE_KINDS.has(detectFileKind(pathToUri(path)));

/**
 * The specifier edits a batch of moves needs in the given importers.
 * @param {object} options
 * @param {Map<string, Move>} options.moves From {@link expandMoves}.
 * @param {ReadonlyArray<string>} options.importers The Avenx modules to update, by their path before the moves.
 * @param {(path: string) => Promise<import('../documents/document.js').AvenxDocument | null>} options.open
 * @param {(document: import('../documents/document.js').AvenxDocument) => Promise<import('../regions/model.js').RegionMap>} options.regionsOf
 * @param {(path: string) => Promise<'file' | 'directory' | null>} options.stat Before the moves.
 * @returns {Promise<Array<{ document: import('../documents/document.js').AvenxDocument, start: number, end: number, newText: string }>>}
 */
export async function importEdits({ moves, importers, open, regionsOf, stat }) {
  const edits = [];
  const exists = async (path) => moves.has(pathKey(path)) || (await stat(path)) === 'file';
  for (const path of importers) {
    const document = await open(path);
    if (!document) {
      continue;
    }
    const map = MARKUP_KINDS.has(document.kind) ? await regionsOf(document) : null;
    const newImporter = moves.get(pathKey(path))?.to ?? path;
    for (const statement of importsOf(document, map)) {
      const candidates = moduleCandidates(path, statement.specifier);
      let index = -1;
      for (let i = 0; i < candidates.length && index === -1; i++) {
        if (await exists(candidates[i])) {
          index = i;
        }
      }
      if (index === -1) {
        continue; // a package, or broken already: nothing to keep pointing at
      }
      const target = candidates[index];
      const newTarget = moves.get(pathKey(target))?.to ?? target;
      if (newImporter === path && newTarget === target) {
        continue;
      }
      const specifier = rewriteSpecifier(statement.specifier, index, newImporter, newTarget);
      if (specifier !== statement.specifier) {
        edits.push({ document, start: statement.specifierStart, end: statement.specifierEnd, newText: specifier });
      }
    }
  }
  return edits;
}

/**
 * The specifier that leads from `importer` to `target`, in the style of the
 * old one.
 * @param {string} old The specifier as written.
 * @param {number} index Which of the {@link moduleCandidates} it resolved to: 0 as
 *   written, 1 with `.js` added, 2 a folder's `index.js`.
 * @param {string} importer The importing file's path.
 * @param {string} target The imported file's path.
 * @returns {string}
 */
export function rewriteSpecifier(old, index, importer, target) {
  let file = target;
  let dropExtension = false;
  if (index === 2 && basename(target) === 'index.js') {
    file = dirname(target);
  } else if (index !== 0 && target.endsWith('.js')) {
    dropExtension = true;
  }
  let specifier = relative(dirname(importer), file).split(sep).join('/');
  if (dropExtension) {
    specifier = specifier.slice(0, -'.js'.length);
  }
  if (specifier === '') {
    specifier = '.';
  } else if (specifier !== '..' && !specifier.startsWith('../')) {
    specifier = `./${specifier}`;
  }
  // `../x` stays `../x`; a written trailing `/` of a folder import stays.
  return old.endsWith('/') && index === 2 && !specifier.endsWith('/') ? `${specifier}/` : specifier;
}
