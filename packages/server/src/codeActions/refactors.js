/**
 * Refactorings (`refactor.extract`) of a component or page: an expression
 * into a `<computed>`, part of the template into a new component.
 *
 * Neither asks for a name (code actions cannot): the new computed value or
 * component gets a free placeholder name, to be renamed with F2 (which renames
 * a component's files too).
 */
import { basename, dirname, extname, join } from 'node:path';
import { CodeActionKind } from 'vscode-languageserver/node';
import { collectSymbols } from '../completion/symbols.js';
import { companionCssPath } from '../completion/components.js';
import { declaredBlocks, styleBlockUses } from '../diagnostics/place.js';
import { unitSuffix } from '../documents/fileKind.js';
import { ownerOf } from '../hover/hover.js';
import { kebabCase } from '../navigation/rename.js';
import { resolveName, scanIdentifiers } from '../navigation/symbols.js';
import { pathToUri, uriToPath } from '../project/paths.js';
import { declarationSlot, lineStartOf, quoted, withLine } from './markup.js';
import { WorkspaceEditBuilder } from './workspaceEdit.js';

/** Expressions whose value can become a computed value: not event handlers, loop headers or declarations. */
const VALUE_EXPRESSIONS = new Set([
  'interpolation',
  'rawInterpolation',
  'binding',
  'directive',
  'blockHeader',
  'dynamicAttributeValue',
]);

/** What a name in an extracted part reads from the parent, and passes as a prop. */
const PASSED_KINDS = new Set(['state', 'computed', 'resource', 'loop']);

/** The owner text before a name, by `ownerOf`'s answer. */
const OWNER_PREFIX = {
  state: /(?:this\s*\??\.\s*)?state\s*\??\.\s*$/,
  this: /this\s*\??\.\s*$/,
};

export const EXTRACTED_COMPONENT = 'ExtractedPart';
export const EXTRACTED_COMPUTED = 'extractedValue';

/**
 * @typedef {object} RefactorContext
 * @property {import('../documents/document.js').AvenxDocument} document The document the action is for.
 * @property {import('../regions/model.js').RegionMap} map Its regions.
 * @property {import('../project/project.js').Project | undefined} project Its project, if any.
 * @property {import('../documents/store.js').DocumentStore} documents Reads other files (open or on disk).
 * @property {import('./workspaceEdit.js').EditSupport} support What the client can apply.
 * @property {ReadonlyArray<string>} lifecycleHooks Actions the runtime calls.
 */

/**
 * The extract refactorings for a selection.
 * @param {RefactorContext} context
 * @param {import('vscode-languageserver/node').Range} range
 * @returns {Promise<import('vscode-languageserver/node').CodeAction[]>}
 */
