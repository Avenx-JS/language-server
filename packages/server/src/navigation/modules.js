/**
 * The modules an Avenx file imports, for navigation and hover (#14):
 * components and pages import bridges (`import session from
 * '../global/session.bridge.js'`) and read them in templates and actions
 * (`{{ session.signedIn }}`, `session.signIn()`); `*.app.js`, bridges and
 * guards import components, guards and other bridges.
 *
 * What a bridge is and which members it declares comes from the compiler
 * (`BridgeParser.js`, see `AvenxCore#bridgeParser`). Its `parseImports` has no
 * offsets, so the import statements are located here, the same way: comments
 * blanked out first, then `import … from '…'`.
 */
import { dirname, join, resolve } from 'node:path';
import { wordAt } from '../hover/hover.js';
import { uriToPath } from '../project/paths.js';

/**
 * @typedef {object} ImportBinding
 * @property {string} local The name the statement binds.
 * @property {string} imported `default`, `*` or the exported name.
 * @property {number} start Offset of `local`.
 * @property {number} end Past it.
 */

/**
 * @typedef {object} ImportStatement
 * @property {string} specifier As written, without quotes.
 * @property {number} specifierStart Offset of the specifier's first character (inside the quotes).
 * @property {number} specifierEnd Past its last one.
 * @property {ImportBinding[]} bindings The names it binds, in source order.
 * @property {number} start Of `import`.
 * @property {number} end Past the closing quote.
 */

/**
 * @typedef {object} ImportReference
 * @property {ImportStatement} statement The import statement it belongs to.
 * @property {ImportBinding | null} binding The binding at the cursor or the one used; null on the specifier.
 * @property {string | null} member `signedIn` of `session.signedIn`; null for the binding itself.
 * @property {number} start Of the name at the cursor.
 * @property {number} end Past it.
 */

/** `import a, { b as c } from 'x'`, `import * as d from 'x'`, `import 'x'`; group 1 the clause, 3 the specifier. */
const IMPORT = /(?<![\w$.])import(?:\s+([\w$\s,{}*]*?)\s*from|\s*)\s*(['"])([^'"\n]*)\2/dg;
const IDENTIFIER = /[A-Za-z_$][\w$]*/y;

/**
 * Replaces comments with spaces, keeping every offset and line break; strings
 * and template literals stay, or only their quotes with `strings: true`.
 * @param {string} text
 * @param {{ strings?: boolean }} [options]
 * @returns {string}
 */
export function blankComments(text, { strings = false } = {}) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '"' || char === "'" || char === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== char && (char === '`' || text[j] !== '\n')) {
        j += text[j] === '\\' ? 2 : 1;
      }
      const literal = text.slice(i, j + 1);
      out += strings ? literal[0] + literal.slice(1, -1).replace(/[^\r\n]/g, ' ') + literal.slice(-1) : literal;
      i = j + 1;
    } else if (char === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i);
      out += ' '.repeat(end - i);
      i = end;
    } else if (char === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const end = close === -1 ? text.length : close + 2;
      out += text.slice(i, end).replace(/[^\r\n]/g, ' ');
      i = end;
    } else {
      out += char;
      i++;
    }
  }
  return out.slice(0, text.length);
}

/**
 * The static import statements in some ranges of a text.
 * @param {string} text
 * @param {ReadonlyArray<{ start: number, end: number }>} ranges Where imports may be: the import
 *   lines of a component or page, the whole text of a JavaScript module.
 * @returns {ImportStatement[]}
 */
export function importStatements(text, ranges) {
  const statements = [];
  for (const range of ranges) {
    const source = text.slice(range.start, range.end);
    const code = blankComments(source);
    // `import` inside a string is not a statement.
    const keywords = blankComments(source, { strings: true });
    IMPORT.lastIndex = 0;
    for (const match of code.matchAll(IMPORT)) {
      if (!keywords.startsWith('import', match.index)) {
        continue;
      }
      const [specifierStart, specifierEnd] = match.indices[3];
      statements.push({
        specifier: match[3],
        specifierStart: range.start + specifierStart,
        specifierEnd: range.start + specifierEnd,
        bindings: match[1] ? bindingsOf(match[1], range.start + match.indices[1][0]) : [],
        start: range.start + match.index,
        end: range.start + specifierEnd + 1,
      });
    }
  }
  return statements;
}

/**
 * The names an import clause binds: `a`, `{ b, c as d }`, `* as e`.
 * @param {string} clause
 * @param {number} offset Of the clause in the text.
 * @returns {ImportBinding[]}
 */
