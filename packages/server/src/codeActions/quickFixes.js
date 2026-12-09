/**
 * Quick fixes for the diagnostics of a component, page or stylesheet. Each
 * fix reads what it needs from the diagnostic (its code, message and `data`)
 * and from the document, never from a cached check, so it works on what the
 * client shows.
 */
import { basename } from 'node:path';
import { CodeActionKind } from 'vscode-languageserver/node';
import { applyEdits, modify } from 'jsonc-parser';
import { companionCssPath } from '../completion/components.js';
import { declaredBlocks } from '../diagnostics/place.js';
import { TAG_NAMING_CODE } from '../diagnostics/lint.js';
import { scanIdentifiers } from '../navigation/symbols.js';
import { pathToUri, uriToPath } from '../project/paths.js';
import { declaredDefs, defUses, styleBodies } from '../styles/defs.js';
import { attributeInsertion, declarationSlot, indentOf, lineStartOf, withLine } from './markup.js';
import { WorkspaceEditBuilder } from './workspaceEdit.js';

/** The codes this module fixes (besides disabling any `AVX_W…`). */
export const CODES = Object.freeze({
  unknownStyleBlock: 'AVX_W49',
  unresolvedDef: 'AVX_W58',
  undeclaredReference: 'AVX_W03',
  multipleStateTags: 'AVX_W28',
  imageAlt: 'AVX_W65',
  positiveTabindex: 'AVX_W70',
  unknownRole: 'AVX_W72',
  unknownAriaAttribute: 'AVX_W73',
  tagNaming: TAG_NAMING_CODE,
});

/** Warnings `avenx.config.json` can turn off: every `AVX_W…`. */
const CONFIGURABLE = /^AVX_W\d+$/;

/**
 * @typedef {object} FixContext
 * @property {import('../documents/document.js').AvenxDocument} document The document the action is for.
 * @property {import('../regions/model.js').RegionMap} map Its regions.
 * @property {import('../project/project.js').Project | undefined} project Its project, if any.
 * @property {import('../documents/store.js').DocumentStore} documents Reads other files (open or on disk).
 * @property {import('./workspaceEdit.js').EditSupport} support What the client can apply.
 */

/**
 * The quick fixes for the diagnostics of a request.
 * @param {FixContext} context
 * @param {import('vscode-languageserver/node').Diagnostic[]} diagnostics
 * @returns {Promise<import('vscode-languageserver/node').CodeAction[]>}
 */
export async function quickFixes(context, diagnostics) {
  const actions = [];
  for (const diagnostic of diagnostics) {
    if (diagnostic.source !== undefined && diagnostic.source !== 'avenx') {
      continue;
    }
    const fixes = await fixesFor(context, diagnostic);
    for (const fix of fixes) {
      actions.push({ ...fix, kind: CodeActionKind.QuickFix, diagnostics: [diagnostic] });
    }
    const disable = await disableWarning(context, diagnostic);
    if (disable) {
      actions.push({ ...disable, kind: CodeActionKind.QuickFix, diagnostics: [diagnostic] });
    }
  }
  return actions;
}

/**
 * @param {FixContext} context
 * @param {import('vscode-languageserver/node').Diagnostic} diagnostic
 * @returns {Promise<Array<{ title: string, edit: object, isPreferred?: boolean }>>}
 */
async function fixesFor(context, diagnostic) {
  const isTemplate = context.document.kind === 'component' || context.document.kind === 'page';
  const isStylesheet = context.document.kind === 'componentCss' || context.document.kind === 'pageCss';
  if (isStylesheet && diagnostic.code === CODES.unresolvedDef) {
    return defFixes(context, diagnostic);
  }
  if (!isTemplate) {
    return [];
  }
  switch (diagnostic.code) {
    case CODES.unknownStyleBlock:
      return listOf(await createStyleBlock(context, diagnostic));
    case CODES.tagNaming:
      return listOf(renameTag(context, diagnostic));
    case CODES.undeclaredReference:
      return listOf(declareName(context, diagnostic));
    case CODES.multipleStateTags:
      return listOf(mergeStates(context));
    case CODES.imageAlt:
    case CODES.positiveTabindex:
    case CODES.unknownRole:
    case CODES.unknownAriaAttribute:
      return listOf(accessibilityRemedy(context, diagnostic));
    default:
      return [];
  }
}

const listOf = (fix) => (fix ? [fix] : []);

// ---- AVX_W58: an @def token no stylesheet declares ----

/**
 * `Unresolved @def variable "@brnad" in stylesheet "…". Did you mean "@brand"?`: the
 * suggestion, if any, and a declaration of the token in this stylesheet's `<@global>`.
 * @param {FixContext} context
 * @param {import('vscode-languageserver/node').Diagnostic} diagnostic
 * @returns {Array<{ title: string, edit: object, isPreferred?: boolean }>}
 */
