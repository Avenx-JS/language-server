import { describe, expect, it } from 'vitest';
import { DiagnosticSeverity } from 'vscode-languageserver/node';
import { ERRORS_DOCS_URL } from '../../src/avenx/check.js';
import { rangeOf, toDiagnostic } from '../../src/diagnostics/convert.js';
import { AvenxDocument } from '../../src/documents/document.js';

const document = (text) => new AvenxDocument({ uri: 'file:///p/src/x.page.js', text, version: 1 });

// The atlas-app fixture of avenx-js: AVX_W68 counts lines from the template.
const CHECKOUT = [
  "import cart from '../bridges/cart.bridge.js';",
  '',
  '<state note="" />',
  '',
  '<div @css page>',
  '  <h1>Checkout</h1>',
  '  <p @css payable>{{ cart.total }}</p>',
  '  <input data-ax-bind="note" />',
  '</div>',
  '',
].join('\n');
const W68 = {
  file: '/p/src/x.page.js',
  code: 'AVX_W68',
  severity: 'warning',
  message: 'Form control <<input>> has no label. Associate a <label>.',
  line: 4,
  column: 3,
  frame:
    ' 3 |   <p class="avenx-7b1996b0">{{ cart.total }}</p>\n 4 |   <input data-ax-bind="note" />\n   |   ^^^^^\n 5 | </div>',
  origin: 'unit',
};

const catalogue = {
  docsUrl: () => 'https://avenx-js.com/troubleshooting/errors#stale',
  remedies: () => ['Associate a <label>.', 'Add an aria-label.'],
};

describe('toDiagnostic', () => {
  it('fills code, link, source and severity', () => {
    const diagnostic = toDiagnostic({ ...W68, frame: undefined, line: 8 }, document(CHECKOUT), { catalogue });
    expect(diagnostic).toMatchObject({
      severity: DiagnosticSeverity.Warning,
      code: 'AVX_W68',
      codeDescription: { href: 'https://docs.avenx-js.com/troubleshooting/errors/#avx_w68' },
      source: 'avenx',
    });
    expect(toDiagnostic({ ...W68, severity: 'error' }, document(CHECKOUT)).severity).toBe(DiagnosticSeverity.Error);
    expect(toDiagnostic(W68, document(CHECKOUT)).codeDescription.href).toBe(`${ERRORS_DOCS_URL}#avx_w68`);
    expect(toDiagnostic({ ...W68, code: 'other' }, document(CHECKOUT)).codeDescription.href).toBe(ERRORS_DOCS_URL);
    const own = 'https://github.com/Avenx-JS/language-server/tree/main/packages/server#codes-of-the-server';
    expect(toDiagnostic({ ...W68, code: 'AVX_LS01', docsUrl: own }, document(CHECKOUT)).codeDescription.href).toBe(own);
  });

  it('puts remedies the message lacks into relatedInformation, or else into the message', () => {
    const doc = document(CHECKOUT);
    const related = toDiagnostic(W68, doc, { catalogue, relatedInformation: true });
    expect(related.message).toBe(W68.message);
    expect(related.relatedInformation).toEqual([
      { location: { uri: doc.uri, range: related.range }, message: 'Fix: Add an aria-label.' },
    ]);

    const inline = toDiagnostic(W68, doc, { catalogue, relatedInformation: false });
    expect(inline.relatedInformation).toBeUndefined();
    expect(inline.message).toBe(`${W68.message}\n\nFix: Add an aria-label.`);
  });

  it('adds the code frame only when the record has no position', () => {
    const doc = document(CHECKOUT);
    expect(toDiagnostic(W68, doc).message).toBe(W68.message);
    expect(toDiagnostic({ ...W68, line: undefined, column: undefined }, doc).message).toBe(
      `${W68.message}\n\n${W68.frame}`,
    );
  });
});

describe('rangeOf', () => {
  it('moves a template-relative line to the line the code frame shows', () => {
    expect(rangeOf(W68, document(CHECKOUT))).toEqual({
      start: { line: 7, character: 2 },
      end: { line: 7, character: 7 },
    });
  });

  it('keeps the reported position when the frame matches it', () => {
    const record = { ...W68, line: 8, column: 3 };
    expect(rangeOf(record, document(CHECKOUT))).toEqual({
      start: { line: 7, character: 2 },
      end: { line: 7, character: 7 },
    });
  });

  it('keeps the reported line when no line matches the frame', () => {
    const record = { ...W68, frame: ' 4 | <nowhere />\n   | ^' };
    expect(rangeOf(record, document(CHECKOUT)).start).toEqual({ line: 3, character: 0 });
  });

  it('adjusts the caret for different indentation', () => {
    const doc = document('<div>\n<p>\n      <input />\n</p>\n</div>\n');
    const record = { ...W68, line: 2, column: 3, frame: ' 2 |   <input />\n   |   ^^^^^' };
    expect(rangeOf(record, doc)).toEqual({ start: { line: 2, character: 6 }, end: { line: 2, character: 11 } });
  });

  it('covers the trimmed line when there is no column, and the first line when there is no line', () => {
    const doc = document('a\n   line two  \n');
    expect(rangeOf({ code: 'X', line: 2 }, doc)).toEqual({
      start: { line: 1, character: 3 },
      end: { line: 1, character: 11 },
    });
    expect(rangeOf({ code: 'X' }, doc)).toEqual({ start: { line: 0, character: 0 }, end: { line: 0, character: 1 } });
    expect(rangeOf({ code: 'X', line: 3 }, doc)).toEqual({
      start: { line: 2, character: 0 },
      end: { line: 2, character: 0 },
    });
  });

  it('uses an explicit length or end', () => {
    const doc = document('abcdef\n');
    expect(rangeOf({ code: 'X', line: 1, column: 2, length: 3 }, doc).end).toEqual({ line: 0, character: 4 });
    expect(rangeOf({ code: 'X', line: 1, column: 2, endLine: 1, endColumn: 6 }, doc).end).toEqual({
      line: 0,
      character: 5,
    });
  });
});
