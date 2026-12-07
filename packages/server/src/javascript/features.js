/**
 * JavaScript completion, hover and signature help in action and resource
 * bodies and template expressions (#37, follow-up 4 of the JavaScript spike
 * #20), answered by the project's TypeScript service (`service.js`).
 *
 * Each function maps the cursor into the component's generated file, asks
 * TypeScript and maps what comes back to the component. A result whose range
 * does not map back into the region the cursor is in is dropped, and so is
 * what avenx-core would refuse there (see {@link filterEntries}).
 *
 * Nothing here waits for TypeScript to load: the features ask
 * `JavaScriptRegistry#readyServiceFor`, which answers null while it loads, and
 * then answer with the Avenx results alone.
 */
import { CompletionItemKind, CompletionItemTag, InsertTextFormat, MarkupKind } from 'vscode-languageserver/node';
import { dirname } from 'node:path';
import { computeLineStarts, positionAt } from '../documents/positions.js';
import { pathToUri } from '../project/paths.js';
import { compilerOptions, VIRTUAL_SUFFIX } from './service.js';

/**
 * @param {string} path
 * @returns {string} The path with forward slashes, as TypeScript writes them.
 */
const slashes = (path) => path.replace(/\\/g, '/');
import { FRAME_PREFIX } from './virtualFile.js';

/** Regions whose text is JavaScript: action and resource bodies and template expressions. */
export const JAVASCRIPT_REGIONS = new Set(['actionBody', 'expression']);

/** Marks a completion item as TypeScript's, for `completionItem/resolve`. */
export const JAVASCRIPT_ITEM = 'avenx.javascript';

/**
 * Keywords that start an expression. The expression language has no
 * statements, so these are the only keywords offered in template expressions
 * (no `if`, `const`, `return`, … and no `await`).
 */
const EXPRESSION_KEYWORDS = new Set(['true', 'false', 'null', 'typeof', 'instanceof', 'in', 'new', 'void', 'this']);

/** Names the generated file's frame introduces that the component does not have. */
const FRAME_NAMES = new Set(['arguments']);

/** TypeScript's sort text of globals and keywords (`z15` when deprecated). */
const GLOBAL_SORT_TEXT = /^z?15$/;

/** @type {Record<string, CompletionItemKind>} TypeScript's `ScriptElementKind` → LSP. */
const ITEM_KINDS = {
  keyword: CompletionItemKind.Keyword,
  'primitive type': CompletionItemKind.Keyword,
  script: CompletionItemKind.File,
  module: CompletionItemKind.Module,
  'external module name': CompletionItemKind.Module,
  class: CompletionItemKind.Class,
  'local class': CompletionItemKind.Class,
  interface: CompletionItemKind.Interface,
  type: CompletionItemKind.Interface,
  enum: CompletionItemKind.Enum,
  'enum member': CompletionItemKind.EnumMember,
  var: CompletionItemKind.Variable,
  'local var': CompletionItemKind.Variable,
  let: CompletionItemKind.Variable,
  const: CompletionItemKind.Constant,
  parameter: CompletionItemKind.Variable,
  alias: CompletionItemKind.Variable,
  function: CompletionItemKind.Function,
  'local function': CompletionItemKind.Function,
  method: CompletionItemKind.Method,
  getter: CompletionItemKind.Property,
  setter: CompletionItemKind.Property,
  property: CompletionItemKind.Property,
  accessor: CompletionItemKind.Property,
  constructor: CompletionItemKind.Constructor,
  string: CompletionItemKind.Text,
  directory: CompletionItemKind.Folder,
};

/**
 * @typedef {object} JavaScriptContext What every request here needs.
 * @property {import('./service.js').JavaScriptService} service The project's service, ready.
 * @property {import('../documents/document.js').AvenxDocument} document The component, as the request saw it.
 * @property {number} offset The cursor.
 * @property {import('../regions/model.js').RegionHit} hit The region at the cursor: an action body or expression.
 * @property {{ isCancellationRequested: boolean }} [token] The LSP cancellation token.
 */

