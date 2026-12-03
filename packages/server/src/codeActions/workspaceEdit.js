/**
 * Builds the workspace edit of a code action: text edits in several files,
 * and new files where the client can create them.
 */

/** What the client can apply. */
export class EditSupport {
  /** @param {import('vscode-languageserver/node').ClientCapabilities} clientCapabilities */
  constructor(clientCapabilities) {
    const workspaceEdit = clientCapabilities.workspace?.workspaceEdit;
    /** Versioned edits and file operations (`documentChanges`). */
    this.documentChanges = Boolean(workspaceEdit?.documentChanges);
    /** New files, as part of an edit. */
    this.createFiles = this.documentChanges && Boolean(workspaceEdit?.resourceOperations?.includes('create'));
  }
}

/** Collects the edits of one code action. */
export class WorkspaceEditBuilder {
  /** @param {EditSupport} support */
  constructor(support) {
    this._support = support;
    /** @type {Map<string, { document: import('../documents/document.js').AvenxDocument, edits: import('vscode-languageserver/node').TextEdit[] }>} */
    this._edits = new Map();
    /** @type {Array<{ uri: string, text: string }>} */
    this._created = [];
  }

  /**
   * Replaces `[start, end)` of a document.
   * @param {import('../documents/document.js').AvenxDocument} document
   * @param {number} start
   * @param {number} end
   * @param {string} newText
   * @returns {this}
   */
  replace(document, start, end, newText) {
    if (!this._edits.has(document.uri)) {
      this._edits.set(document.uri, { document, edits: [] });
    }
    this._edits.get(document.uri).edits.push({ range: document.rangeAt(start, end), newText });
    return this;
  }

  /**
   * @param {import('../documents/document.js').AvenxDocument} document
   * @param {number} offset
   * @param {string} text
   * @returns {this}
   */
  insert(document, offset, text) {
    return this.replace(document, offset, offset, text);
  }

  /**
   * Creates a file with `text` (it must not exist). Only where
   * {@link EditSupport.createFiles}.
   * @param {string} uri
   * @param {string} text
   * @returns {this}
   */
  create(uri, text) {
    this._created.push({ uri, text });
    return this;
  }

  /** @returns {import('vscode-languageserver/node').WorkspaceEdit} */
  build() {
    if (!this._support.documentChanges) {
      return { changes: Object.fromEntries([...this._edits].map(([uri, { edits }]) => [uri, edits])) };
    }
    const start = { line: 0, character: 0 };
    return {
      documentChanges: [
        ...this._created.flatMap(({ uri, text }) => [
          // Fails, rather than prepends, if the file appeared meanwhile.
          { kind: 'create', uri },
          { textDocument: { uri, version: null }, edits: [{ range: { start, end: start }, newText: text }] },
        ]),
        ...[...this._edits].map(([uri, { document, edits }]) => ({
          textDocument: { uri, version: document.version ?? null },
          edits,
        })),
      ],
    };
  }
}
