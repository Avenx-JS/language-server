# Contributing to the Avenx Language Server

First of all, thank you for your interest in contributing!

The Avenx Language Server brings Avenx-JS diagnostics, completions and navigation to every LSP-capable editor. Every
contribution, whether it's code, documentation, bug reports, or ideas, helps improve the project.

## Before You Start

- Search existing issues and pull requests to avoid duplicates.
- Read the [requirements & issue index (#27)](https://github.com/Avenx-JS/language-server/issues/27). Most work is
  already split into issues there; comment on one before you start so work is not done twice.
- Open an issue for larger changes or new features before implementing them.

## Ground rules

- **Single source of truth.** The server reuses `avenx-core` (parser, compiler, tooling). Do not re-implement Avenx
  language rules here. If an API is missing, propose it upstream in
  [avenx-js](https://github.com/Avenx-JS/avenx-js) and link the two issues.
- **Never crash on broken input.** Editors send incomplete source on every keystroke. A feature that cannot handle the
  input degrades gracefully instead of throwing out of a request handler.
- **Advertise only what works.** A capability is registered with the client only once it is implemented and tested.

## Repository layout

| Path               | Contents                                                      |
| ------------------ | ------------------------------------------------------------- |
| `packages/server/` | The `avenx-language-server` package (`bin/`, `src/`, `test/`) |
| `.github/`         | CI and release workflows, Dependabot, issue and PR templates  |
| `scripts/`         | `release.js`, the checks the release workflow runs            |

## Local Development Workflow

1. **Clone and install dependencies.** From the repository root:

   ```bash
   npm install
   ```

   This installs the `packages/server` workspace. The VS Code client lives in
   [Avenx-JS/vscode-extension](https://github.com/Avenx-JS/vscode-extension).

2. **Run the tests.** Vitest picks up every `packages/*/test/**/*.test.js` file:

   ```bash
   npm test
   npm run test:watch                                # rerun on change
   npx vitest run packages/server/test/cli.test.js   # a single file
   ```

3. **Check coverage.** `npm run test:coverage` writes a text summary and an HTML report to `coverage/` and fails when
   coverage drops below the thresholds in `vitest.config.js` (the same floors as avenx-js).

4. **Check code style and formatting:**

   ```bash
   npm run lint
   npm run format        # or: npm run format:check
   ```

   The ESLint and Prettier configuration is shared with avenx-js. `eslint-plugin-jsdoc` needs **Node.js 22.22.2 or
   later**; the tests need Node.js 20.19 or later (Vitest 4), and the server itself runs on Node.js 20 and later.

5. **Try a change in VS Code.** This needs the [Avenx extension](https://github.com/Avenx-JS/vscode-extension)
   (`avenx-js.avenx`). Without it, VS Code opens `*.component.js` and `*.page.js` files, the fixtures in
   `packages/server/test/fixtures/` included, as plain JavaScript. Its built-in TypeScript service then reads the
   Avenx markup as JSX and marks most of the file red (`source: "ts"`). These are not the server's diagnostics. With
   the extension, the language mode in the status bar reads "Avenx". The older `avenx-vscode-support` extension
   (`.axt` / `.axd` files) does not cover these files and starts no server.

   The extension is not on the VS Code Marketplace or Open VSX yet (it has no release so far), so searching for it
   there finds nothing. Run it from its repository instead; that also gives it the server of this checkout rather
   than a pinned release. With both repositories cloned next to each other:

   ```bash
   cd ../vscode-extension/extensions/avenx-vscode
   rm -rf node_modules/avenx-language-server   # npm keeps an old copy while the version stays 0.0.0
   npm install --install-links                  # copies ../../../language-server/packages/server
   ```

   Then open that folder in VS Code and press F5. The Extension Development Host runs the extension with your server.
   After every server change, repeat the two commands and reload the window.

## Continuous integration

Every push to `main` and every pull request runs [`.github/workflows/ci.yml`](.github/workflows/ci.yml):

- **Test** on Linux (Node.js 20, 22 and 24, with the coverage gate), Windows (Node.js 20 and 24) and macOS (Node.js 24)
- **Lint + format** on Node.js 22
- **CI passed**: an aggregate check that fails if any of the above fails. This is the check required for merging.

Two workflows run nightly instead, off the pull-request path: [`fuzz-nightly.yml`](.github/workflows/fuzz-nightly.yml)
and [`compat-nightly.yml`](.github/workflows/compat-nightly.yml), which tests the server against avenx-js main and the
newest published avenx-core (see [Testing against avenx-js main](#testing-against-avenx-js-main)). Neither is part of
**CI passed**: they test upstream, not the pull request.

## Tests

### Kinds of tests

| Kind            | Where                                                                     | What it does                                                                                                                        |
| --------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Unit            | `test/<area>/*.test.js`                                                   | Pure modules (positions, regions, registry, mapping, …) without a connection                                                        |
| Feature         | `test/<area>/*.feature.test.js`                                           | One feature over a real LSP connection (in-process) on a small project written by the test (`createFixture`)                        |
| Protocol        | `test/protocol/basic-project.test.js`                                     | The whole server, all features, on the fixture project `test/fixtures/basic-project`                                                |
| End-to-end      | `test/protocol/stdio.e2e.test.js`, `test/lifecycle.e2e.test.js`           | The binary `bin/avenx-language-server.js` in a child process, as an editor starts it                                                |
| Parity          | `test/protocol/cli-parity.test.js`                                        | The server's diagnostics for `basic-project` equal `avenx check --json` of the same avenx-core                                      |
| Parity (opt-in) | `test/diagnostics/parity.test.js`                                         | The same on every avenx-js test fixture: `AVENX_JS_DIR=../avenx-js npm test -- parity`                                              |
| Internals       | `test/avenx/internals.test.js`                                            | Every avenx-core file the adapter imports by path still exports what it uses (bundled; with `AVENX_JS_DIR` also avenx-js)           |
| Fuzz            | `test/fuzz/`                                                              | Random edits never crash a request (`npm run test:fuzz`; nightly with more runs)                                                    |
| Client          | [Avenx-JS/vscode-extension](https://github.com/Avenx-JS/vscode-extension) | `npm run test:smoke` in `extensions/avenx-vscode`: VS Code activates the extension, the server starts, a fixture diagnostic arrives |

All paths are below `packages/server/`.

### The fixture project

`test/fixtures/basic-project` was created with `avenx init`, `avenx generate component counter`,
`avenx generate component user-card`, `avenx generate page home`, `avenx generate bridge session` and
`avenx generate guard auth` (`.vscode/` and `dist/` removed). Added by hand: the routes in `main.app.js` (one guarded by
`AuthGuard`), `<Counter />` and `<UserCard />` on the home page, the use of the `session` bridge in `UserCard`, and
`src/components/crlf/crlf-counter.component.js` (+css), a clean component with CRLF line endings (see
`.gitattributes`). Every file that `avenx check` reports something for is marked as broken:

| File                                                      | Reports                                |
| --------------------------------------------------------- | -------------------------------------- |
| `src/components/broken/undeclared.component.js`           | `AVX_W03` undeclared `missing`         |
| `src/components/broken/unclosed.component.js`             | `AVX_W54` unterminated `{{`            |
| `src/components/broken/unknown-block.component.js` (+css) | `AVX_W49` undeclared style block       |
| `src/pages/broken.page.js`                                | `AVX_W46` unresolved `<NotAComponent>` |
| `src/components/broken/crlf-undeclared.component.js`      | `AVX_W03` undeclared `missing` (CRLF)  |

The other files must stay clean: the protocol tests assert that they report nothing, and the parity test compares the
whole project. Add a broken file for a new case instead of breaking a generated one. The fixture is excluded from ESLint
and Prettier, so it stays as the CLI wrote it.

### Protocol-test helpers

`test/helpers/project.js`:

```js
import { HoverRequest } from 'vscode-languageserver/node';
import { startProject } from '../helpers/project.js';

const session = await startProject(); // copies basic-project to a temp dir, initializes, waits for the project

// Opens the file (by name or path relative to the project) with its text on disk;
// `at` is a snippet of the file with `|` where the cursor goes.
const { textDocument, position } = await session.openFixture('counter.component.js', {
  at: 'Current count: {{ co|unt }}',
});
const hover = await session.request(HoverRequest.type, { textDocument, position });

// Other text instead of the file on disk; a `|` in it is the cursor.
const page = await session.openFixture('home.page.js', { text: '<div>\n  <|\n</div>\n' });

const diagnostics = await session.diagnostics(page.uri); // textDocument/diagnostic
await session.close();
```

| Helper                                    | Use                                                                                                                                                                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `startProject(options)`                   | `project` (a directory below `test/fixtures/`), `transport` (`'in-process'`, the default, or `'child-process'` for the real binary), `settings` (answer to `workspace/configuration` for `avenx`), `capabilities`, `features`, `initializationOptions` |
| `session.openFixture(name, { at, text })` | `textDocument/didOpen`; returns `{ uri, file, text, position, textDocument }`                                                                                                                                                                          |
| `session.openAll()`                       | Opens every `src/**/*.js` and `*.css` of the project                                                                                                                                                                                                   |
| `session.request(type, params)`           | Any LSP request                                                                                                                                                                                                                                        |
| `session.diagnostics(uri)`                | The pulled diagnostics of an open document                                                                                                                                                                                                             |
| `session.fixture`                         | `root`, `path(file)`, `uri(file)`, `file(uri)`, `files()` of the project copy; change files there freely                                                                                                                                               |
| `parseCursor(text)`, `cursorIn(text, at)` | The `\|` marker on its own                                                                                                                                                                                                                             |

`in-process` runs the server's stdio transport over in-memory streams, so its code counts towards coverage; v8 cannot
follow a child process. Feature tests that need a project of their own use `createFixture` (`test/helpers/fixture.js`)
and `startInProcess` (`test/helpers/lsp.js`) instead.

### Protocol tests per feature

Link the protocol tests from the feature's issue (and its pull request).

| Feature                   | Issues        | Protocol tests                                                                                                            |
| ------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Lifecycle, transports     | #2            | `test/lifecycle.e2e.test.js`, `test/protocol/stdio.e2e.test.js`                                                           |
| Document sync             | #3            | `test/documents/sync.test.js`                                                                                             |
| Projects                  | #4            | `test/project/projects.feature.test.js`                                                                                   |
| Diagnostics               | #7, #8, #9    | `test/diagnostics/diagnostics.feature.test.js`, `test/protocol/basic-project.test.js`, `test/protocol/cli-parity.test.js` |
| Completion                | #10, #11, #12 | `test/completion/completion.feature.test.js`, `test/protocol/basic-project.test.js`                                       |
| Hover                     | #13           | `test/hover/hover.feature.test.js`, `test/protocol/basic-project.test.js`                                                 |
| Definition, references    | #14           | `test/navigation/navigation.feature.test.js`, `test/protocol/basic-project.test.js`                                       |
| Rename                    | #15           | `test/navigation/rename.feature.test.js`, `test/protocol/basic-project.test.js`                                           |
| Linked editing            | —             | `test/linkedEditing/linkedEditing.feature.test.js`, `test/protocol/basic-project.test.js`                                 |
| Document links            | —             | `test/navigation/documentLinks.feature.test.js`, `test/protocol/basic-project.test.js`                                    |
| Outline, symbols, folding | #16           | `test/outline/outline.feature.test.js`, `test/protocol/basic-project.test.js`                                             |
| Semantic tokens           | #17           | `test/highlighting/semanticTokens.feature.test.js`, `test/protocol/basic-project.test.js`                                 |
| Formatting                | #18           | `test/formatting/formatting.feature.test.js`                                                                              |
| Code actions              | #19           | `test/codeActions/codeActions.feature.test.js`, `test/protocol/basic-project.test.js`                                     |
| Settings                  | #23           | `test/settings.test.js`                                                                                                   |
| Status (`avenx/status`)   | —             | `test/status.test.js`                                                                                                     |

A new feature adds a row here and at least one test to `test/protocol/basic-project.test.js`.

### Testing against avenx-js main

The adapter imports avenx-core files by path, outside the package's exports, because avenx-core has no public API for
them yet (#5). They are listed in `AVENX_CORE_INTERNALS` in `src/avenx/adapter.js`; a loader that starts using another
file or export adds it there. Some tests run only against an avenx-js checkout, given by `AVENX_JS_DIR`. With avenx-js
cloned next to this repository and its dependencies installed (`npm ci` there):

```bash
AVENX_JS_DIR=../avenx-js npm test -- parity lint codeActions internals test/diagnostics/javascript
```

| Test                                                           | Guards                                                                                  |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `test/avenx/internals.test.js`                                 | Each file of `AVENX_CORE_INTERNALS` exists and exports what the server uses             |
| `test/diagnostics/parity.test.js`                              | The server reports exactly what `avenx check --json` reports, on every avenx-js fixture |
| `test/diagnostics/lint.test.js` (with avenx-js main)           | The static checks of `avenx-core/tooling`, at the exact place                           |
| `test/codeActions/codeActions.test.js` (with avenx-js main)    | Quick fixes produce code that checks clean                                              |
| `test/diagnostics/javascript.test.js` (avenx-js main's parser) | Syntax errors in action bodies, with avenx-core's own JavaScript parser                 |

To run the protocol test against a published avenx-core the way the nightly job does, install it into a project of
its own and point `AVENX_CORE_DIR` at it. The protocol helpers link it into their copy of the fixture project, so the
server loads it as the workspace's avenx-core:

```bash
mkdir /tmp/published && cd /tmp/published && echo '{ "private": true }' > package.json
npm install avenx-core@1.0.0-rc.1
cd - && AVENX_CORE_DIR=/tmp/published/node_modules/avenx-core npm test -- protocol/basic-project
```

[`compat-nightly.yml`](.github/workflows/compat-nightly.yml) runs both every night, on Node.js 22, against avenx-js
main and the newest avenx-core published in the range the server supports. Run it by hand (**Actions** → **Compatibility
(nightly)** → **Run workflow**) with another avenx-js ref, such as a pull request's `refs/pull/<n>/head`, or another
avenx-core version. A failed scheduled run opens one issue labelled `upstream` ("Nightly compatibility: …") and
comments on it on later failures while it stays open. Close it once the server is fixed or avenx-js reverted the
change.

### Coverage

`npm run test:coverage` fails below the thresholds in `vitest.config.js` (lines 92 %, branches 84 %, functions 93 %,
statements 92 %, the same floors as avenx-js). CI runs it on every Node.js version. On Windows, run it from a
shell whose working directory starts with an upper-case drive letter (`C:\…`): from `c:\…` v8 counts every file twice
and the report drops to about half.

## Writing tests that pass on every platform

Contributors work on Linux, macOS and Windows. Rules carried over from avenx-js:

- Use `fileURLToPath`, never `new URL(...).pathname`, to turn a module URL into a path.
- Assert paths and URIs with forward slashes; LSP URIs are always `file:///...`.
- Accept `\r\n` when a regex reads a checked-out file.
- Spawn Node scripts with `process.execPath`, not `node` or a `.cmd` shim.
- Build URIs with `pathToFileURL(path).href` (or `fixture.uri`), never by joining strings. `vscodeUri(path)` /
  `fixture.vscodeUri` (`test/helpers/fixture.js`) give the spelling VS Code sends on Windows
  (`file:///c%3A/Users/…`), to test that both reach the same document and project (`test/documents/uris.test.js`).
- Checkouts are LF everywhere (`.gitattributes`). Files named `crlf-*` below
  `test/fixtures/basic-project/src/components/` are CRLF on purpose; the region snapshot, protocol and formatting
  tests read them. Add a CRLF case there rather than relying on `core.autocrlf`.

CI runs the suite on Linux, Windows and macOS (`.github/workflows/ci.yml`).

## Releasing

The server is released from this repository to npm; the VS Code extension from
[Avenx-JS/vscode-extension](https://github.com/Avenx-JS/vscode-extension), whose releases each pin a server version.
Versions follow [SemVer](https://semver.org/); before 1.0, a minor release may change what clients rely on, and
[CHANGELOG.md](CHANGELOG.md) says how to migrate.

### A release

1. **Release pull request.** On a branch from `main`:
   - `npm version 0.1.0 -w packages/server --no-git-tag-version` (updates `package-lock.json` too);
   - in [CHANGELOG.md](CHANGELOG.md), rename `## [Unreleased]` to `## [0.1.0] - YYYY-MM-DD`, start a new empty
     `## [Unreleased]` above it and update the links at the end;
   - in the [compatibility matrix](README.md#compatibility), add a row `0.1.0` with the `avenx-core` range of
     `packages/server/package.json` and the version it was tested with.

   Label it `skip-changelog` so it does not show up in its own release notes.

2. **Tag the merge commit** on `main`:

   ```bash
   git tag v0.1.0 && git push origin v0.1.0
   ```

3. **[`release.yml`](.github/workflows/release.yml)** then:
   - checks that the tag is on `main`, names the version in `packages/server/package.json`, and that CHANGELOG.md and
     the matrix have it (`node scripts/release.js check v0.1.0` runs the same check locally);
   - runs the tests on the same operating systems and Node.js versions as CI, coverage on Linux, lint and format;
   - waits for a reviewer of the `npm` environment to approve, then publishes with
     [provenance](https://docs.npmjs.com/generating-provenance-statements) under the dist-tag `latest`;
   - creates the GitHub release: the CHANGELOG section, then the pull requests merged since the previous release,
     grouped by label ([`.github/release.yml`](.github/release.yml)).

   A failed run can be re-run: a version that is already on npm, or a release that already exists, is skipped.

4. **Extension.** Raise the pinned server version in the extension and release it (see its README).

### Pre-releases

For testing with `avenx-core` release candidates, release a pre-release version the same way: `0.2.0-next.0`, tag
`v0.2.0-next.0`. It is published under the dist-tag `next` (`npm i avenx-language-server@next`), never under `latest`,
and its GitHub release is marked as a pre-release. Its CHANGELOG section and matrix row name the release candidate it
supports. The extension ships it as a VS Code pre-release.

### Setup (once, by a repository admin)

- **Environment `npm`** (Settings → Environments): required reviewers (the maintainers), deployment branches and tags
  limited to `v*` tags. Add the secret `NPM_TOKEN` there, an npm granular access token that may publish
  `avenx-language-server`, and nowhere else (not as a repository or organization secret).
- **Labels** for the release notes: `type: feature`, `type: bug`, `type: performance`, `type: docs`, `type: quality`,
  `type: chore`, `breaking` and `skip-changelog`.
- Optionally, once the package exists, configure [trusted publishing](https://docs.npmjs.com/trusted-publishers) for
  `release.yml` on npmjs.com and delete the token.

## Pull requests

- Keep each pull request focused on one issue and reference it (`Closes #123`).
- Add or update tests for every behavior change.
- Fill in the pull request template, including the commands you actually ran.