/**
 * @typedef {object} CompletionOptions
 * @property {import('./globals.js').GlobalRules} rules What avenx-core lets the region name.
 * @property {ReadonlyArray<string>} bareHelpers Allowed in expressions besides the globals.
 * @property {boolean} snippets Whether TypeScript may answer snippets (client support and `avenx.completion.snippets`).
 * @property {string} [triggerCharacter] What the client says triggered the request.
 */

/**
 * The context of a JavaScript request at the cursor, or null when the cursor
 * is not in JavaScript or the project's service is not ready yet (it then
 * starts loading).
 * @param {import('./registry.js').JavaScriptRegistry | undefined} registry `context.javascript`.
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {number} offset
 * @param {import('../regions/model.js').RegionMap} map The document's regions.
 * @param {{ isCancellationRequested: boolean }} [token]
 * @returns {JavaScriptContext | null}
 */
export function javascriptContext(registry, document, offset, map, token) {
  const hit = map.at(offset);
  if (!registry || !hit || !JAVASCRIPT_REGIONS.has(hit.type)) {
    return null;
  }
  const service = registry.readyServiceFor(document.uri);
  return service ? { service, document, offset, hit, token } : null;
}

/**
 * Like {@link javascriptContext}, but waits for the project's service (and
 * TypeScript) to be made: for requests the user makes on purpose, such as go
 * to definition, an answer a moment later beats none.
 * @param {import('./registry.js').JavaScriptRegistry | undefined} registry
 * @param {import('../documents/document.js').AvenxDocument} document
 * @param {number} offset
 * @param {import('../regions/model.js').RegionMap} map
 * @param {{ isCancellationRequested: boolean }} [token]
 * @returns {Promise<JavaScriptContext | null>}
 */
export async function awaitJavaScriptContext(registry, document, offset, map, token) {
  const hit = map.at(offset);
  if (!registry || !hit || !JAVASCRIPT_REGIONS.has(hit.type)) {
    return null;
  }
  const service = await registry.serviceFor(document.uri);
  return service ? { service, document, offset, hit, token } : null;
}

/**
 * Runs `ask` on the generated file at the cursor, when the service still has
 * the text the request saw.
 * @template T
 * @param {JavaScriptContext} context
 * @param {string} name For the log.
 * @param {(ask: import('./service.js').RequestContext & { position: number }) => T} ask
 * @returns {Promise<T | null>}
 */
async function atCursor({ service, document, offset, token }, name, ask) {
  return service.request(document.uri, name, token, (request) => {
    if (request.document.text !== document.text) {
      return null; // changed since; the client asks again
    }
    const position = request.file.toGenerated(offset);
    return position === null ? null : ask({ ...request, position });
  });
}

/**
 * The source range of a generated span, if it lies inside the region at the
 * cursor.
 * @param {import('./virtualFile.js').VirtualFile} file
 * @param {{ start: number, length: number } | undefined} span
 * @param {import('../regions/model.js').RegionHit} hit
 * @returns {{ start: number, end: number } | null}
 */
function sourceSpan(file, span, hit) {
  if (!span) {
    return null;
  }
  const range = file.offsets.toSourceRange(span.start, span.start + span.length);
  return range && range.start >= hit.start && range.end <= hit.end ? range : null;
}

/**
 * Which completion entries avenx-core lets the region at the cursor use:
 * never TypeScript's `warning` entries (every word of the file), the frame's
 * names or `eval` / `Function`; in a template expression, only the globals of
 * `ALLOWED_GLOBALS` and the bare helpers, and only keywords that start an
 * expression.
 * @param {ReadonlyArray<import('typescript').CompletionEntry>} entries
 * @param {object} options
 * @param {boolean} options.expression In a template expression rather than an action body.
 * @param {boolean} options.member After `.`: members, not names in scope.
 * @param {import('./globals.js').GlobalRules} options.rules
 * @param {ReadonlyArray<string>} options.bareHelpers
 * @returns {import('typescript').CompletionEntry[]}
 */
