// VS Code's TypeScript also updates imports on a file move ("update imports on
// file move"), in `javascript` documents such as `*.app.js`, through
// getEditsForFileRename after the move. The server's edits (willRenameFiles)
// come first; this checks that TypeScript then leaves those imports alone, so
// no specifier is edited twice.
import { mkdirSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { createFixture } from '../helpers/fixture.js';

let fixture;
afterEach(() => fixture?.dispose());

/** TypeScript's edits for renaming auth.guard.js to session.guard.js, with `specifier` in the app file. */
function editsOf(specifier, { oldFileExists }) {
  fixture?.dispose();
  fixture = createFixture({});
  const root = fixture.root.split('\\').join('/');
  const app = `${root}/src/main.app.js`;
  const oldGuard = `${root}/src/guards/auth.guard.js`;
  const newGuard = `${root}/src/guards/session.guard.js`;
  mkdirSync(`${root}/src/guards`, { recursive: true });
  writeFileSync(app, `import AuthGuard from '${specifier}';\nexport default AuthGuard;\n`);
  writeFileSync(newGuard, 'export default class AuthGuard {}\n');
  if (oldFileExists) {
    writeFileSync(oldGuard, 'export default class AuthGuard {}\n');
  }
  const files = [app, newGuard, ...(oldFileExists ? [oldGuard] : [])];
  const service = ts.createLanguageService({
    getScriptFileNames: () => files,
    getScriptVersion: () => '1',
    getScriptSnapshot: (file) => {
      const text = ts.sys.readFile(file);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => ({ allowJs: true }),
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
  });
  return service
    .getEditsForFileRename(oldGuard, newGuard, {}, {})
    .flatMap((edit) => edit.textChanges.map((change) => change.newText));
}

describe("TypeScript's import update after the server's", () => {
  it('rewrites an import the server did not update (control)', () => {
    expect(editsOf('./guards/auth.guard.js', { oldFileExists: false })).toEqual(['./guards/session.guard.js']);
  }, 30000);

  // Two TypeScript services with the default library: slow under coverage.
  it('leaves an import the server already updated alone', () => {
    expect(editsOf('./guards/session.guard.js', { oldFileExists: false })).toEqual([]);
    expect(editsOf('./guards/session.guard.js', { oldFileExists: true })).toEqual([]);
  }, 30000);
});
