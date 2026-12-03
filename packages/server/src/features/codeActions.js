import { CodeActionKind, CodeActionRequest } from 'vscode-languageserver/node';
import { quickFixes } from '../codeActions/quickFixes.js';
import { refactorings } from '../codeActions/refactors.js';
import { EditSupport } from '../codeActions/workspaceEdit.js';

const KINDS = [CodeActionKind.QuickFix, CodeActionKind.RefactorExtract];

/**
 * @param {string} kind
 * @param {string[] | undefined} only The kinds the client asks for.
 * @returns {boolean}
 */
export function wanted(kind, only) {
  return !only?.length || only.some((prefix) => kind === prefix || kind.startsWith(`${prefix}.`));
}

/**
 * Code actions: quick fixes for the Avenx diagnostics, and the extract
 * refactorings (into a `<computed>`, into a new component).
 * @type {import('./index.js').Feature}
 */
export const codeActionsFeature = {
  name: 'codeActions',

  capabilities: () => ({ codeActionProvider: { codeActionKinds: KINDS } }),

  register({ documents, projects, regions, cores, clientCapabilities, onRequest }) {
    const support = new EditSupport(clientCapabilities);

    onRequest(CodeActionRequest.type, async ({ textDocument, range, context }) => {
      const document = documents.get(textDocument.uri);
      if (!document) {
        return null;
      }
      const project = projects.projectFor(document.uri);
      const map = await regions.regionsOf(document);
      const base = { document, map, project, documents, support };
      const actions = [];
      if (wanted(CodeActionKind.QuickFix, context.only)) {
        actions.push(...(await quickFixes(base, context.diagnostics ?? [])));
      }
      if (wanted(CodeActionKind.RefactorExtract, context.only)) {
        const core = project?.core ?? (await cores.bundled());
        const { lifecycleHooks } = await core.languageMetadata();
        actions.push(...(await refactorings({ ...base, lifecycleHooks }, range)));
      }
      return actions;
    });
  },
};
