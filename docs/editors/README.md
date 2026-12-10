# Using the Avenx language server outside VS Code

The server speaks plain LSP over stdio and does not depend on VS Code. Any editor with an LSP client can use it.

| Editor                                    | Guide                              | Tested with      |
| ----------------------------------------- | ---------------------------------- | ---------------- |
| Neovim (built-in client / nvim-lspconfig) | [neovim.md](neovim.md)             | _not tested yet_ |
| Zed                                       | [zed.md](zed.md)                   | _not tested yet_ |
| Helix                                     | [helix.md](helix.md)               | _not tested yet_ |
| Sublime Text (LSP package)                | [sublime-text.md](sublime-text.md) | _not tested yet_ |
| JetBrains IDEs (LSP4IJ)                   | [jetbrains.md](jetbrains.md)       | _not tested yet_ |
| VS Code                                   | [Avenx extension][vscode]          | —                |

Each guide names the editor version it was tested with. When you try a guide with another version, please report what
did or did not work in an issue.

## Install

```bash
npm i -g avenx-language-server
avenx-language-server --version   # checks that the binary is on PATH
```

The editor starts the server as:

```bash
avenx-language-server --stdio
```

Requires Node.js 20 or later on `PATH`. On Windows npm installs a shim, `avenx-language-server.cmd`. If an editor
cannot start the shim, start the script with Node instead:

```bash
node "<npm root -g>/avenx-language-server/bin/avenx-language-server.js" --stdio
```

(`npm root -g` prints the global `node_modules` folder.)

## Which files go to the server

Use the same language ids and file patterns as the VS Code extension:

| Files                                                                                           | Language id  | Notes                                                       |
| ----------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------- |
| `*.component.js`, `*.page.js`, `*.component.avx`, `*.page.avx`, `*.component.css`, `*.page.css` | `avenx`      | Must **not** be opened as JavaScript/CSS                    |
| `*.app.js`, `*.bridge.js`, `*.guard.js`                                                         | `javascript` | Stay JavaScript; the server attaches next to your JS server |
| `avenx.config.json`                                                                             | `json`       | Stays JSON; the server attaches as well                     |

Components and pages are not JavaScript: a JavaScript language server attached to them reports errors on every
template. Each guide therefore first teaches the editor to recognize these patterns as their own file type (`avenx`)
and only then attaches the server.

App files, bridges and guards are plain JavaScript modules. They keep the editor's JavaScript support (completion,
types, refactorings), and the Avenx server adds what only it knows: Avenx diagnostics and quick fixes, go to
definition and references into components and templates, and document links. Hover and go to definition on an import
come from both servers and may show up twice; the VS Code extension drops the Avenx answers there, other editors show
both. Editors that attach a server to all JavaScript files or none (Helix, Sublime Text, Zed) send it every
JavaScript file; that is fine, the server answers nothing for those that are not Avenx modules.

The server detects the file kind (component, page, stylesheet, bridge, guard, config) from the file **name**, not from
the language id. The language id only decides which files the editor sends. Files the server does not know (for
example other JSON files, when the editor sends all of them) are ignored.

The project root is the folder with `avenx.config.json` (or, failing that, `package.json`). Open the project folder
itself in the editor, not a single file, so that the server sees the whole application.

## What you get

Diagnostics while typing, completion, hover, go to definition and references, rename, outline, folding, semantic
tokens, formatting and quick fixes for Avenx templates and declarations; in `<action>` bodies and template
expressions also JavaScript completion (`console.`, `items.map`), types on hover, signature help (`Math.max(`) and go
to (type) definition into modules and packages, from TypeScript, which the server bundles. Signature help needs a client that asks for it: the guides say how.
In stylesheet sections and `style="…"` attributes: CSS property and value completion, hover documentation, color
swatches with a color picker (`textDocument/documentColor`) and CSS validation, from the CSS language service VS Code
uses, which the server bundles too.

## Configuration

**Initialization options** (`initializationOptions`, sent once at start):

| Option                  | Values                           | Default | Purpose                                                       |
| ----------------------- | -------------------------------- | ------- | ------------------------------------------------------------- |
| `logLevel`              | `error`, `warn`, `info`, `debug` | `info`  | What the server logs (`window/logMessage`)                    |
| `useWorkspaceAvenxCore` | `true`, `false`                  | `true`  | Load the project's `avenx-core` (runs code from the project). |

Set `useWorkspaceAvenxCore: false` for projects you do not trust; the server then uses the `avenx-core` it bundles.

**Settings** (section `avenx`, read with `workspace/configuration` or taken from `workspace/didChangeConfiguration`):

| Setting                                | Default | Purpose                                        |
| -------------------------------------- | ------- | ---------------------------------------------- |
| `avenx.diagnostics.enable`             | `true`  | All diagnostics on or off                      |
| `avenx.diagnostics.debounceMs`         | `150`   | Delay between the last edit and the check (ms) |
| `avenx.diagnostics.accessibility`      | `true`  | Accessibility findings (`AVX_W65`…`75`)        |
| `avenx.diagnostics.componentTagNaming` | `true`  | Component tag casing                           |
| `avenx.diagnostics.typeCheck`          | `off`   | TypeScript type errors: `warning` or `error`   |
| `avenx.diagnostics.css`                | `true`  | CSS validation of stylesheets and `style=""`   |
| `avenx.completion.snippets`            | `true`  | Completions with tab stops (off: plain text)   |
| `avenx.format.enable`                  | `true`  | Formatting                                     |

Send them nested, as in the guides: `{ "avenx": { "diagnostics": { "enable": false } } }`. Missing values take the
defaults; an editor that sends none works as well. Changes apply without a restart. The VS Code setting
`avenx.coreResolution` corresponds to `useWorkspaceAvenxCore` above (`bundled` → `false`). See the
[server README](../../packages/server/README.md#settings) for details.

## Syntax highlighting

There is no tree-sitter grammar for Avenx yet, so editors that highlight with tree-sitter (Neovim, Zed, Helix) reuse
the HTML grammar in these guides, which covers templates and tags. Editors that support LSP semantic tokens (Neovim,
Sublime Text, JetBrains via LSP4IJ, newer Zed versions) additionally get the server's tokens for state keys, actions, `@if` / `@for`
and component tags.

**Future work:** a `tree-sitter-avenx` grammar (templates, `<state>`, `<action>` bodies as injected JavaScript,
`<@css>` sections) would give every tree-sitter editor proper highlighting, folding and text objects. It is out of
scope for the language server.

[vscode]: https://github.com/Avenx-JS/vscode-extension