export function filterEntries(entries, { expression, member, rules, bareHelpers }) {
  const helpers = new Set(bareHelpers);
  return entries.filter(({ name, kind, sortText }) => {
    if (kind === 'warning' || name.startsWith(FRAME_PREFIX)) {
      return false;
    }
    if (member) {
      return true;
    }
    if (FRAME_NAMES.has(name) || rules.dynamicCode.has(name)) {
      return false;
    }
    if (!expression) {
      return true;
    }
    if (kind === 'keyword') {
      return EXPRESSION_KEYWORDS.has(name);
    }
    if (GLOBAL_SORT_TEXT.test(sortText)) {
      return (rules.allowed.has(name) || helpers.has(name)) && !rules.restricted.has(name);
    }
    return true;
  });
}

/**
 * TypeScript's completions at the cursor, as LSP items. Their `sortText`
 * places them after the Avenx items, which the caller merges in first.
 * @param {JavaScriptContext} context
 * @param {CompletionOptions} options
 * @returns {Promise<{ items: import('vscode-languageserver/node').CompletionItem[], member: boolean } | null>}
 */
export function completionAt(context, { rules, bareHelpers, snippets, triggerCharacter }) {
  const { document, offset, hit } = context;
  return atCursor(context, 'completion', ({ languageService, fileName, file, position }) => {
    const result = languageService.getCompletionsAtPosition(fileName, position, {
      includeCompletionsWithInsertText: true,
      includeCompletionsWithSnippetText: snippets,
      includeAutomaticOptionalChainCompletions: true,
      includeCompletionsForModuleExports: false,
      triggerCharacter: triggerCharacter === '.' ? '.' : undefined,
    });
    if (!result) {
      return null;
    }
    const member = result.isMemberCompletion;
    const entries = filterEntries(result.entries, {
      expression: hit.type === 'expression',
      member,
      rules,
      bareHelpers,
    });
    const word = /[\w$]*$/.exec(document.text.slice(hit.start, offset))[0];
    const fallback = sourceSpan(file, result.optionalReplacementSpan, hit) ?? {
      start: offset - word.length,
      end: offset,
    };
    const items = [];
    for (const entry of entries) {
      const span = entry.replacementSpan ? sourceSpan(file, entry.replacementSpan, hit) : fallback;
      if (!span) {
        continue; // its edit would land outside the region
      }
      const snippet = Boolean(entry.isSnippet) && snippets;
      items.push({
        label: entry.name,
        kind: ITEM_KINDS[entry.kind] ?? CompletionItemKind.Text,
        sortText: `5${entry.sortText}`,
        ...(entry.insertText && entry.insertText !== entry.name ? { filterText: entry.name } : {}),
        ...(entry.kindModifiers?.includes('deprecated') ? { tags: [CompletionItemTag.Deprecated] } : {}),
        textEdit: { range: document.rangeAt(span.start, span.end), newText: entry.insertText ?? entry.name },
        insertTextFormat: snippet ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
        data: {
          [JAVASCRIPT_ITEM]: {
            uri: document.uri,
            offset,
            name: entry.name,
            ...(entry.source ? { source: entry.source } : {}),
            ...(entry.data ? { data: entry.data } : {}),
          },
        },
      });
    }
    return { items, member };
  });
}

/**
 * Fills in a TypeScript completion item's `detail` (its type) and
 * `documentation` (JSDoc), when the item is asked about.
 * @param {import('./service.js').JavaScriptService} service
 * @param {import('../documents/document.js').AvenxDocument} document The component now.
 * @param {import('vscode-languageserver/node').CompletionItem} item
 * @param {{ isCancellationRequested: boolean }} [token]
 * @returns {Promise<import('vscode-languageserver/node').CompletionItem>} The item, completed where TypeScript knows more.
 */