function defFixes({ document, map, support }, diagnostic) {
  const name = /"@([\w-]+)"/.exec(diagnostic.message)?.[1];
  if (!name) {
    return [];
  }
  const { text } = document;
  const fixes = [];
  const suggestion = /Did you mean "@([\w-]+)"\?/.exec(diagnostic.message)?.[1];
  const uses = defUses(text, styleBodies(map)).filter((use) => use.name === name);
  // avenx-core may count lines in the substituted CSS: prefer a use on the reported line.
  const use =
    uses.find((candidate) => document.positionAt(candidate.at).line === diagnostic.range.start.line) ?? uses[0];
  if (suggestion && suggestion !== name && use) {
    const edit = new WorkspaceEditBuilder(support);
    edit.replace(document, use.start, use.end, suggestion);
    fixes.push({ title: `Replace @${name} with @${suggestion}`, edit: edit.build(), isPreferred: true });
  }
  if (!declaredDefs(text).some((def) => def.name === name)) {
    fixes.push({ title: `Declare @${name} in <@global>`, edit: declareDef(document, name, support) });
  }
  return fixes;
}

/**
 * Adds `@def name initial;` to the stylesheet's first `<@global>`, creating
 * the section at the top when there is none. A value is required (avenx-core
 * skips `@def name;`); `initial` is valid wherever the token is used.
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {string} name
 * @param {import('./workspaceEdit.js').EditSupport} support
 */
function declareDef(document, name, support) {
  const { text } = document;
  const edit = new WorkspaceEditBuilder(support);
  const line = `@def ${name} initial;`;
  const section = /<@global>([\s\S]*?)<\/ ?@global>/i.exec(text);
  if (section) {
    const close = section.index + section[0].lastIndexOf('<');
    const defs = declaredDefs(text);
    const indent = defs.length ? indentOf(text, defs.at(-1).start) : '  ';
    const at = lineStartOf(text, close);
    if (text.slice(at, close).trim() === '') {
      edit.insert(document, at, `${indent}${line}\n`);
    } else {
      edit.insert(document, close, `\n${indent}${line}\n`);
    }
  } else {
    edit.insert(document, 0, `<@global>\n  ${line}\n</@global>\n\n`);
  }
  return edit.build();
}

// ---- AVX_W49: a style block the stylesheet lacks ----

/**
 * @param {FixContext} context
 * @param {import('vscode-languageserver/node').Diagnostic} diagnostic
 */
async function createStyleBlock({ document, documents, support }, diagnostic) {
  const name = /Style block "([\w-]+)"/.exec(diagnostic.message)?.[1];
  const path = uriToPath(document.uri);
  const cssPath = path && companionCssPath(path);
  if (!name || !cssPath) {
    return null;
  }
  const uri = pathToUri(cssPath);
  const stylesheet = await documents.read(uri);
  const edit = new WorkspaceEditBuilder(support);
  if (stylesheet) {
    const { text } = stylesheet;
    if (declaredBlocks(text).has(name)) {
      return null; // declared meanwhile
    }
    const closes = [...text.matchAll(/<\/\s*@css\s*>/g)];
    if (closes.length) {
      const close = closes.at(-1).index;
      const first = [...declaredBlocks(text).values()][0];
      const indent = first ? indentOf(text, first.start) : '  ';
      const at = lineStartOf(text, close);
      const separator = text.slice(at, close).trim() === '' ? '' : '\n';
      edit.insert(stylesheet, text.slice(at, close).trim() === '' ? at : close, `${separator}${block(name, indent)}`);
    } else {
      const lead = text.length === 0 ? '' : text.endsWith('\n') ? '\n' : '\n\n';
      edit.insert(stylesheet, text.length, `${lead}<@css>\n${block(name, '  ')}</@css>\n`);
    }
  } else if (support.createFiles) {
    edit.create(uri, `<@css>\n${block(name, '  ')}</@css>\n`);
  } else {
    return null;
  }
  return { title: `Create block ${name} in ${basename(cssPath)}`, edit: edit.build(), isPreferred: true };
}

/**
 * A new block. avenx-core drops a block without declarations (and reports
 * AVX_W49 again), so it gets a custom property, which styles nothing.
 * @param {string} name
 * @param {string} indent
 * @returns {string} The block, with its line break.
 */
const block = (name, indent) => `${indent}${name} {\n${indent}${indent || '  '}--${name}: initial;\n${indent}}\n`;

// ---- component-tag-naming: a component tag in the wrong casing ----

