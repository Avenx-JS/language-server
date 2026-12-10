# Changelog

All notable changes to `avenx-language-server` are recorded here. The VS Code extension has its own changelog in
[Avenx-JS/vscode-extension](https://github.com/Avenx-JS/vscode-extension).

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). The server is pre-1.0, so under SemVer a minor release may
change behaviour a client relies on (a setting, a capability, the `avenx/status` result); every such change is listed
below with its migration. Which `avenx-core` versions each release supports is in the
[compatibility matrix](README.md#compatibility).

A release section is what the GitHub release of its tag opens with; the release then lists the merged pull requests
(see "Releasing" in [CONTRIBUTING.md](CONTRIBUTING.md)).

## [Unreleased]

First release. The server analyses Avenx projects with `avenx-core` `^1.0.0-rc.1`: the project's own installation when
it has one, else the one bundled with the server.

### Added — the server

- **`avenx-language-server`**, an npm package with a binary of the same name. It speaks LSP over `--stdio` (the
  default), `--node-ipc` and `--socket=<port>`; `--version` prints the server version and the
  `avenx-core` it would use for the current directory. Node.js 20 or later.
- **Projects** are found by their `avenx.config.json`, in every workspace folder and below. Components, pages, bridges
  and guards are registered per project and kept up to date from file-watcher events. Changes on disk to bridges, guards and app
  files (not only open documents) re-check their project. Events below `node_modules`, `.git` and a project's `distDir`
  are dropped before any work, and events arriving within 50 ms are applied as one batch (one registry update per
  project, e.g. on a branch switch). `avenx.config.json` is checked
  against the schema of `avenx-core`.
- **`avenx/status`**, a request for clients: the server version and, per project, the `avenx-core` and the TypeScript
  in use and where they come from.
- **A TypeScript language service** for the JavaScript in components, the base of the upcoming JavaScript completion
  and hover. `typescript` is a new dependency of the server, imported on the first JavaScript request only. A project's
  own TypeScript is preferred when it has the bundled major version or newer, and never loaded with
  `useWorkspaceAvenxCore: false`. One service per project, disposed after 5 minutes without an open document. See
  [JavaScript service](packages/server/README.md#javascript-service).
- **Editor guides** for Neovim, Zed, Helix, Sublime Text and JetBrains IDEs (LSP4IJ) in `docs/editors/`. Like the VS
  Code extension, they keep app files, bridges and guards in the JavaScript language and attach the server next to
  the editor's JavaScript server.
- **`.avx` components and pages**: `*.component.avx` and `*.page.avx`, which the Vite plugin compiles, are
  recognized like `*.component.js` / `*.page.js`: registered, checked, paired with their stylesheet (the `.js` file
  first, as the compiler pairs them) and renamed with their files.

### Added — language features

- **Diagnostics** of `avenx check` while typing, pushed or pulled (`textDocument/diagnostic`), placed on the exact
  element or expression where `avenx-core` says which. Unit checks run per keystroke; checks that need the whole
  application run in a worker thread and are cancelled when the text changes again. The static checks of
  `avenx-core/tooling` (accessibility, component-tag naming) are reported too.
- **Syntax errors in `<action>` and `<resource>` bodies** while typing, at the exact token, as errors with the server's
  own code `AVX_LS01` (avenx-core has none; documented in the
  [server README](packages/server/README.md#codes-of-the-server)). Bodies are parsed by the parser of the project's
  `avenx-core` (its own on avenx-js main, acorn in 1.0.0-rc.1, also when avenx-core is a link as pnpm installs it) with
  the build's options, strict mode included, so the editor and the build agree. Follows `avenx.diagnostics.enable`; no new setting.
- **Type checking (opt-in)** of action bodies and expressions with the new setting `avenx.diagnostics.typeCheck`
  (`off` by default, `warning`, `error`): TypeScript's type errors, source `avenx(ts)`, code `TS<number>`, without the
  codes that repeat avenx-core's checks or that the generated code causes (listed in the
  [server README](packages/server/README.md#type-checking)). `// @ts-ignore` works in action bodies.
- **JavaScript completion, hover and signature help** in `<action>` / `<resource>` bodies and template expressions,
  from TypeScript: `console.` → `log`, `items.` → `map`, `filter`, …, members of loop variables and imported bridges,
  types and JSDoc on hover, parameters while typing a call (new capability `signatureHelpProvider`). Merged with the
  Avenx items and hovers, which win on duplicates; a state key's or action's hover gets its inferred type. Only what
  avenx-core allows at that place is offered: browser APIs (`fetch`, `window`, …) in action bodies, only
  `ALLOWED_GLOBALS` and no statements in expressions, `eval` / `Function` nowhere. The first JavaScript request
  answers without waiting for TypeScript to load.
- **Completion** of declaration tags, template blocks (`@if`, `@for`, …), HTML and component tags and their attributes,
  state, computed values, actions and resources in expressions, `@css` style blocks and stylesheet names.
- **Hover** for state, computed values, actions, components, tags, attributes and diagnostic codes in comments.
- **Navigation**: definition, references, document highlights and implementation, across templates, stylesheets and
  component files. Go to definition and hover also follow imports: bridges and their members (`session.signedIn` in a
  template leads to the state key in `session.bridge.js`), guards, components and named exports, also from
  `*.app.js`, bridges and guards. In action bodies and expressions, go to definition and the new go to type
  definition also reach plain JavaScript modules and packages through TypeScript (`utils.formatDate`, a package's
  `.d.ts`), never a TypeScript library file.
- **Design tokens (`@def`)** of stylesheets, project-wide as avenx-core reads them: completion of `@name` in any
  `<@css>` / `<@global>` section (colors with their swatch), hover with the value and the declaring stylesheets,
  definition, references, highlights and rename across every stylesheet of the project, semantic tokens (the
  standard type `variable` with `readonly`, appended to the legend), workspace symbols, and quick fixes for `AVX_W58`
  (take the suggested token, or declare it in `<@global>`), which is placed on the token in the stylesheet. Standard
  at-rules (`@media`, `@keyframes`, …) are never tokens.
- **CSS in stylesheets and `style` attributes**: property, value and at-rule completion, hover documentation, color
  swatches and the color picker (new capability `colorProvider`, also for `@def` values and token references; picking
  a color on a reference changes the winning declaration in the same stylesheet, never the reference), and CSS
  validation with source `avenx(css)`. `vscode-css-languageservice` is a new dependency of the server, imported on the
  first CSS request only. Stylesheets of projects with `style.preprocessor` `scss` or `less` are read as such; the
  indented `sass` syntax gets none of it. See [CSS](packages/server/README.md#css).
- **Document links**: relative imports, asset URLs in templates and stylesheets (`src`, `href`, `srcset`, `url(…)`)
  and the path settings of `avenx.config.json` are clickable when their target exists.
- **Rename** of state keys, actions, style blocks and components, including the component's files.
- **Moving and renaming files and folders** in the explorer (`workspace/willRenameFiles`, now registered for every
  Avenx file kind and for folders): the relative imports of components, pages, app files, bridges and guards follow
  the moved files, and a moved module's own imports keep their targets, in the importer's style (with or without
  `.js`, folder imports). A component or page renamed without its stylesheet takes it along when the client can
  rename files. Package specifiers are never edited.
- **Outline**: document and workspace symbols, folding ranges and selection ranges.
- **Semantic tokens** for state keys, computed values, actions, resources, loop variables, components, control-flow
  blocks, style blocks and directives.
- **Formatting** with Prettier and the `avenx-core` plugin, honouring the project's Prettier configuration. A file
  with a syntax error is left alone without a message (its diagnostics show the error), so format on save stays quiet
  while typing. Other failures (plugin, invalid `.prettierrc`, missing Prettier plugin) are shown once per project and
  reason until a format succeeds, with a _Show Output_ action that sends the new `avenx/showOutput` notification. A
  `.prettierrc` that failed to load is read again once it is fixed, without restarting the server.
- **Code actions**: quick fixes for diagnostics (declare a missing state key or action, create a missing style block,
  fix a component tag's casing, turn a warning off in `avenx.config.json`, …) and the refactorings "Extract into
  `<computed>`" and "Extract into component".

### Added — settings

- `avenx.diagnostics.enable`, `avenx.diagnostics.debounceMs`, `avenx.diagnostics.accessibility`,
  `avenx.diagnostics.componentTagNaming`, `avenx.diagnostics.css`, `avenx.completion.snippets` and
  `avenx.format.enable`, read per workspace
  folder through `workspace/configuration` and applied without a restart. See the
  [server README](packages/server/README.md#settings).

[Unreleased]: https://github.com/Avenx-JS/language-server/commits/main
