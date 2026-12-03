import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DidChangeTextDocumentNotification,
  DidChangeWatchedFilesNotification,
  FileChangeType,
} from 'vscode-languageserver/node';
import { AvenxDocument } from '../../src/documents/document.js';

/**
 * Applies text edits (non-overlapping, in any order) to a text.
 * @param {string} text
 * @param {Array<{ range: object, newText: string }>} edits
 * @returns {string}
 */
export function applyTextEdits(text, edits) {
  const document = new AvenxDocument({ uri: 'file:///x', text, version: 1 });
  return edits
    .map((edit) => ({ start: document.offsetAt(edit.range.start), end: document.offsetAt(edit.range.end), edit }))
    .sort((a, b) => b.start - a.start || b.end - a.end)
    .reduce((result, { start, end, edit }) => result.slice(0, start) + edit.newText + result.slice(end), text);
}

/**
 * Applies a workspace edit as an editor would: open documents change in the
 * editor (`didChange`), other files on disk (`didChangeWatchedFiles`).
 * @param {object} session From `startInProcess`.
 * @param {Map<string, { text: string, version: number }>} open Open documents by URI; updated.
 * @param {import('vscode-languageserver/node').WorkspaceEdit} edit
 * @returns {Promise<Map<string, string>>} The new text of each file touched, by URI.
 */
export async function applyWorkspaceEdit(session, open, edit) {
  const texts = new Map();
  const created = new Set();
  const read = (uri) => texts.get(uri) ?? open.get(uri)?.text ?? readFileSync(fileURLToPath(uri), 'utf8');

  const changes =
    edit.documentChanges ??
    Object.entries(edit.changes ?? {}).map(([uri, edits]) => ({ textDocument: { uri }, edits }));
  for (const change of changes) {
    if (change.kind === 'create') {
      if (existsSync(fileURLToPath(change.uri))) {
        throw new Error(`${change.uri} exists`);
      }
      texts.set(change.uri, '');
      created.add(change.uri);
    } else if (change.kind) {
      throw new Error(`Unexpected file operation ${change.kind}`);
    } else {
      const { uri, version } = change.textDocument;
      if (version !== undefined && version !== null && open.get(uri)?.version !== version) {
        throw new Error(`Stale version for ${uri}`);
      }
      texts.set(uri, applyTextEdits(read(uri), change.edits));
    }
  }

  const watched = [];
  for (const [uri, text] of texts) {
    const document = open.get(uri);
    if (document) {
      document.text = text;
      document.version++;
      await session.client.sendNotification(DidChangeTextDocumentNotification.type, {
        textDocument: { uri, version: document.version },
        contentChanges: [{ text }],
      });
    }
    const path = fileURLToPath(uri);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    if (!document) {
      watched.push({ uri, type: created.has(uri) ? FileChangeType.Created : FileChangeType.Changed });
    }
  }
  if (watched.length) {
    await session.client.sendNotification(DidChangeWatchedFilesNotification.type, { changes: watched });
  }
  return texts;
}