export async function refactorings(context, range) {
  const { document } = context;
  if (document.kind !== 'component' && document.kind !== 'page') {
    return [];
  }
  const [start, end] = trim(document.text, document.offsetAt(range.start), document.offsetAt(range.end));
  if (start >= end) {
    return [];
  }
  const symbols = collectSymbols(context.map, context.lifecycleHooks);
  return [extractComputed(context, symbols, start, end), await extractComponent(context, symbols, start, end)]
    .filter(Boolean)
    .map((action) => ({ ...action, kind: CodeActionKind.RefactorExtract }));
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {[number, number]} Without surrounding whitespace.
 */
function trim(text, start, end) {
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return [start, end];
}

/**
 * A name not yet declared: `base`, `base2`, …
 * @param {string} base
 * @param {(name: string) => boolean} taken
 * @returns {string}
 */
function freeName(base, taken) {
  let name = base;
  for (let n = 2; taken(name); n++) {
    name = `${base}${n}`;
  }
  return name;
}

// ---- expression → <computed> ----

/**
 * @param {RefactorContext} context
 * @param {import('../completion/symbols.js').ComponentSymbols} symbols
 * @param {number} start
 * @param {number} end
 */
function extractComputed({ document, map, support }, symbols, start, end) {
  const { text } = map;
  const hit = map.at(start);
  if (hit?.type !== 'expression' || !VALUE_EXPRESSIONS.has(hit.kind) || end > hit.end) {
    return null;
  }
  // Whole tokens only, and balanced.
  if (/[\w$]/.test(text[start - 1] ?? '') && /[\w$]/.test(text[start])) return null;
  if (/[\w$]/.test(text[end] ?? '') && /[\w$]/.test(text[end - 1])) return null;
  const expression = text.slice(start, end);
  if (!balanced(expression)) {
    return null;
  }
  // A computed value cannot see loop variables.
  for (const token of scanIdentifiers(text, start, end)) {
    const owner = ownerOf(text.slice(hit.start, token.start));
    if (resolveName(map, token.name, owner, 'expression', token.start, symbols)?.kind === 'loop') {
      return null;
    }
  }
  const value = quoted(expression);
  if (!value) {
    return null;
  }
  const declared = new Set(
    [symbols.state, symbols.computed, symbols.actions, symbols.resources].flat().map((symbol) => symbol.name),
  );
  const name = freeName(EXTRACTED_COMPUTED, (candidate) => declared.has(candidate));
  const slot = declarationSlot(map, ['state', 'computed']);
  const edit = new WorkspaceEditBuilder(support)
    .insert(document, slot.offset, `${slot.before}<computed name="${name}" value=${value} />${slot.after}`)
    .replace(document, start, end, name);
  return { title: 'Extract into <computed>', edit: edit.build() };
}

/**
 * @param {string} expression
 * @returns {boolean} Brackets balanced and strings closed.
 */
function balanced(expression) {
  const stack = [];
  const pairs = { ')': '(', ']': '[', '}': '{' };
  let quote = null;
  for (let i = 0; i < expression.length; i++) {
    const char = expression[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char;
    } else if ('([{'.includes(char)) {
      stack.push(char);
    } else if (pairs[char] && stack.pop() !== pairs[char]) {
      return false;
    }
  }
  return !quote && stack.length === 0;
}

// ---- template part → new component ----

/**
 * The selection must be whole elements of one parent. What they read from
 * the component (state, computed values, resources, loop variables) is
 * passed as props (`name="{{ name }}"`, read as `props.name`); the style
 * blocks they use move to the new stylesheet (copied when the rest still
 * uses them). Not offered when the part calls actions, writes, or declares
 * refs, which cannot be passed.
 * @param {RefactorContext} context
 * @param {import('../completion/symbols.js').ComponentSymbols} symbols
 * @param {number} start
 * @param {number} end
 */
async function extractComponent({ document, map, project, documents, support }, symbols, start, end) {
  const path = uriToPath(document.uri);
  if (!project || !path || !support.createFiles || !wholeElements(map, start, end)) {
    return null;
  }
  const { text } = map;

  // What the part reads from the component, and how.
  const replacements = []; // { start, end, text } in the part
  const props = new Set();
  for (const region of map.regions) {
    for (const child of region.children) {
      if (child.start < start || child.end > end) {
        continue;
      }
      if (child.type !== 'expression' || child.kind === 'event') {
        if (scanIdentifiers(text, child.start, child.end).length) return null; // handlers stay with their actions
        continue;
      }
      for (const token of scanIdentifiers(text, child.start, child.end)) {
        const before = text.slice(child.start, token.start);
        const owner = ownerOf(before);
        const resolved = resolveName(map, token.name, owner, 'expression', token.start, symbols);
        if (!resolved) {
          continue;
        }
        if (!PASSED_KINDS.has(resolved.kind)) {
          return null; // actions, refs
        }
        if (resolved.kind === 'loop' && resolved.loop.start >= start) {
          continue; // a loop of the part itself
        }
        // `state.count`, `this.state.count` and `this.total` all become `props.…`.
        const prefix = OWNER_PREFIX[owner]?.exec(before)?.[0] ?? '';
        replacements.push({ start: token.start - prefix.length, end: token.end, text: `props.${token.name}` });
        props.add(token.name);
      }
    }
  }
  if (
    map.elements.some(
      (element) =>
        element.start >= start &&
        element.end <= end &&
        element.attributes.some((a) => a.name.toLowerCase() === 'data-ax-ref'),
    )
  ) {
    return null;
  }

  const registry = new Set(project.registry.all().map((entry) => entry.name));
  const name = freeName(EXTRACTED_COMPONENT, (candidate) => registry.has(candidate));
  const kebab = kebabCase(name);
  const ownSuffix = unitSuffix(path) ?? '.component.js';
  const ownKebab = basename(path).slice(0, -ownSuffix.length);
  const dir =
    document.kind === 'component' && basename(dirname(path)) !== ownKebab
      ? dirname(path)
      : join(project.srcPath, 'components', kebab);
  // The new component is written in the same format as the file it comes from.
  const jsPath = join(dir, `${kebab}.component${extname(ownSuffix)}`);

  // The part, with props for what it reads, dedented.
  let part = text.slice(start, end);
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    part = part.slice(0, replacement.start - start) + replacement.text + part.slice(replacement.end - start);
  }
  const edit = new WorkspaceEditBuilder(support).create(
    pathToUri(jsPath),
    `${dedent(part, start - lineStartOf(text, start))}\n`,
  );
  const attributes = [...props].map((prop) => ` ${prop}="{{ ${prop} }}"`).join('');
  edit.replace(document, start, end, `<${name}${attributes} />`);

  // Style blocks move along.
  const cssPath = companionCssPath(path);
  const stylesheet = cssPath ? await documents.read(pathToUri(cssPath)) : null;
  const used = [...new Set([...text.slice(start, end).matchAll(/@css\s+([\w-]+)/g)].map((match) => match[1]))];
  if (stylesheet) {
    const blocks = declaredBlocks(stylesheet.text);
    const rest = text.slice(0, start) + text.slice(end);
    const moved = used.filter((block) => blocks.has(block));
    if (moved.length) {
      const css = moved.map((block) => {
        const { start: from, end: to } = blocks.get(block);
        return `  ${dedent(stylesheet.text.slice(from, to), from - lineStartOf(stylesheet.text, from)).replace(/\n/g, '\n  ')}\n`;
      });
      edit.create(pathToUri(join(dir, `${kebab}.component.css`)), `<@css>\n${css.join('\n')}</@css>\n`);
      for (const block of moved) {
        if (styleBlockUses(rest, block).length === 0) {
          const { start: from, end: to } = blocks.get(block);
          const [lineFrom, lineTo] = withLine(stylesheet.text, from, to);
          edit.replace(stylesheet, lineFrom, lineTo, '');
        }
      }
    }
  }
  return { title: `Extract into component <${name}>`, edit: edit.build() };
}

