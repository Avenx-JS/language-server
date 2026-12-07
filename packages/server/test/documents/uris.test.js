// One file, two URI spellings: VS Code sends `file:///c%3A/Users/…`, while the
// server builds `file:///C:/Users/…` with Node's pathToFileURL for files it
// finds itself (imports, stylesheets, project files). Both must reach the same
// open document and the same project. The drive-letter cases only exist on
// Windows; the case-folding ones on Windows and macOS.
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DocumentStore } from '../../src/documents/store.js';
import { ProjectModel } from '../../src/project/model.js';
import { bundledAvenxCore, loadAvenxCore } from '../../src/avenx/adapter.js';
import { createFixture, vscodeUri } from '../helpers/fixture.js';

const WINDOWS = process.platform === 'win32';
const CASE_INSENSITIVE = WINDOWS || process.platform === 'darwin';

let fixture;
let documents;
beforeEach(() => {
  fixture = createFixture({
    'avenx.config.json': {},
    'src/components/card.component.js': '<p>disk</p>\n',
    'src/components/card.component.css': '',
  });
  documents = new DocumentStore();
});
afterEach(() => fixture.dispose());

const open = (uri, text = '<p>editor</p>\n') => documents.open({ uri, languageId: 'avenx', version: 1, text });

describe('vscodeUri', () => {
  it.runIf(WINDOWS)('writes the drive letter lower-case with an encoded colon', () => {
    expect(vscodeUri('C:\\Users\\me\\a b.js')).toBe('file:///c%3A/Users/me/a%20b.js');
  });

  it.runIf(!WINDOWS)('is the URI Node writes elsewhere', () => {
    expect(vscodeUri('/home/me/a b.js')).toBe('file:///home/me/a%20b.js');
  });
});

describe('the document store', () => {
  it.runIf(WINDOWS)('finds a document VS Code opened under the URI the server builds, and back', async () => {
    const vscode = fixture.vscodeUri('src/components/card.component.js');
    const node = fixture.uri('src/components/card.component.js');
    expect(vscode).not.toBe(node);

    const document = open(vscode);
    expect(documents.get(node)).toBe(document);
    expect(await documents.read(node)).toBe(document);
    expect((await documents.computeForCurrent(node, (current) => current.text))?.value).toBe('<p>editor</p>\n');

    documents.close(vscode);
    expect(documents.get(node)).toBeUndefined();
    expect((await documents.read(node))?.text).toBe('<p>disk</p>\n');
  });

  it.runIf(CASE_INSENSITIVE)('ignores the case of the path where the file system does', () => {
    const document = open(fixture.uri('src/components/card.component.js'));
    expect(documents.get(fixture.uri('src/components/CARD.component.js'))).toBe(document);
  });

  it.runIf(!CASE_INSENSITIVE)('keeps files that differ only in case apart where the file system does', () => {
    open(fixture.uri('src/components/card.component.js'));
    expect(documents.get(fixture.uri('src/components/CARD.component.js'))).toBeUndefined();
  });

  it('changes and closes the document under the URI the client opened it with', () => {
    const uri = fixture.vscodeUri('src/components/card.component.js');
    open(uri);
    const changed = documents.change({ uri, version: 2 }, [{ text: '<p>changed</p>\n' }]);
    expect(documents.get(fixture.uri('src/components/card.component.js'))).toBe(changed);
    documents.close(uri);
    expect(documents.all()).toEqual([]);
    expect(documents.get(uri)).toBeUndefined();
  });

  // Elsewhere the two spellings are the same URI.
  it.runIf(WINDOWS)('keeps the other spelling while the client still has one open', () => {
    // A client that opens both spellings (it should not) closes them one by one.
    const node = fixture.uri('src/components/card.component.js');
    const vscode = fixture.vscodeUri('src/components/card.component.js');
    open(node, 'a');
    open(vscode, 'b');
    documents.close(node);
    expect(documents.get(vscode)?.text).toBe('b');
  });

  it('looks nothing up by path for other schemes', () => {
    open('untitled:Untitled-1');
    expect(documents.get('untitled:Untitled-1')).toBeDefined();
    expect(documents.get('untitled:untitled-1')).toBeUndefined();
  });
});

describe('the project model', () => {
  it.runIf(WINDOWS)('puts both spellings of a file into one project', async () => {
    const core = await loadAvenxCore({ ...bundledAvenxCore(), source: 'bundled' });
    const projects = new ProjectModel({ documents, cores: { forRoot: async () => core } });
    // The workspace folder as VS Code sends it; the files as the server finds them.
    await projects.addFolders([{ uri: vscodeUri(fixture.root) }]);
    const vscode = projects.projectFor(fixture.vscodeUri('src/components/card.component.js'));
    const node = projects.projectFor(pathToFileURL(fixture.path('src/components/card.component.js')).href);
    expect(vscode).toBeDefined();
    expect(node).toBe(vscode);
    expect(projects.all()).toHaveLength(1);
  });
});