export async function resolveCompletion(service, document, item, token) {
  const entry = item.data?.[JAVASCRIPT_ITEM];
  if (!entry || entry.uri !== document.uri) {
    return item;
  }
  const resolved = await atCursor(
    { service, document, offset: entry.offset, token },
    'completion details',
    ({ ts, languageService, fileName, position }) => {
      const details = languageService.getCompletionEntryDetails(
        fileName,
        position,
        entry.name,
        {},
        entry.source,
        { includeCompletionsWithInsertText: true },
        entry.data,
      );
      if (!details) {
        return null;
      }
      return {
        detail: withoutFrame(ts.displayPartsToString(details.displayParts)),
        documentation: documentationMarkdown(ts, details.documentation, details.tags),
      };
    },
  );
  if (!resolved) {
    return item;
  }
  return {
    ...item,
    ...(resolved.detail ? { detail: resolved.detail } : {}),
    ...(resolved.documentation ? { documentation: { kind: MarkupKind.Markdown, value: resolved.documentation } } : {}),
  };
}

/**
 * TypeScript's quick info at the cursor: the type of the name there and its
 * JSDoc.
 * @param {JavaScriptContext} context
 * @returns {Promise<{ signature: string, documentation: string, start: number, end: number } | null>}
 *   `signature` is code (`let count: number`), `documentation` Markdown; null
 *   for nothing, or for a name of the generated frame.
 */
export function quickInfoAt(context) {
  return atCursor(context, 'quickInfo', ({ ts, languageService, fileName, file, position }) => {
    const info = languageService.getQuickInfoAtPosition(fileName, position);
    const span = info && sourceSpan(file, info.textSpan, context.hit);
    if (!span) {
      return null;
    }
    const signature = withoutFrame(ts.displayPartsToString(info.displayParts));
    if (!signature || signature.includes(FRAME_PREFIX)) {
      return null;
    }
    return { signature, documentation: documentationMarkdown(ts, info.documentation, info.tags), ...span };
  });
}

/**
 * The quick info as hover Markdown: the signature in a `js` code block, then
 * the documentation.
 * @param {{ signature: string, documentation: string }} info
 * @returns {string}
 */
export function quickInfoMarkdown({ signature, documentation }) {
  return [codeBlock(signature), documentation].filter(Boolean).join('\n\n');
}

/**
 * Signature help inside the parentheses of a call.
 * @param {JavaScriptContext} context
 * @param {{ triggerCharacter?: string, isRetrigger?: boolean }} [trigger]
 * @returns {Promise<import('vscode-languageserver/node').SignatureHelp | null>}
 */
export function signatureHelpAt(context, { triggerCharacter, isRetrigger = false } = {}) {
  return atCursor(context, 'signatureHelp', ({ ts, languageService, fileName, file, position }) => {
    const reason = triggerCharacter
      ? { kind: isRetrigger ? 'retrigger' : 'characterTyped', triggerCharacter }
      : { kind: 'invoked' };
    const help = languageService.getSignatureHelpItems(fileName, position, { triggerReason: reason });
    if (!help || !sourceSpan(file, help.applicableSpan, context.hit)) {
      return null;
    }
    const text = (parts) => ts.displayPartsToString(parts);
    const signatures = help.items.map((item) => {
      let label = text(item.prefixDisplayParts);
      const parameters = item.parameters.map((parameter, index) => {
        if (index > 0) {
          label += text(item.separatorDisplayParts);
        }
        const start = label.length;
        label += text(parameter.displayParts);
        const docs = text(parameter.documentation);
        return { label: [start, label.length], ...(docs ? { documentation: docs } : {}) };
      });
      label += text(item.suffixDisplayParts);
      const docs = documentationMarkdown(ts, item.documentation, item.tags);
      return {
        label,
        parameters,
        ...(docs ? { documentation: { kind: MarkupKind.Markdown, value: docs } } : {}),
      };
    });
    if (signatures.length === 0) {
      return null;
    }
    return {
      signatures,
      activeSignature: help.selectedItemIndex,
      activeParameter: help.argumentIndex,
    };
  });
}

