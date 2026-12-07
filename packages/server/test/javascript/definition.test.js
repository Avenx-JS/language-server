// Go to definition and type definition into JavaScript modules and packages
// through TypeScript (#38), where the Avenx navigator finds nothing.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DefinitionRequest, TypeDefinitionRequest } from 'vscode-languageserver/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cursorIn, startProject } from '../helpers/project.js';

const FILE = 'src/components/post/post.component.js';
const TEXT = `import { formatDate } from '../../lib/utils.js';
import * as utils from '../../lib/utils.js';
import { pad, defaults } from 'tiny-pad';

<state createdAt="0" title="''" />

<action name="show">
    console.log(formatDate(createdAt), Math.max(1, 2));
    title = pad(title, defaults);
</action>

<p>{{ utils.formatDate(createdAt) }} {{ title }}</p>
`;
const UTILS = `/**
 * A date as YYYY-MM-DD.
 * @param {number} time
 */
export function formatDate(time) {
  return new Date(time).toISOString().slice(0, 10);
}
`;
const PACKAGE_TYPES = `export interface PadOptions {
  width: number;
}
export declare const defaults: PadOptions;
export declare function pad(text: string, options?: PadOptions): string;
`;

let session;
let uri;

/**
 * @param {string} file Relative to the project.
 * @param {string} text
 */
function write(file, text) {
  mkdirSync(dirname(session.fixture.path(file)), { recursive: true });
  writeFileSync(session.fixture.path(file), text);
}

/**
 * @param {typeof DefinitionRequest.type | typeof TypeDefinitionRequest.type} type
 * @param {string} at A snippet of the component with `|` at the cursor.
 */
async function locationsAt(type, at) {
  const result = await session.request(type, { textDocument: { uri }, position: cursorIn(TEXT, at, FILE) });
  return result === null
    ? null
    : [result].flat().map(({ uri: target, range }) => ({ file: session.fixture.file(target), range }));
}

beforeAll(async () => {
  session = await startProject();
  write(FILE, TEXT);
  write('src/lib/utils.js', UTILS);
  write(
    'node_modules/tiny-pad/package.json',
    JSON.stringify({ name: 'tiny-pad', types: 'index.d.ts', main: 'index.js' }),
  );
  write('node_modules/tiny-pad/index.d.ts', PACKAGE_TYPES);
  write(
    'node_modules/tiny-pad/index.js',
    'export const defaults = { width: 2 };\nexport function pad(text) { return text; }\n',
  );
  ({ uri } = await session.openFixture(FILE));
}, 30000);
afterAll(() => session?.close());

/** `formatDate` in `export function formatDate` of src/lib/utils.js. */
const FORMAT_DATE = { start: { line: 4, character: 16 }, end: { line: 4, character: 26 } };

describe('go to definition', () => {
  it('opens a function of a JavaScript module where an action body calls it', async () => {
    expect(await locationsAt(DefinitionRequest.type, 'console.log(formatD|ate(')).toEqual([
      { file: 'src/lib/utils.js', range: FORMAT_DATE },
    ]);
  });

  it('opens a member of a namespace import, which the Avenx navigator cannot resolve', async () => {
    expect(await locationsAt(DefinitionRequest.type, '{{ utils.formatD|ate(')).toEqual([
      { file: 'src/lib/utils.js', range: FORMAT_DATE },
    ]);
  });

  it("opens a package's declaration file", async () => {
    expect(await locationsAt(DefinitionRequest.type, 'title = p|ad(')).toEqual([
      {
        file: 'node_modules/tiny-pad/index.d.ts',
        range: { start: { line: 4, character: 24 }, end: { line: 4, character: 27 } },
      },
    ]);
  });

  it('keeps the Avenx answer for the names of the component', async () => {
    const [location] = await locationsAt(DefinitionRequest.type, '{{ tit|le }}');
    expect(location.file).toBe(FILE);
    expect(TEXT.split('\n')[location.range.start.line]).toContain('title=');
  });

  it('opens no TypeScript library and not the ambient file', async () => {
    expect(await locationsAt(DefinitionRequest.type, 'Math.m|ax(')).toBeNull();
    expect(await locationsAt(DefinitionRequest.type, 'cons|ole.log(formatDate')).toBeNull();
  });

  it('never points into a generated file', async () => {
    for (const at of [
      'console.log(formatD|ate(',
      '{{ utils.formatD|ate(',
      'title = p|ad(',
      'show|">',
      'createdA|t), Math',
    ]) {
      for (const location of (await locationsAt(DefinitionRequest.type, at)) ?? []) {
        expect(location.file).not.toMatch(/\.__ax\.js$|__ax_ambient/);
      }
    }
  });
});

describe('go to type definition', () => {
  it("opens a package's type", async () => {
    expect(await locationsAt(TypeDefinitionRequest.type, 'pad(title, defa|ults)')).toEqual([
      {
        file: 'node_modules/tiny-pad/index.d.ts',
        range: { start: { line: 0, character: 17 }, end: { line: 0, character: 27 } },
      },
    ]);
  });

  it('answers nothing for types of the libraries, and outside JavaScript', async () => {
    expect(await locationsAt(TypeDefinitionRequest.type, 'console.log(formatDate(create|dAt)')).toBeNull();
    expect(await locationsAt(TypeDefinitionRequest.type, '<|p>{{')).toBeNull();
  });
});
