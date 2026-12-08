import { LinkedEditingRangeRequest } from 'vscode-languageserver/node';

/**
 * Stops the editor from linking once the user types a character that cannot
 * belong to a tag name (` `, `>`, …).
 */
export const WORD_PATTERN = '[A-Za-z@][\\w\\-.:@]*';

/**
 * Open and close tag-name ranges for `textDocument/linkedEditingRange`.
 *
 * HTML, component tags, `<@…>` blocks and declaration tags with a matching
 * close tag are linked. Void, self-closing and unterminated tags return null,
 * as does a cursor that is not on a tag name.
 * @param {string} text
 * @param {number} offset
 * @param {import('../regions/model.js').RegionMap} map
 * @returns {{ open: { start: number, end: number }, close: { start: number, end: number } } | null}
 */
export function computeLinkedEditing(text, offset, map) {
  const { element } = map.at(offset);
  if (!element || element.end === element.openEnd) {
    return null;
  }

  const { name, start, openEnd, end } = element;
  const open = { start: start + 1, end: start + 1 + name.length };
  if (text.slice(open.start, open.end) !== name) {
    return null;
  }

  // `</name>` is at least `</` + name + `>` past the open tag.
  if (end < openEnd + 3 + name.length || text[end - 1] !== '>') {
    return null;
  }
  const close = { start: end - 1 - name.length, end: end - 1 };
  if (close.start < openEnd || text.slice(close.start - 2, close.start) !== '</') {
    return null;
  }
  if (text.slice(close.start, close.end).toLowerCase() !== name.toLowerCase()) {
    return null;
  }

  const onOpen = offset >= open.start && offset <= open.end;
  const onClose = offset >= close.start && offset <= close.end;
  if (!onOpen && !onClose) {
    return null;
  }

  return { open, close };
}

/**
 * Linked editing of open and close tag names (`textDocument/linkedEditingRange`).
 * @type {import('./index.js').Feature}
 */
export const linkedEditingFeature = {
  name: 'linkedEditing',

  capabilities: () => ({ linkedEditingRangeProvider: true }),

  register({ documents, regions, onRequest }) {
    onRequest(LinkedEditingRangeRequest.type, async ({ textDocument, position }) => {
      const document = documents.get(textDocument.uri);
      if (!document || (document.kind !== 'component' && document.kind !== 'page')) {
        return null;
      }
      const map = await regions.regionsOf(document);
      const result = computeLinkedEditing(document.text, document.offsetAt(position), map);
      if (!result) {
        return null;
      }
      return {
        ranges: [
          document.rangeAt(result.open.start, result.open.end),
          document.rangeAt(result.close.start, result.close.end),
        ],
        wordPattern: WORD_PATTERN,
      };
    });
  },
};