function bindingsOf(clause, offset) {
  const bindings = [];
  const identifierAt = (index) => {
    IDENTIFIER.lastIndex = index;
    const match = IDENTIFIER.exec(clause);
    return match ? { name: match[0], start: index, end: index + match[0].length } : null;
  };

  const braceOpen = clause.indexOf('{');
  const head = braceOpen === -1 ? clause : clause.slice(0, braceOpen);
  const namespace = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(head);
  if (namespace) {
    const start = namespace.index + namespace[0].length - namespace[1].length;
    bindings.push({
      local: namespace[1],
      imported: '*',
      start: offset + start,
      end: offset + start + namespace[1].length,
    });
  }
  const first = head.search(/\S/);
  const defaultName = first !== -1 && head[first] !== '*' ? identifierAt(first) : null;
  if (defaultName && defaultName.name !== 'from') {
    bindings.push({
      local: defaultName.name,
      imported: 'default',
      start: offset + defaultName.start,
      end: offset + defaultName.end,
    });
  }

  if (braceOpen !== -1) {
    const braceClose = clause.indexOf('}', braceOpen);
    const list = clause.slice(braceOpen + 1, braceClose === -1 ? clause.length : braceClose);
    let at = braceOpen + 1;
    for (const part of list.split(',')) {
      const match = /^(\s*)([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(part);
      if (match) {
        const local = match[3] ?? match[2];
        const localStart = at + (match[3] ? part.lastIndexOf(match[3]) : match[1].length);
        bindings.push({
          local,
          imported: match[2],
          start: offset + localStart,
          end: offset + localStart + local.length,
        });
      }
      at += part.length + 1;
    }
  }
  return bindings.sort((a, b) => a.start - b.start);
}

/**
 * Where imports may be in a document: the import lines of a component or page
 * (as the region model finds them), the whole text of a JavaScript module.
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {import('../regions/model.js').RegionMap | null} map Of a component or page.
 * @returns {ImportStatement[]}
 */
export function importsOf(document, map) {
  const ranges = map
    ? map.regions.filter((region) => region.type === 'declaration' && region.kind === 'import')
    : [{ start: 0, end: document.text.length }];
  return importStatements(document.text, ranges);
}

/**
 * The import part at the cursor: a binding, or the specifier.
 * @param {ImportStatement[]} statements
 * @param {number} offset
 * @returns {ImportReference | null}
 */
export function importAt(statements, offset) {
  for (const statement of statements) {
    if (offset < statement.start || offset > statement.end) {
      continue;
    }
    if (statement.specifierStart <= offset && offset <= statement.specifierEnd) {
      return {
        statement,
        binding: null,
        member: null,
        start: statement.specifierStart,
        end: statement.specifierEnd,
      };
    }
    const binding = statement.bindings.find((candidate) => candidate.start <= offset && offset <= candidate.end);
    return binding ? { statement, binding, member: null, start: binding.start, end: binding.end } : null;
  }
  return null;
}

/**
 * An imported name in JavaScript at the cursor: the binding itself
 * (`session`) or a member of it (`session.signedIn`). Members of members
 * (`session.user.name`) are not followed.
 * @param {string} text
 * @param {number} from Start of the expression or action body.
 * @param {number} offset
 * @param {ImportStatement[]} statements
 * @returns {ImportReference | null}
 */
export function importReferenceAt(text, from, offset, statements) {
  const word = wordAt(text, offset, /[\w$]/);
  if (!word || /^\d/.test(word.word)) {
    return null;
  }
  const before = text.slice(from, word.start);
  if (!/\??\.\s*$/.test(before)) {
    const found = findBinding(statements, word.word);
    return found && { ...found, member: null, start: word.start, end: word.end };
  }
  // A member: the owner must be a bare name (not `a.session.x`, not `f().x`).
  const owner = /([A-Za-z_$][\w$]*)\s*\??\.\s*$/.exec(before);
  if (!owner || /\.\s*$/.test(before.slice(0, owner.index))) {
    return null;
  }
  const found = findBinding(statements, owner[1]);
  return found && { ...found, member: word.word, start: word.start, end: word.end };
}

/**
 * A use of an imported name in a JavaScript module (`*.app.js`, a bridge, a
 * guard): `Card` in `app.register('Card', Card)`, `AuthGuard` in
 * `guards: [AuthGuard]`, `prefs.theme`. Not in strings or comments, not a
 * property key or method name, and not where a declaration, parameter or
 * destructured binding of the same name shadows the import.
 * @param {string} text The module.
 * @param {number} offset
 * @param {ImportStatement[]} statements
 * @returns {ImportReference | null}
 */
export function moduleReferenceAt(text, offset, statements) {
  const code = blankComments(text, { strings: true });
  const word = wordAt(code, offset, /[\w$]/);
  if (!word || /^\d/.test(word.word) || statements.some((s) => s.start <= word.start && word.end <= s.end)) {
    return null;
  }
  const before = code.slice(0, word.start);
  const after = code.slice(word.end);
  if (/[{,]\s*$/.test(before) && /^\s*:/.test(after)) {
    return null; // a key: `{ Card: … }`
  }
  if (/(?:[{};,]|\b(?:get|set|async|static))\s*$/.test(before) && /^\s*\([^()]*\)\s*\{/.test(after)) {
    return null; // a method: `Card() { … }`
  }
  const reference = importReferenceAt(code, 0, offset, statements);
  if (!reference) {
    return null;
  }
  const local = reference.binding.local;
  const at = reference.member ? before.lastIndexOf(local) : word.start;
  return isShadowed(code, local, at, statements) ? null : reference;
}

/** Keywords whose parenthesized part is not a parameter list. */
const NOT_PARAMETERS = /(?<![\w$.])(?:if|for|while|switch|with|return|typeof|await|in|of)\s*$/;

/**
 * Whether a binding other than the import declares `name` in a scope that
 * contains `at`. An approximation of JavaScript's scoping on source with
 * comments and strings blanked: `const` / `let` / `var` / `function` /
 * `class` bind in their block, parameters (also destructured ones, also of
 * arrows) and `catch` bindings in their function or block. It errs towards
 * shadowing: a default value that names the import counts as a binding.
 * @param {string} code
 * @param {string} name
 * @param {number} at
 * @param {ImportStatement[]} statements
 * @returns {boolean}
 */
function isShadowed(code, name, at, statements) {
  const pairs = bracketPairs(code);
  const innermost = (pos, kinds = '{([') =>
    pairs.reduce(
      (best, pair) =>
        kinds.includes(code[pair.open]) && pair.open < pos && pos < pair.close && (!best || pair.open > best.open)
          ? pair
          : best,
      null,
    );
  const whole = { open: -1, close: code.length };
  const blockOf = (pos) => innermost(pos, '{') ?? whole;
  const pairAt = (open) => pairs.find((pair) => pair.open === open);
  /**
   * The brace block right after `pos`, if one follows.
   * @param {number} pos
   */
  const blockAfter = (pos) => {
    const brace = /^\s*\{/.exec(code.slice(pos));
    return brace ? pairAt(pos + brace[0].length - 1) : null;
  };
  /**
   * Where an arrow's parameters are visible: from them to the end of its block or expression body.
   * @param {number} from Where the parameters start.
   * @param {number} arrowEnd Past the `=>`.
   */
  const arrowScope = (from, arrowEnd) => ({
    open: from,
    close: blockAfter(arrowEnd)?.close ?? expressionEnd(code, arrowEnd),
  });

  const escaped = name.replace(/\$/g, '\\$');
  const occurrence = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, 'g');
  for (const match of code.matchAll(occurrence)) {
    const pos = match.index;
    const end = pos + name.length;
    if (statements.some((s) => s.start <= pos && end <= s.end)) {
      continue;
    }
    const before = code.slice(0, pos);
    const after = code.slice(end);
    if (/(?<!\.)\.\s*$/.test(before) || /^\s*:/.test(after)) {
      continue; // `x.Card`, a key
    }
    let scope;
    const keyword = /(?<![\w$.])(const|let|var|class|function\s*\*?)\s*$/.exec(before);
    if (keyword) {
      scope = declarationScope(keyword.index);
    } else if (/,\s*$/.test(before) && /^\s*(?:=(?![=>])|[,;]|$)/.test(after) && declaratorList(pos) !== null) {
      scope = declarationScope(declaratorList(pos)); // `const a = 1, Card = 2`
    } else if (/^\s*=>/.test(after)) {
      scope = arrowScope(pos - 1, end + /^\s*=>/.exec(after)[0].length);
    } else {
      scope = patternScope(pos) ?? parameterScope(pos);
    }
    if (scope && scope.open < at && at < scope.close) {
      return true;
    }
  }
  return false;

  /**
   * The `const` / `let` / `var` keyword of the statement `pos` is in, when the
   * statement starts with one: walks back over balanced brackets to the start
   * of the statement.
   * @param {number} pos
   * @returns {number | null}
   */
  function declaratorList(pos) {
    let depth = 0;
    let i = pos - 1;
    for (; i >= 0; i--) {
      const char = code[i];
      if (')]}'.includes(char)) {
        depth++;
      } else if ('([{'.includes(char)) {
        if (depth === 0) {
          break;
        }
        depth--;
      } else if (char === ';' && depth === 0) {
        break;
      }
    }
    const keyword = /^\s*(?:const|let|var)(?![\w$])/.exec(code.slice(i + 1, pos));
    return keyword ? i + 1 + keyword[0].search(/\S/) : null;
  }

  /**
   * `const` / `let` in `for (…)` bind in the loop; any other declaration in its block.
   * @param {number} keywordPos
   */
  function declarationScope(keywordPos) {
    const parens = innermost(keywordPos);
    if (parens && code[parens.open] === '(' && /(?<![\w$.])for\s*(?:await\s*)?$/.test(code.slice(0, parens.open))) {
      const body = blockAfter(parens.close + 1);
      return { open: parens.open, close: body ? body.close : parens.close };
    }
    return blockOf(keywordPos);
  }

  /**
   * A name in a destructuring pattern of `const` / `let` / `var`, or of parameters.
   * @param {number} pos
   */
  function patternScope(pos) {
    let pattern = innermost(pos);
    if (!pattern || code[pattern.open] === '(') {
      return null;
    }
    for (let outer = innermost(pattern.open); outer && code[outer.open] !== '('; outer = innermost(outer.open)) {
      if (code[outer.open] === '{' && !/[=,:([]\s*$|\.\.\.\s*$/.test(code.slice(0, outer.open))) {
        break; // a block, not a pattern
      }
      pattern = outer;
    }
    const keyword = /(?<![\w$.])(?:const|let|var)\s*$/.exec(code.slice(0, pattern.open));
    if (keyword) {
      return declarationScope(keyword.index);
    }
    return parameterScope(pattern.open);
  }

  /**
   * A name in a parameter list (of a function, method or arrow) or `catch (…)`.
   * @param {number} pos
   */
  function parameterScope(pos) {
    let list = innermost(pos);
    while (list && code[list.open] !== '(') {
      list = innermost(list.open);
    }
    if (!list || NOT_PARAMETERS.test(code.slice(0, list.open))) {
      return null;
    }
    const arrow = /^\s*=>/.exec(code.slice(list.close + 1));
    if (arrow) {
      return arrowScope(list.open, list.close + 1 + arrow[0].length);
    }
    const body = blockAfter(list.close + 1);
    return body ? { open: list.open, close: body.close } : null;
  }
}

/**
 * Where an expression that starts at `from` ends: at a `;` or `,`, a bracket
 * it did not open, or a line break that no operator continues.
 * @param {string} code With comments and strings blanked.
 * @param {number} from
 * @returns {number}
 */
function expressionEnd(code, from) {
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    const char = code[i];
    if ('([{'.includes(char)) {
      depth++;
    } else if (')]}'.includes(char)) {
      if (depth === 0) {
        return i;
      }
      depth--;
    } else if (depth === 0 && (char === ';' || char === ',')) {
      return i;
    } else if (depth === 0 && char === '\n' && code.slice(from, i).trim()) {
      const next = /^\s*(\S)/.exec(code.slice(i));
      if (!next || !/[.?:+\-*/%&|^=<>]/.test(next[1])) {
        return i;
      }
    }
  }
  return code.length;
}

/**
 * The matching bracket pairs of a text whose comments and strings are blanked.
 * Unmatched brackets are dropped.
 * @param {string} code
 * @returns {Array<{ open: number, close: number }>}
 */
function bracketPairs(code) {
  const pairs = [];
  const stack = [];
  const closing = { ')': '(', ']': '[', '}': '{' };
  for (let i = 0; i < code.length; i++) {
    const char = code[i];
    if (char === '(' || char === '[' || char === '{') {
      stack.push(i);
    } else if (char in closing) {
      const index = stack.findLastIndex((open) => code[open] === closing[char]);
      if (index !== -1) {
        pairs.push({ open: stack[index], close: i });
        stack.length = index;
      }
    }
  }
  return pairs;
}

/**
 * @param {ImportStatement[]} statements
 * @param {string} local
 * @returns {{ statement: ImportStatement, binding: ImportBinding } | null}
 */
function findBinding(statements, local) {
  for (const statement of statements) {
    const binding = statement.bindings.find((candidate) => candidate.local === local);
    if (binding) {
      return { statement, binding };
    }
  }
  return null;
}

/**
 * The files a relative specifier may name, in the order Node.js and bundlers
 * try them. Package specifiers (`avenx-core/runtime`) are not followed.
 * @param {string} fromPath The importing file.
 * @param {string} specifier
 * @returns {string[]}
 */
export function moduleCandidates(fromPath, specifier) {
  if (!/^\.{1,2}(\/|$)/.test(specifier)) {
    return [];
  }
  const base = resolve(dirname(fromPath), specifier);
  return [base, `${base}.js`, join(base, 'index.js')];
}

/**
 * Where a module declares an export, for going from an import to it:
 * `export default` for `default`, `export function name` / `class` / `const`
 * / `let` / `var` for a named one.
 * @param {string} source The module.
 * @param {string} imported `default`, `*` or a name.
 * @returns {{ start: number, end: number } | null}
 */
export function exportLocation(source, imported) {
  if (imported === '*') {
    return null;
  }
  const code = blankComments(source);
  if (imported === 'default') {
    const match = /(?<![\w$.])export\s+default\b/.exec(code);
    return match ? { start: match.index, end: match.index + match[0].length } : null;
  }
  const escaped = imported.replace(/\$/g, '\\$'); // an identifier: `$` is its only special character
  const match = new RegExp(
    `(?<![\\w$.])export\\s+(?:async\\s+)?(?:function\\s*\\*?|class|const|let|var)\\s*(${escaped})(?![\\w$])`,
  ).exec(code);
  return match ? { start: match.index + match[0].length - imported.length, end: match.index + match[0].length } : null;
}

/**
 * @typedef {object} ResolvedImport
 * @property {ImportReference} reference What is at the cursor.
 * @property {string | null} path The module the statement imports; null when it is not found.
 * @property {{ uri?: string, text: string } | null} target That module's text.
 * @property {{ name: string, members: BridgeMemberInfo[] } | null} bridge The module, when it is a
 *   bridge and the reference is its default import (or the specifier).
 * @property {BridgeMemberInfo | null} member The bridge member the reference names.
 */

/**
 * What the import-related name at the cursor refers to: in an import
 * statement (a binding or the specifier), or a use of an imported name in an
 * expression or action body of a component or page.
 * @param {object} options
 * @param {import('../documents/document.js').AvenxDocument} options.document
 * @param {import('../regions/model.js').RegionMap | null} options.map Of a component or page; null for a JavaScript module.
 * @param {number} options.offset
 * @param {(path: string) => Promise<{ uri?: string, text: string } | null>} options.open
 *   The open text of a file, else the file on disk; null when there is none.
 * @param {() => Promise<import('../avenx/adapter.js').BridgeParser | null>} options.bridgeParser
 * @returns {Promise<ResolvedImport | null>}
 */
export async function resolveImportAt({ document, map, offset, open, bridgeParser }) {
  const path = uriToPath(document.uri);
  if (path === null) {
    return null;
  }
  const statements = importsOf(document, map);
  if (statements.length === 0) {
    return null;
  }
  let reference = importAt(statements, offset);
  if (!reference && map) {
    const hit = map.at(offset);
    if (hit?.type === 'expression' || hit?.type === 'actionBody') {
      reference = importReferenceAt(document.text, hit.start, offset, statements);
    }
  } else if (!reference) {
    reference = moduleReferenceAt(document.text, offset, statements);
  }
  if (!reference) {
    return null;
  }

  const parser = await bridgeParser();
  const bridgePath = parser ? safe(() => parser.resolveBridgeSpecifier(path, reference.statement.specifier)) : null;
  let target = null;
  let targetPath = null;
  for (const candidate of bridgePath ? [bridgePath] : moduleCandidates(path, reference.statement.specifier)) {
    target = await open(candidate);
    if (target) {
      targetPath = candidate;
      break;
    }
  }
  // Only the default import of a bridge module is the bridge instance.
  const isInstance = !reference.binding || reference.binding.imported === 'default';
  const bridge = target && bridgePath && isInstance ? analyzeBridge(parser, targetPath, target.text) : null;
  const member = bridge && reference.member ? (bridge.members.find((m) => m.name === reference.member) ?? null) : null;
  return { reference, path: targetPath, target, bridge, member };
}

/**
 * @typedef {object} BridgeMemberInfo
 * @property {string} name The member's name.
 * @property {'state' | 'getter' | 'action' | 'property'} kind What declares it.
 * @property {number} start Offset of the name in the bridge source.
 * @property {number} end Past it.
 * @property {string | null} value The initial value of a state key, as written.
 * @property {string | null} params The parameters of an action, as written.
 * @property {{ type?: string, description?: string } | null} jsdoc The comment right before the member.
 */

/**
 * A bridge module, as the compiler reads it.
 * @param {import('../avenx/adapter.js').BridgeParser} parser
 * @param {string} path
 * @param {string} source
 * @returns {{ name: string, members: BridgeMemberInfo[] } | null} Null when the module is not a bridge.
 */
export function analyzeBridge(parser, path, source) {
  let descriptor;
  try {
    descriptor = parser.analyzeBridge(path, source);
  } catch {
    return null;
  }
  if (!descriptor || !Array.isArray(descriptor.members)) {
    return null;
  }
  const code = blankComments(source);
  const members = descriptor.members
    .filter((member) => typeof member?.name === 'string' && Number.isInteger(member.valueStart))
    .filter((member) => member.name !== 'setup')
    .map((member) => {
      const start = keyStart(code, member.name, member.valueStart);
      return {
        name: member.name,
        kind: member.kind,
        start,
        end: start + member.name.length,
        value: member.kind === 'state' ? memberValue(source, start + member.name.length) : null,
        params:
          member.kind === 'action' && member.body ? safe(() => parser.memberParams(source, member.body.start)) : null,
        jsdoc: jsDocBefore(source, start),
      };
    });
  return { name: descriptor.name, members };
}

/**
 * Where a member's name is written as a key. avenx-core finds it with
 * `indexOf` in the entry's source, comments included, so a comment before the
 * member that mentions the name (`/** The items. *\/ items: []`) moves it into
 * the comment; the key is the next occurrence outside comments that a `:` or
 * `(` follows.
 * @param {string} code The bridge source with comments blanked.
 * @param {string} name
 * @param {number} from avenx-core's `valueStart`.
 * @returns {number}
 */
function keyStart(code, name, from) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const key = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])['"]?\\s*[:(]`, 'g');
  key.lastIndex = from;
  return key.exec(code)?.index ?? from;
}

/**
 * @template T
 * @param {() => T} read
 * @returns {T | null}
 */
function safe(read) {
  try {
    return read() ?? null;
  } catch {
    return null;
  }
}

/**
 * The value of an object-literal entry: after the `:` that follows its name,
 * up to the `,` or `}` that ends it.
 * @param {string} source
 * @param {number} afterName
 * @returns {string | null}
 */
function memberValue(source, afterName) {
  const code = blankComments(source);
  const colon = /^\s*['"]?\s*:/.exec(code.slice(afterName));
  if (!colon) {
    return null;
  }
  const start = afterName + colon[0].length;
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    const char = code[i];
    if (char === '"' || char === "'" || char === '`') {
      let j = i + 1;
      while (j < code.length && code[j] !== char) j += code[j] === '\\' ? 2 : 1;
      i = j;
    } else if ('([{'.includes(char)) {
      depth++;
    } else if (')]}'.includes(char)) {
      if (depth === 0) {
        return source.slice(start, i).trim() || null;
      }
      depth--;
    } else if (char === ',' && depth === 0) {
      return source.slice(start, i).trim() || null;
    }
  }
  return null;
}

/**
 * The JSDoc comment right before a member (`get`, `async` and `*` in between
 * allowed): its `@type` and its description without tags.
 * @param {string} source
 * @param {number} nameStart
 * @returns {{ type?: string, description?: string } | null}
 */
export function jsDocBefore(source, nameStart) {
  const comment = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*(?:(?:get|async)\s+|\*\s*)*['"]?$/.exec(
    source.slice(0, nameStart),
  );
  if (!comment) {
    return null;
  }
  const body = comment[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*?\s?/, ''))
    .join('\n');
  const type = /@type\s*\{([^}]*)\}/.exec(body)?.[1].trim();
  const description = body
    .replace(/@type\s*\{[^}]*\}/, '')
    .split('\n')
    .filter((line) => !/^\s*@/.test(line))
    .join('\n')
    .trim();
  return type || description ? { ...(type ? { type } : {}), ...(description ? { description } : {}) } : null;
}