/**
 * @param {import('../regions/model.js').RegionMap} map
 * @param {number} start
 * @param {number} end
 * @returns {boolean} Whether `[start, end)` is a run of whole sibling elements of the template.
 */
function wholeElements(map, start, end) {
  const startsHere = map.elements.find((element) => element.start === start);
  const endsHere = map.elements.find((element) => element.end === end && element.start >= start);
  if (!startsHere || !endsHere || startsHere.declaration || map.at(start)?.type !== 'template') {
    return false;
  }
  // No element crosses a boundary: each is inside, outside, or around both.
  return map.elements.every((element) => {
    const inside = element.start >= start && element.end <= end;
    const outside = element.end <= start || element.start >= end;
    const around = element.start < start && element.end >= end;
    return inside || outside || around;
  });
}

/**
 * Removes the indentation the lines of `text` share.
 * @param {string} text
 * @param {number} firstColumn Where the first line starts in its line.
 * @returns {string}
 */
function dedent(text, firstColumn) {
  const lines = text.split('\n');
  const widths = lines
    .slice(1)
    .filter((line) => line.trim() !== '')
    .map((line) => /^[ \t]*/.exec(line)[0].length);
  const width = Math.min(firstColumn, ...widths);
  return lines
    .map((line, index) => (index === 0 ? line : line.slice(Math.min(width, /^[ \t]*/.exec(line)[0].length))))
    .join('\n');
}