/**
 * @param {FixContext} context
 * @param {import('vscode-languageserver/node').Diagnostic} diagnostic
 */
function renameTag({ document, map, support }, diagnostic) {
  const fromMessage = /<([^>\s]+)> must use PascalCase: <([^>\s]+)>/.exec(diagnostic.message);
  const tagName = diagnostic.data?.tagName ?? fromMessage?.[1];
  const expected = diagnostic.data?.expectedName ?? fromMessage?.[2];
  if (!tagName || !expected) {
    return null;
  }
  const offset = document.offsetAt(diagnostic.range.start);
  const element = map.elements.find(
    (candidate) => candidate.name === tagName && candidate.start <= offset && offset < candidate.openEnd,
  );
  if (!element) {
    return null;
  }
  const edit = new WorkspaceEditBuilder(support).replace(
    document,
    element.start + 1,
    element.start + 1 + tagName.length,
    expected,
  );
  const close = closingTagName(map.text, element);
  if (close !== -1) {
    edit.replace(document, close, close + tagName.length, expected);
  }
  return { title: `Rename to <${expected}>`, edit: edit.build(), isPreferred: true };
}

/**
 * Where the name of an element's closing tag starts, or -1.
 * @param {string} text
 * @param {import('../regions/model.js').Element} element
 * @returns {number}
 */
export function closingTagName(text, element) {
  if (element.end <= element.openEnd) {
    return -1;
  }
  const at = text.lastIndexOf(`</${element.name}`, element.end);
  return at >= element.openEnd ? at + 2 : -1;
}

// ---- AVX_W03: an undeclared name ----

/**
 * A called name (`save()`, or a bare `@click="save"`) becomes an action,
 * anything else a state key.
 * @param {FixContext} context
 * @param {import('vscode-languageserver/node').Diagnostic} diagnostic
 */
function declareName({ document, map, support }, diagnostic) {
  const name = /Undeclared variable or method "([\w$]+)"/.exec(diagnostic.message)?.[1];
  if (!name) {
    return null;
  }
  const edit = new WorkspaceEditBuilder(support);
  if (isCalled(map, name)) {
    const slot = declarationSlot(map, ['action']);
    edit.insert(document, slot.offset, `${slot.before}\n<action name="${name}">\n</action>${slot.after}`);
    return { title: `Create <action name="${name}">`, edit: edit.build(), isPreferred: true };
  }
  const state = firstState(map);
  if (state) {
    const { offset, text } = attributeInsertion(map.text, state, [`${name}=""`]);
    edit.insert(document, offset, text);
  } else {
    const slot = declarationSlot(map, []);
    edit.insert(document, 0, slot.offset === 0 ? `<state ${name}="" />\n\n` : `<state ${name}="" />\n`);
  }
  return { title: `Add ${name} to <state>`, edit: edit.build(), isPreferred: true };
}

/**
 * @param {import('../regions/model.js').RegionMap} map
 * @param {string} name
 * @returns {boolean} Whether the template calls `name` or names it as an event handler.
 */