/**
 * Where TypeScript says the name at the cursor is defined (`definition`) or
 * its type is (`typeDefinition`), as LSP locations: real files (modules,
 * `.d.ts` files, packages) as they are; the component's own generated file
 * mapped back to the component, without what only the frame declares. The
 * TypeScript libraries and the ambient file are left out: the user did not
 * write them, and they are not the project's code.
 * @param {JavaScriptContext} context
 * @param {object} options
 * @param {'definition' | 'typeDefinition'} options.kind
 * @param {'utf-16' | 'utf-8'} options.encoding The negotiated position encoding.
 * @returns {Promise<import('vscode-languageserver/node').Location[] | null>}
 */
export function definitionAt(context, { kind, encoding }) {
  const { document, service } = context;
  return atCursor(context, kind, ({ ts, languageService, fileName, file, position }) => {
    const found =
      kind === 'typeDefinition'
        ? languageService.getTypeDefinitionAtPosition(fileName, position)
        : languageService.getDefinitionAtPosition(fileName, position);
    const program = languageService.getProgram();
    const libDir = slashes(dirname(ts.getDefaultLibFilePath(compilerOptions(ts))));
    const locations = [];
    for (const definition of found ?? []) {
      const name = slashes(definition.fileName);
      const { start, length } = definition.textSpan;
      if (name === fileName) {
        const range = file.offsets.toSourceRange(start, start + length);
        if (range && !document.text.slice(range.start, range.end).startsWith(FRAME_PREFIX)) {
          locations.push({ uri: document.uri, range: document.rangeAt(range.start, range.end) });
        }
        continue;
      }
      const source = program?.getSourceFile(definition.fileName);
      if (
        !source ||
        name === service.ambientFileName ||
        name.endsWith(VIRTUAL_SUFFIX) ||
        name.startsWith(`${libDir}/`) ||
        program.isSourceFileDefaultLibrary(source)
      ) {
        continue; // a TypeScript library, the ambient file, another component's generated file
      }
      const lines = computeLineStarts(source.text);
      locations.push({
        uri: pathToUri(definition.fileName),
        range: {
          start: positionAt(source.text, lines, start, encoding),
          end: positionAt(source.text, lines, start + length, encoding),
        },
      });
    }
    return locations.length ? locations : null;
  });
}

/**
 * A signature without the `this` parameter the frame gives actions
 * (`load(this: __ax_Component, event: any)` → `load(event: any)`).
 * @param {string} signature
 * @returns {string}
 */
export function withoutFrame(signature) {
  return signature.replace(new RegExp(`this: ${FRAME_PREFIX}Component(?:, )?`, 'g'), '');
}

/**
 * JSDoc as Markdown: the text, then `@param`, `@returns`, … one per line.
 * @param {typeof import('typescript')} ts
 * @param {ReadonlyArray<import('typescript').SymbolDisplayPart> | undefined} documentation
 * @param {ReadonlyArray<import('typescript').JSDocTagInfo> | undefined} tags
 * @returns {string}
 */
function documentationMarkdown(ts, documentation, tags) {
  const text = documentation ? ts.displayPartsToString(documentation) : '';
  const tagLines = (tags ?? []).map(({ name, text: parts }) => {
    const body = parts ? ts.displayPartsToString(parts) : '';
    return `*@${name}*${body ? ` — ${body.replace(/\n/g, ' ')}` : ''}`;
  });
  return [text, tagLines.join('  \n')].filter(Boolean).join('\n\n');
}

/**
 * @param {string} code
 * @returns {string} A Markdown `js` code block.
 */
function codeBlock(code) {
  const fence = code.includes('```') ? '````' : '```';
  return `${fence}js\n${code}\n${fence}`;
}