function isCalled(map, name) {
  const { text } = map;
  return map.regions.some((region) =>
    region.children.some((child) => {
      if (child.type !== 'expression') {
        return false;
      }
      if (child.kind === 'event' && text.slice(child.start, child.end).trim() === name) {
        return true;
      }
      return scanIdentifiers(text, child.start, child.end).some(
        (token) => token.name === name && /^\s*\(/.test(text.slice(token.end, child.end)),
      );
    }),
  );
}

/**
 * @param {import('../regions/model.js').RegionMap} map
 * @returns {import('../regions/model.js').Element | null}
 */
function firstState(map) {
  return states(map)[0] ?? null;
}

/**
 * @param {import('../regions/model.js').RegionMap} map
 * @returns {import('../regions/model.js').Element[]}
 */
function states(map) {
  return map.regions
    .filter((region) => region.type === 'declaration' && region.kind === 'state' && region.element)
    .map((region) => region.element);
}

// ---- AVX_W28: a second <state> ----

/**
 * Moves the keys of every later `<state>` into the first (a key the first
 * already has keeps the first's value) and removes the later tags.
 * @param {FixContext} context
 */
function mergeStates({ document, map, support }) {
  const [first, ...later] = states(map);
  if (!first || later.length === 0) {
    return null;
  }
  const { text } = map;
  const names = new Set(first.attributes.map((attribute) => attribute.name));
  const moved = [];
  for (const element of later) {
    for (const attribute of element.attributes) {
      if (!names.has(attribute.name)) {
        names.add(attribute.name);
        moved.push(text.slice(attribute.start, attribute.end));
      }
    }
  }
  const edit = new WorkspaceEditBuilder(support);
  if (moved.length) {
    const { offset, text: added } = attributeInsertion(text, first, moved);
    edit.insert(document, offset, added);
  }
  for (const element of later) {
    // `<state …></state>`: the element ends at its open tag.
    const close = /^\s*<\/state\s*>/i.exec(text.slice(element.end))?.[0].length ?? 0;
    const [start, end] = withLine(text, element.start, element.end + close);
    edit.replace(document, start, end, '');
  }
  return { title: 'Merge into first <state>', edit: edit.build(), isPreferred: true };
}

// ---- accessibility, where the remedy is mechanical ----

/**
 * AVX_W65 adds `alt=""`, AVX_W70 sets `tabindex="0"`, AVX_W72 and AVX_W73
 * take the role or attribute the message suggests.
 * @param {FixContext} context
 * @param {import('vscode-languageserver/node').Diagnostic} diagnostic
 */
function accessibilityRemedy({ document, map, support }, diagnostic) {
  const offset = document.offsetAt(diagnostic.range.start);
  const element = map.elements.find((candidate) => candidate.start <= offset && offset < candidate.openEnd);
  if (!element) {
    return null;
  }
  const { text } = map;
  const attribute = (name) => element.attributes.find((candidate) => candidate.name.toLowerCase() === name);
  const suggestion = /Did you mean "([^"]+)"\?/.exec(diagnostic.message)?.[1];
  const edit = new WorkspaceEditBuilder(support);

  switch (diagnostic.code) {
    case CODES.imageAlt: {
      if (element.name.toLowerCase() !== 'img' || attribute('alt')) {
        return null;
      }
      const { offset: at, text: added } = attributeInsertion(text, element, ['alt=""']);
      edit.insert(document, at, added);
      return { title: 'Add alt="" (decorative image)', edit: edit.build() };
    }
    case CODES.positiveTabindex: {
      const tabindex = attribute('tabindex');
      if (!tabindex || tabindex.valueStart === -1) {
        return null;
      }
      edit.replace(document, tabindex.valueStart, tabindex.valueEnd, '0');
      return { title: 'Set tabindex="0"', edit: edit.build(), isPreferred: true };
    }
    case CODES.unknownRole: {
      const role = attribute('role');
      const wrong = /Unknown ARIA role "([^"]*)"/.exec(diagnostic.message)?.[1];
      if (!role || role.valueStart === -1 || !suggestion || !wrong) {
        return null;
      }
      const value = text.slice(role.valueStart, role.valueEnd);
      const at = value.search(new RegExp(`(?<!\\S)${escape(wrong)}(?!\\S)`));
      if (at === -1) {
        return null;
      }
      edit.replace(document, role.valueStart + at, role.valueStart + at + wrong.length, suggestion);
      return { title: `Change role to "${suggestion}"`, edit: edit.build(), isPreferred: true };
    }
    case CODES.unknownAriaAttribute: {
      const wrong = /Unknown ARIA attribute "([^"]+)"/.exec(diagnostic.message)?.[1];
      const target = wrong && element.attributes.find((candidate) => candidate.name === wrong);
      if (!target || !suggestion) {
        return null;
      }
      edit.replace(document, target.start, target.nameEnd, suggestion);
      return { title: `Rename to ${suggestion}`, edit: edit.build(), isPreferred: true };
    }
    default:
      return null;
  }
}

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- any AVX_W…: turn it off in avenx.config.json ----

/**
 * @param {FixContext} context
 * @param {import('vscode-languageserver/node').Diagnostic} diagnostic
 */
async function disableWarning({ project, documents, support }, diagnostic) {
  const code = typeof diagnostic.code === 'string' ? diagnostic.code : '';
  if (!project || !CONFIGURABLE.test(code)) {
    return null;
  }
  const config = await documents.read(project.configUri);
  if (!config) {
    return null;
  }
  const { text } = config;
  const indent = /\n([ \t]+)\S/.exec(text)?.[1] ?? '  ';
  const changes = modify(text.trim() === '' ? '{}' : text, ['warnings', code], 'off', {
    formattingOptions: { insertSpaces: !indent.includes('\t'), tabSize: indent.includes('\t') ? 1 : indent.length },
  });
  if (changes.length === 0) {
    return null;
  }
  const edit = new WorkspaceEditBuilder(support);
  if (text.trim() === '') {
    edit.replace(config, 0, text.length, `${applyEdits('{}', changes)}\n`);
  } else {
    // Applied back to front, as jsonc-parser orders them.
    for (const change of changes) {
      edit.replace(config, change.offset, change.offset + change.length, change.content);
    }
  }
  return { title: `Disable ${code} in ${basename(project.configPath)}`, edit: edit.build() };
}
