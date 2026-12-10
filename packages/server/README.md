# avenx-language-server

The [Language Server Protocol](https://microsoft.github.io/language-server-protocol/) server for Avenx-JS projects.

> Work in progress, not released yet. See the
> [issue index (#27)](https://github.com/Avenx-JS/language-server/issues/27).

## Usage

```bash
avenx-language-server [--stdio | --node-ipc | --socket=<port>]
avenx-language-server --version   # server version and the avenx-core it uses
```

`--stdio` is the default. With `--socket=<port>` the client listens on `127.0.0.1:<port>` and the server connects to it.

A client that starts the server as a Node module resolves its entry point from the package:

```js
const serverModule = require.resolve('avenx-language-server/bin/avenx-language-server.js');
```

### VS Code

Install the [Avenx extension](https://github.com/Avenx-JS/vscode-extension) (`extensions/avenx-vscode`). It ships this
server in its `node_modules`, starts it over Node IPC, contributes the `avenx.*` settings and answers
`workspace/configuration` for them. In an untrusted workspace it passes `useWorkspaceAvenxCore: false`. Server
traces go to the output channel with `avenx.trace.server`.

### Other editors

Guides for Neovim, Zed, Helix, Sublime Text and JetBrains IDEs (LSP4IJ), with the file type setup each editor needs:
[docs/editors](https://github.com/Avenx-JS/language-server/tree/main/docs/editors).

### File types

A component is a `*.component.js` file below `srcDir`, a page a `*.page.js` file below `srcDir/pages`. The
`*.component.avx` / `*.page.avx` spelling that the Vite plugin compiles is the same format and gets the same
features. A `*.component.css` / `*.page.css` stylesheet belongs to the `.js` file of its name, else to the `.avx`
one, as the compiler pairs them. Renaming a component keeps its extension; renaming `a.component.js` to
`a.component.avx` in the explorer updates the import in its colocated test.

### Status for clients

Custom messages let a client show the server state without parsing log lines:

- `avenx/status` (request, params `{ uri?: string }`) answers
  `{ server: { name, version }, projects: [{ rootUri, avenxCore: { version, source, supported, uri }, typescript }], project? }`.
  `source` is `workspace` or `bundled`. With a `uri`, `project` is the project of that file, or `null`.
  `typescript` is `{ version, source, loaded }`, the TypeScript of the project's JavaScript service (see
  [JavaScript service](#javascript-service)); `loaded` stays `false` until the first JavaScript request.
- `avenx/statusChanged` (notification, no params) is sent when projects appear, disappear or change their
  configuration; ask `avenx/status` again.
- `avenx/showOutput` (notification, no params) is sent when the user chooses _Show Output_ on an error message of the
  server (see [Formatting](#formatting)); reveal the server's log.

### avenx-core

The server analyses each project with the `avenx-core` installed in it (resolved from the project root like
`require.resolve`) and falls back to the copy bundled with the server. The log names the version and the source used
for every project, and `--version` shows the one used for the current directory. A project `avenx-core` outside the
supported range (the server's own `avenx-core` dependency range) is still used, but the user gets a warning. If it
cannot be loaded, the bundled one is used instead.

Loading the project's `avenx-core` runs code from the workspace. Clients should pass `useWorkspaceAvenxCore: false`
for untrusted workspaces.

All calls into `avenx-core` go through [`src/avenx/adapter.js`](src/avenx/adapter.js); no other module imports it.

### JavaScript service

Action bodies and template expressions are JavaScript. For them the server hosts TypeScript's language service
([`src/javascript/`](src/javascript)), on which [completion](#javascript-completion), [hover](#hover) and
[signature help](#signature-help) in that JavaScript build.

- **Loaded on demand.** `typescript` is imported on the first JavaScript request, never at startup: a server that is
  only asked about markup never loads it. The log says which TypeScript was loaded (`info`) and how long each request
  took (`debug`).
- **Which TypeScript.** The one bundled with the server, or the project's own when it has one of the same major
  version or newer. With `useWorkspaceAvenxCore: false` the workspace's TypeScript is never loaded, since loading it
  runs its code. `avenx/status` reports the version and source per project.
- **What it sees.** Each component or page as a generated JavaScript file next to the real one
  (`counter.component.js.__ax.js`), so its `import` lines resolve to the bridges and modules on disk. Only the
  `es2023` library is loaded (no DOM, no Node), plus a declaration file of what avenx-core provides at run time:
  `console`, `$emit`, `$refs`, the bare helpers (`$route`, `$watch`, …) and the globals avenx-core allows.
- **Memory.** One service per project; the services of one TypeScript share their parsed library files. A project
  without an open document for 5 minutes loses its service, as does a removed project or one whose
  `avenx.config.json` changes; the next request makes a new one.
- **Errors.** A cancelled request is answered with `RequestCancelled`. If TypeScript throws, the request is answered
  with an LSP error and the next one gets a new service.

### Initialization options

| Option                  | Values                           | Default |
| ----------------------- | -------------------------------- | ------- |
| `logLevel`              | `error`, `warn`, `info`, `debug` | `info`  |
| `useWorkspaceAvenxCore` | `true`, `false`                  | `true`  |

Log messages are sent as `window/logMessage`. Per-request traces are sent as `$/logTrace` and follow the client's
trace setting (`initialize.trace` and `$/setTrace`).

### Settings

Editor settings, section `avenx`. The server reads them per workspace folder with `workspace/configuration`
(`scopeUri` = the folder of the file), or takes them from `workspace/didChangeConfiguration` when the client cannot be
asked. A change applies without a restart. A missing value, or one of the wrong type, takes the default, so a client
that sends nothing gets the defaults.

| Setting                                | Default       | Purpose                                                                                     |
| -------------------------------------- | ------------- | ------------------------------------------------------------------------------------------- |
| `avenx.diagnostics.enable`             | `true`        | All diagnostics of the server. Off: nothing is checked, and what was shown is removed       |
| `avenx.diagnostics.debounceMs`         | `150`         | Milliseconds between the last edit and the check (≥ 0)                                      |
| `avenx.diagnostics.accessibility`      | `true`        | Accessibility checks (see [Diagnostics](#diagnostics))                                      |
| `avenx.diagnostics.componentTagNaming` | `true`        | Component tag casing check (see [Diagnostics](#diagnostics))                                |
| `avenx.diagnostics.typeCheck`          | `"off"`       | `off`, `warning` or `error`: TypeScript's type errors (see [Type checking](#type-checking)) |
| `avenx.diagnostics.css`                | `true`        | CSS validation of stylesheets and `style` attributes (see [CSS](#css))                      |
| `avenx.completion.snippets`            | `true`        | Completions with tab stops and placeholders. Off: the same items, inserted as plain text    |
| `avenx.format.enable`                  | `true`        | `textDocument/formatting`. Off: formatting requests return no edit                          |
| `avenx.coreResolution`                 | `"workspace"` | `workspace` or `bundled` avenx-core. Not read here: see below                               |
| `avenx.trace.server`                   | `"off"`       | `off`, `messages`, `verbose`. Handled by the client (`$/setTrace`), not read by the server  |

- **`avenx.coreResolution`** decides which avenx-core loads the projects, so it cannot change while the server runs.
  The client sends it as `initializationOptions.useWorkspaceAvenxCore` (`bundled` → `false`) and restarts the server
  when it changes. In an untrusted workspace the client always sends `false`.
- **Renamed settings.** The VS Code extension still accepts `avenx.enableDiagnostics` and `avenx.diagnosticDelay`
  (deprecated, removed in its next major version). It resolves each value as "new name if set in any scope, else old
  name, else default" and answers `workspace/configuration` with the new names. The server knows only the new names.
- **Project rules** such as warning severities belong in `avenx.config.json` (`warnings`), not in editor settings, so
  that the CLI, CI and every editor report the same.

### Diagnostics

The server reports what `avenx check` reports, for the text in the editor, including unsaved changes:

- While you type, it re-checks the edited component or page and its stylesheet. Checks are debounced: by default
  150 ms after the last edit, configurable through `avenx.diagnostics.debounceMs` (see [Settings](#settings)).
- On open, on save and when the project changes, it runs the whole `avenx check`. Some findings only show up for the
  whole application (Atlas, Rewind), and other files such as bridges and guards are covered there.
- The `warnings` overrides in `avenx.config.json` apply. A warning set to `off` is not shown, one set to `error` is
  shown as an error.
- Every diagnostic has `source: "avenx"`, the `AVX_…` code and a link to its documentation. Remedies the message does
  not already state go into `relatedInformation`.
- Style compiler problems are shown in the `.component.css` / `.page.css` file.
- A component or page and its stylesheet are checked together. Editing one re-checks the other, also when the other
  changed on disk and is not open. avenx-core reports these findings per component, without an exact position; the
  server keeps its codes and puts them where they belong:

  | Code      | Finding                                                          | Shown                                                       |
  | --------- | ---------------------------------------------------------------- | ----------------------------------------------------------- |
  | `AVX_W49` | `@css name` / `<@css name />` names a block the stylesheet lacks | Warning at each use of the name in the template             |
  | `AVX_W55` | A block in the stylesheet that no element uses                   | Hint over the whole block, greyed out (`Unnecessary`)       |
  | `AVX_W46` | A component tag that is not registered, built in or HTML/SVG     | Warning at the tag; built-ins such as `<VirtualList>` never |

  `<@global>` sections declare no blocks and are never reported. The server defines no codes of its own (`AVX_LS*`)
  for these: avenx-core has a code for each. It has its own codes only where avenx-core has none, see
  [Codes of the server](#codes-of-the-server).

- A syntax error in an `<action>` or `<resource>` body is shown at its exact position while typing (`AVX_LS01`).

- Diagnostics are pushed (`textDocument/publishDiagnostics`). Clients that support it pull them instead
  (`textDocument/diagnostic`).

The static checks of `avenx-core/tooling`, which the ESLint rules `template-accessibility` and `component-tag-naming`
use, run along with the check of a component or page, so they work without configuring ESLint:

| Setting                                | Default | Check                                                                                                       |
| -------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `avenx.diagnostics.accessibility`      | `true`  | Accessibility (`AVX_W65`…`AVX_W75`), on the exact element                                                   |
| `avenx.diagnostics.componentTagNaming` | `true`  | Component tags in the wrong casing (`<userCard>` for `user-card.component.js`), code `component-tag-naming` |

The settings are read with `workspace/configuration` per workspace folder and apply on `workspace/didChangeConfiguration`,
without a restart. The compiler reports the same accessibility findings itself (avenx-core after 1.0.0-rc.1); a finding
both report is shown once. The accessibility checks need an avenx-core that has `findAccessibilityIssues` (not
1.0.0-rc.1). The `warnings` overrides of `avenx.config.json` apply to them as well.

`avenx-core` has no in-memory check API yet (#5), so the server runs the compiler with the open documents laid over
the file system for the duration of a check (see [`src/avenx/check.js`](src/avenx/check.js)). Nothing is written to
disk.

To compare the server with `avenx check --json` on every avenx-js test fixture, run the opt-in parity test against an
avenx-js checkout:

```sh
AVENX_JS_DIR=../avenx-js npx vitest run parity
```

#### Codes of the server

The server reports these where avenx-core has no code of its own. They have `source: "avenx"` like every other
diagnostic, are not part of `avenx check`, and are turned off with `avenx.diagnostics.enable`.

| Code       | Severity | Finding                                                                                     |
| ---------- | -------- | ------------------------------------------------------------------------------------------- |
| `AVX_LS01` | Error    | The body of an `<action>` or `<resource>` is not valid JavaScript, so the build would fail. |

**`AVX_LS01`**: an action or resource body is ordinary JavaScript, which the build parses; one that does not parse
fails the build with an error about the component, not the line. The server parses each body as the build does, with
the parser of the project's avenx-core (its own JavaScript parser on avenx-js main, acorn in 1.0.0-rc.1) and the same
options: strict mode (the bundle is `'use strict'`, so `with` and legacy octal literals are errors), `await` and
`return` allowed at the top level. A `<resource>` body that is a single expression is read with the `return` the
compiler adds. The diagnostic marks the token the parser stopped at, with the parser's message; only the first error
of each body is reported, and none for an `<action>` without a name (the compiler skips it) or a body without its
close tag. When avenx-core reports an error inside the same body itself, the server does not report it a second time.
Template expressions are not affected: avenx-core reports those (`AVX_R32`). An avenx-core that has neither parser
gets no `AVX_LS01` diagnostics.

#### Type checking

With `avenx.diagnostics.typeCheck` set to `warning` or `error` (default `off`), the server also reports TypeScript's
type errors in `<action>` / `<resource>` bodies and expressions of the open components and pages: a method that does
not exist (`"abc".foo()`), a wrong argument (`Math.max(1, 'x')`), a misspelled member of a bridge or module, a value
of another type assigned to a state key. They come from the [JavaScript service](#javascript-service), with
`source: "avenx(ts)"` and code `TS<number>` (`TS2339`), with the chosen severity, on the same debounce as the other
diagnostics, and stop when the text changes again. The setting changes without a restart; `avenx.diagnostics.enable`
turns them off too. The first check after switching it on loads TypeScript, which takes a moment.

They are not avenx-core checks: `avenx check` and the build do not report them, and the "Disable … in
avenx.config.json" quick fix is not offered for them. To silence one line, put `// @ts-ignore` or
`// @ts-expect-error` before it in the action body, as in any JavaScript file.

Types are inferred: a state key's from its initial value (`count="0"` is a `number`; an empty `[]` or `{}` takes
anything), a prop is `any`, a bridge's or module's from its code and JSDoc. Only diagnostics in the user's code are
reported, none in what the server generates around it. These codes are never reported
([`src/javascript/suppressed.js`](src/javascript/suppressed.js)):

| Code     | Why                                                                                         |
| -------- | ------------------------------------------------------------------------------------------- |
| `TS2304` | "Cannot find name": avenx-core reports an undeclared name in an expression as `AVX_W03`     |
| `TS2552` | "Cannot find name … Did you mean …?": the same                                              |
| `TS2684` | The `this` of a bare action call (`@click="reset()"`): avenx-core binds it to the component |

Implicit `any` (`TS7005`, `TS7006`, `TS7031`, …) is not checked at all: action bodies are untyped JavaScript.

### Performance

Budgets (NFR-2): diagnostics of a 300-line component in < 200 ms, completion in < 50 ms (p95), first diagnostics
< 1 s after the start on a 200-component project, and no memory growth per edit. For the JavaScript service: the
first answer (TypeScript loading included) in < 700 ms, one after an edit in < 20 ms, < 80 MB of heap per project.
The [benchmarks](../../benches) measure them in CI and fail beyond +20 %.

- **What runs where.** The check of the component you type in runs on the main thread and takes tens of
  milliseconds. The whole-project check (`avenx check`, which compiles every file) runs in a worker thread
  ([`src/avenx/projectChecks.js`](src/avenx/projectChecks.js)), so requests and unit checks are answered while it
  runs. A project check superseded by a newer one of the same project is dropped, queued or running. If the worker
  cannot be started or cannot load avenx-core, project checks fall back to the main thread.
- **Less work per keystroke.** A unit check checks the bridge imports of its own file only (avenx-core's
  `processBridges` otherwise reads every component and page) and takes the registered component names from the
  server's component registry instead of walking `src/components` and `src/pages`. The parity test above confirms
  the findings stay those of `avenx check`.
- **Caches.** Regions and parse results are cached per document version; an old version's are released with it.
- **Outdated requests.** A request the client cancels (`$/cancelRequest`) is answered with `RequestCancelled`, and
  a `textDocument/*` request whose document changed while it ran with `ContentModified`, so no result for an old
  version is sent. Pulled diagnostics and formatting are excepted: they are answered for the current text.
- **Fuzzing.** Random edits of real components (a fast-check property test,
  [`test/fuzz/edits.fuzz.test.js`](test/fuzz/edits.fuzz.test.js)) must never crash the server or fail a request with
  an internal error. It runs a few cases with every test run and 2000 nightly.

### Completion

In `.component.js` and `.page.js` files:

- At the top level, outside any element: the declarations `<state>`, `<computed>`, `<action>`, `<resource>` and
  `<contract>` as snippets (no second `<state>`: only the first is read), and the template blocks.
- In the template, after `<` or `<@`: the blocks `<@if>`, `<@elseif>`, `<@else>`, `<@for>`, `<@empty>`, `<@defer>`,
  `<@placeholder>`, `<@loading>`, `<@suspense>`, `<@errorBoundary>`, `<@deadlock>`, `<@fallback>`, `<@css />` and
  `<slot>`, with their closing tag. `<@elseif>` / `<@else>` and `<@empty>` have none: `</@if>` and `</@for>` close them.
- In a declaration's open tag: its attributes; in `<action name="…">` the lifecycle actions, in `onConflict="…"` its
  values.
- On template elements: the events (`@click`, `@input`, …) and directives (`data-ax-show`, `data-ax-bind`, …,
  `data-ax-ref`).
- In expressions (`{{ }}`, `@click="…"`, `data-ax-*="…"`, `<computed value="…">`, `<@if (…)>`, `<@for …>`): the
  component's state keys (with their initial value), computed values, actions (as `reset()`), resources, the
  variables of the enclosing `<@for>` blocks and `index`, `event` in event handlers, and the helpers (`$emit`,
  `$refs`, …). `data-ax-bind` offers only state keys.
- After `state.` / `this.state.`, `$refs.` / `this.$refs.` (the template's `data-ax-ref` names) and `this.`: their
  members, in expressions and in action bodies.
- In the template, after `<`: the project's components with their registered casing (`<UserCard />`), and the
  framework's built-ins (`<VirtualList />`, from avenx-core's `builtinComponents.js`). Pages are not offered.
- In a component's open tag: the props it reads (`props.name` / `this.props.name` in its file) that the tag does not
  pass yet. Avenx has no prop declarations, so what a child reads is what it takes.
- After `@css ` (`<p @css |>`) and `<@css |`: the block names of the companion `.component.css` / `.page.css`.

In `.component.css` and `.page.css` files, between sections: `<@css>` and `<@global>` as snippets. Inside a section,
after `@`: the [design tokens](#design-tokens-def) of the whole project (`@primary`), with their value and the
stylesheet that declares them; a color value comes as a color item, so VS Code shows its swatch. Not right after
`@def`, where a new name is declared.

Components, props and blocks are read on every request: from the component registry, the open documents and the
files on disk. A new component file is offered once the file watcher reports it (or as soon as it is open), and a
block as soon as it is typed into the open stylesheet.

Tags, attributes, lifecycle actions and helpers come from the project's avenx-core (the VS Code html-data it ships,
`LIFECYCLE_HOOK_KEYS`, `BARE_DOLLAR_HELPERS` and `THIS_ONLY_DOLLAR_MEMBERS`). What a version lacks comes from
[`src/avenx/language-metadata.json`](src/avenx/language-metadata.json), a copy from avenx-js main.

Typing the `>` of `<@if …>`, `<@for …>`, `<action …>` and the other tags with a body adds the closing tag when the
document lacks one (`textDocument/onTypeFormatting`). VS Code applies it only with `editor.formatOnType` on.

#### JavaScript completion

In `<action>` and `<resource>` bodies and in expressions, TypeScript's completions ([JavaScript
service](#javascript-service)) are added to the ones above: members after `.` (`console.`, `items.` → `map`,
`filter`, …; a `<@for>` variable's properties; the exports of an imported bridge or module), the ES2023 globals
(`Math`, `JSON`, `Date`, …) and the component's names. Where both offer a name, the Avenx item is kept. Type and
JSDoc of a TypeScript item are fetched when the item is selected (`completionItem/resolve`).

Only what avenx-core lets the place use is offered:

- In action and resource bodies, which reach the page's globals, also the browser APIs (`fetch`, `window`,
  `setTimeout`, `localStorage`, …), but never `eval` or `Function`.
- In expressions, only the globals of avenx-core's `ALLOWED_GLOBALS` (`Math`, `JSON`, `console`, …) and the helpers;
  `fetch`, `window`, `Reflect`, `Symbol` and the like are refused there at run time and not offered. No statement
  keywords (`if`, `const`, `return`, …) and no `await`: an expression is not a statement.
- Never TypeScript's list of every word of the file, nor the names of the generated file.

The first JavaScript request of a session starts loading TypeScript and is answered with the Avenx items alone, so
typing never waits for it; the next ones include TypeScript's. `avenx.completion.snippets` applies to TypeScript's
items too.

### Hover

In `.component.js` and `.page.js` files:

- Declaration tags, template blocks (`<@if>`, `</@if>` too), events and `data-ax-*` directives: their description and
  a link to their page on docs.avenx-js.com.
- A name in an expression (and after `state.` / `this.` / `$refs.` in action bodies):
  - a state key: its type and initial value, `count: number = 0`. The type is how the compiler coerces the value
    (avenx-core's `readStateValue`), or the `@type` of a JSDoc comment before the key in `<state>`, whose description
    is shown too;
  - a computed value: its expression;
  - an action: its signature (`greet(...args)` when the body reads `args`) and first lines;
  - a resource: its handler (or body) and `pollInterval`;
  - loop variables and refs.
- A child component tag: its file, its state and the props it reads; for built-ins, their documentation page.
- The block name of `@css name` / `<@css name />`: the block's rules from the companion stylesheet.
- An imported bridge (`import session from '../global/session.bridge.js'`), in the import and where the template or
  an action uses it: its file, state keys, getters and actions. A member (`session.signedIn`, `session.signIn()`):
  `(bridge state) session.signedIn: boolean = false` (the type from a JSDoc `@type`, else from the literal),
  `(bridge getter)` or `(bridge action) session.signIn(user)`, with the JSDoc description. Other imports show the file
  they come from. Imports in `*.app.js`, bridges and guards show the same.

In every Avenx file, a diagnostic code (`AVX_W29`, also in comments) shows its `avenx explain` entry: summary, common
causes, how to fix it and its documentation. Hovering a diagnostic adds the entry of its code to whatever else is
shown. The catalogue is loaded from the project's avenx-core on its own, without the compiler.

In action and resource bodies and expressions, TypeScript's type and JSDoc ([JavaScript service](#javascript-service))
for every other name, in a `js` code block: `items.length` → `(property) Array<…>.length: number`, `console.log` →
its signature, a bridge function → its JSDoc. For a computed value or an action the Avenx hover above gets the
inferred type appended (`total: number`, `load(event: any): Promise<void>`) unless it shows that already.

In `.component.css` and `.page.css` files, a [design token](#design-tokens-def) (`@primary`, or its name after
`@def`): its value, a swatch when it is a color, and the stylesheets that declare it.

Hovers are Markdown, or plain text when the client's `hover.contentFormat` prefers it.

The documentation pages come from the html-data `references` where an avenx-core ships them, else from the `docs`
list in [`src/avenx/language-metadata.json`](src/avenx/language-metadata.json).

### Signature help

Inside the parentheses of a call in an action or resource body or an expression (`Math.max(`, `items.slice(0, `, an
action or a bridge function): its parameters, with the one being typed highlighted, from TypeScript. `(` and `,` open
or update it, `)` moves to the enclosing call.

### Navigation

Go to definition, find references and document highlights work on:

| Symbol            | Declaration                                              | Uses                                                    |
| ----------------- | -------------------------------------------------------- | ------------------------------------------------------- |
| State key         | its attribute in the first `<state>`                     | expressions; `state.x` / `this.state.x` in actions too  |
| Computed value    | `<computed name="…">`                                    | expressions, `state.x`, `this.x`                        |
| Action, resource  | `<action name="…">`, `<resource name="…">`               | expressions, `this.x`                                   |
| Ref               | `data-ax-ref="…"`                                        | `$refs.x`, `this.$refs.x`                               |
| `<@for>` variable | its name in the `<@for>` header (`index`: the tag)       | expressions inside that `<@for>`                        |
| Style block       | `name {` in the companion `.component.css` / `.page.css` | `@css name` and `<@css name />` in the template         |
| Component         | its `.component.js` file                                 | `<Name …>` / `</Name>` in every template of the project |
| `@def` token      | `@def name …;` in the `<@global>` of every stylesheet    | `@name` in the sections of every stylesheet             |

Names resolve like completion and hover: a `<@for>` variable shadows the component's names, and bare names in action
bodies are JavaScript's. Strings and comments are skipped. Highlights mark declarations as writes. Go to
implementation on a component tag opens the component's stylesheet.

Component tags are matched with their registered casing (`<UserCard>`), as the compiler does: `<user-card>` is an HTML
element, not a component.

Go to definition also follows imports, in components, pages, `*.app.js`, bridges and guards:

| From                                                     | To                                                                         |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| The specifier (`'../global/session.bridge.js'`)          | the start of the module                                                    |
| An imported name, in the import or where it is used      | `export default`, or the `export function/class/const …` of a named import |
| A bridge member (`session.signedIn`, `session.signIn()`) | the member's key in the bridge (state key, getter, action)                 |

Only relative specifiers are followed (`./x`, `./x.js`, `./x/index.js`); packages are not. Which imports are bridges
and what they declare comes from the compiler's `BridgeParser.js`. A name the component declares itself (state,
`<@for>` variable, …) wins over an import of the same name, and members of members (`session.user.name`) are not
followed. Find references and rename do not cover bridge members.

In action and resource bodies and expressions, where the above finds nothing, go to definition asks TypeScript
([JavaScript service](#javascript-service)): a name from a plain module or a package (`formatDate`, the member
`utils.formatDate` of `import * as utils`, `pad` from `node_modules`) opens at its `.js` or `.d.ts`. Go to type
definition (`textDocument/typeDefinition`) does the same for the name's type. Neither opens the TypeScript libraries
(`Math.max`) or the server's ambient declarations (`console`); the first such request may take a moment while
TypeScript loads.

### Rename

Rename works on every symbol of the navigation table and changes its declaration and all uses found by find
references. `textDocument/prepareRename` refuses anything else with a reason (also `index` of a `<@for>`, a block the
stylesheet does not declare, and built-in components).

The new name is checked first:

- State keys, computed values, actions, resources, refs and loop variables: a JavaScript identifier that is not a
  reserved word or a name Avenx puts in scope (`state`, `props`, `event`, `args`, …), and not taken by another
  declaration of the component. An action cannot become a lifecycle action.
- Style blocks: letters, digits, `-` and `_`, starting with a letter or `_`, and not declared yet.
- `@def` tokens: letters, digits, `-` and `_` (a leading `@` is dropped), not a standard at-rule (`media`,
  `keyframes`, …) and not declared by any stylesheet of the project yet.
- Components: PascalCase with one capital per word (`ProfileCard`), whose file name (`profile-card.component.js`)
  registers that name; not a built-in, `Component` or an existing component or page.

Renaming a component renames its `.component.js`, `.component.css` and colocated `.component.test.js`, and its folder
when the folder is named after it (as `avenx generate component` lays it out). It updates every tag in the project and
the test's import and component name. The edit uses `documentChanges`: text edits first (on the old file names), then
the file operations. Clients that cannot rename files (`workspace.workspaceEdit.resourceOperations`) get an error for
components; other renames fall back to `changes`.

#### Moving and renaming files

The server follows renames and moves in the explorer (`workspace/willRenameFiles`) of Avenx files
(`*.{component,page,app,bridge,guard}.js`, `*.{component,page}.css`) and of folders. The suffixes come from the file
kinds the server detects, so the two lists cannot drift. Before the files move, it returns one edit with:

- **Imports into the moved files**: every relative import of the project's components, pages, app files, bridges and
  guards that resolves to a moved file (a folder: any file below it) gets the new path. This covers what VS Code's
  own TypeScript does not, since it updates imports only in `javascript` documents.
- **Imports out of the moved files**: when a module's folder changes, its own relative imports are rewritten so they
  point to the same files, also to files moved in the same batch.
- **Tags**: a `.component.js` whose new file name registers another name gets every tag and its colocated test
  updated, as with rename.
- **The stylesheet**: a `.component.js` / `.page.js` renamed or moved without its `.component.css` / `.page.css` takes
  it along (a rename file operation), since the compiler pairs them by name. Only for clients that can rename files
  (`workspace.workspaceEdit.resourceOperations` with `rename`); others keep the stylesheet where it is.

Specifiers resolve as for go to definition (as written, with `.js`, or a folder's `index.js`) and keep their style:
with or without `.js`, a folder for its `index.js`, `/` separators, `./` for siblings. Package specifiers
(`avenx-core/runtime`), imports in comments and broken imports are left alone, as are files outside the project,
below `node_modules` or in its `distDir`, and in nested projects. Each specifier is edited once.

The stylesheet follows without a setting: avenx-core defines a component as its `.component.js` and `.component.css`
side by side, and `avenx generate` / `avenx destroy` treat the pair as one unit, so a component renamed without its
stylesheet is never what the build expects.

In VS Code, TypeScript updates imports on a move too (`javascript.updateImportsOnFileMove.enabled`), in `javascript`
documents: app files, bridges and guards, which the extension leaves in the JavaScript language. It asks after the files have moved (`getEditsForFileRename`) and only rewrites imports
that still point to the old path, so the ones the server updated before the move are not edited twice
(`test/navigation/moves.typescript.test.js` checks this against the TypeScript the server ships).

### Linked editing

`textDocument/linkedEditingRange` returns the open and close tag-name ranges when the cursor is on either name, so the
editor can rename both while the user types (`<user-card>` ↔ `</user-card>`, `<@for>` ↔ `</@for>`, `<action>` ↔
`</action>`). Void, self-closing and unterminated tags are ignored. The response includes the word pattern
`[A-Za-z@][\w\-.:@]*` so linking stops on characters that cannot belong to a tag name.

VS Code leaves `editor.linkedEditing` off by default; enable it for the `avenx` language (or set it as a language
default in the extension) to use this.

### Document links

`textDocument/documentLink` makes file references clickable (Ctrl+click in VS Code), without asking for a definition
first:

| Where                                                                   | Example                                                          | Opens              |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------ |
| `import … from '…'` in components, pages, app files, bridges and guards | `'../global/session.bridge.js'`                                  | the module         |
| `src`, `href`, `srcset` in templates; `url(…)` in `style`               | `<img src="./logo.svg">`                                         | the file           |
| `url(…)` in `*.component.css` / `*.page.css`                            | `background: url('./bg.png')`                                    | the file           |
| Path settings of `avenx.config.json`                                    | `srcDir`, `distDir`, `templatesDir`, `server.cert`, `server.key` | the folder or file |

A reference is linked only when its target exists (an open, unsaved document counts), so a missing import stays plain
text; the diagnostics report it. Imports resolve like go to definition (`./x`, `./x.js`, `./x/index.js`); asset URLs
resolve against the file's folder, without query and fragment. Not linked: package specifiers
(`'avenx-core/runtime'`, go to definition handles them), URLs with a scheme (`https:`, `data:`, editors link those
themselves), root-relative URLs (`/logo.svg`) and values with an expression (`src="{{ dynamicSrc }}"`). Clients with
`tooltipSupport` get `Open <path>`, relative to the project.

Links are cached per document version until a file or folder is created or deleted (watched-file events), a document
is opened or closed, or a project changes. LSP has no refresh request for document links, so an editor shows the new
links the next time it asks: after an edit, or when the file is shown again.

### Design tokens (`@def`)

Stylesheets declare design tokens in their `<@global>` section and use them in any rule:

```css
<@global>
  @def primary #6366f1;
</@global>

<@css>
  button {
    background: @primary;
  }
</@css>
```

The server reads them as avenx-core does: a declaration is `@def name value;` inside the first `<@global>` of a
stylesheet, a use is `@name` not followed by a letter, digit, `-` or `_`, and the standard at-rules (`@media`,
`@keyframes`, `@font-face`, …) are never tokens. Tokens are project-wide: every stylesheet of a component or page
can use what any other declares. When several stylesheets declare a name, the build keeps the value processed last;
the server takes the last in path order (components before pages), which is the compiler's order where directories
list sorted. Definition lists every declaration, and the hover names every declaring stylesheet.

The tokens are indexed per project from the open stylesheets and the files on disk, and the index follows edits,
file watcher events and registry changes. Completion, hover, navigation, rename, semantic tokens, the `AVX_W58` quick
fixes and workspace symbols use it. `AVX_W58` (unresolved token, reported by avenx-core versions that have it) is
placed on the token in the stylesheet, since avenx-core counts lines in the CSS after substitution.

### CSS

In the `<@css>` and `<@global>` sections of a stylesheet and in static `style="…"` attributes of a template, the
server offers what a plain `.css` file gets, from [`vscode-css-languageservice`][css-service] (the CSS support of VS
Code itself):

| Feature                                                                  | Request                                                        |
| ------------------------------------------------------------------------ | -------------------------------------------------------------- |
| Property, value and at-rule completion (`disp` → `display`, `display: `) | `textDocument/completion`, after the Avenx items               |
| Property and at-rule documentation with browser support                  | `textDocument/hover`, where there is no Avenx hover            |
| Color swatches and the color picker                                      | `textDocument/documentColor`, `textDocument/colorPresentation` |
| Validation (unknown property, missing `;`, empty rule, …)                | diagnostics with source `avenx(css)`                           |

- **How it reads them.** Each request works on a virtual CSS text of the file with the same length and lines, in
  which everything that is not CSS is blank ([`src/css/virtualCss.js`](src/css/virtualCss.js)): no offset mapping is
  needed. In a stylesheet, the section tags and the `@def` declarations are blanked, and a token reference
  (`@primary`) is read as an identifier of the same length. A static `style="color: red"` is read as the rule
  `x{color: red}` in place of `="…"`; a value with `{{ }}` is left out. Avenx block names (`container {`) are type
  selectors to the service, which accepts them.
- **Tokens.** No CSS diagnostic is reported on a token reference. After `@`, completion offers the tokens and the
  at-rules (`@media`), not values. Hover on a token is the Avenx one (its value and where it is declared).
- **Colors.** Literals and the values of `@def` declarations get a swatch; a token reference shows the color of the
  value that wins. Picking a color on a reference never replaces the reference: when the winning declaration is in
  the same stylesheet, its value changes (in the notation it is written in), otherwise nothing does.
- **Validation** runs with the unit check and can be turned off with `avenx.diagnostics.css`. A finding on a line
  where `avenx check` reports something is dropped, so the same problem is not shown twice. `style=""` is not an
  empty rule.
- **Preprocessors.** With `style.preprocessor` set to `scss` in `avenx.config.json` (a `${NAME}` placeholder is read
  from the environment, as avenx-core does), stylesheets are read with the SCSS service, with `less` with the LESS
  one, otherwise as CSS (`postcss` included). The indented `sass` syntax has no service, so those stylesheets get none
  of these features. `style` attributes are always CSS.
- **Loaded on demand.** The package is imported by the first request that needs it, never at startup, and not for a
  file without CSS. Only [`src/css/registry.js`](src/css/registry.js) imports it.
- **VS Code.** Its own CSS support only runs in `css`, `scss` and `less` documents, never in embedded regions of
  `avenx` ones. Its default color decorators (`editor.defaultColorDecorators`, `auto`) only show where no color
  provider answers, so the swatches are not doubled unless that setting is `always`.

[css-service]: https://github.com/microsoft/vscode-css-languageservice

### Outline, folding and selection

The outline (`textDocument/documentSymbol`, hierarchical when the client supports it) of a component or page lists
`State` with its keys, each computed value, action (lifecycle actions as events), resource and the contract, then
`Template` with its blocks (`@if user.admin`, `@for item in items`, `@else`, …) and component tags nested as written.
`<@else>` / `<@elseif>` and `<@empty>` are siblings of their `<@if>` / `<@for>`. A stylesheet has one symbol per
`<@css>` section, with its blocks inside, and one per `<@global>` section.

`workspace/symbol` finds the components, pages, actions and [design tokens](#design-tokens-def) (`@primary`, as
constants, one per declaration) of every project (matched as a case-insensitive subsequence: `uc` finds `UserCard`).

Folding ranges cover declarations over several lines (action and resource bodies, a multi-line `<state>`), template
elements and blocks (each `<@if>` arm on its own), long self-closing tags, comments, and the sections and blocks of a
stylesheet. The closing tag stays visible. Expand selection steps from the word to the expression, the attribute, the
open tag, each enclosing element, the region and the document.

### Semantic tokens

`textDocument/semanticTokens/full`, `…/full/delta` and `…/range` add what the TextMate grammar (`source.avenx`)
cannot know: which name is a state key, which an action. Names resolve as for completion and navigation; an unknown
name, a `$refs` entry or JavaScript's own names get no token. Legend:

| Token type     | Marks                                                       | Super type  | TextMate scope (extension)                        |
| -------------- | ----------------------------------------------------------- | ----------- | ------------------------------------------------- |
| `stateKey`     | a key of `<state>` and its uses (`count`, `state.count`)    | `property`  | `variable.other.property.state.avenx`             |
| `computed`     | a computed value                                            | `property`  | `variable.other.constant.property.computed.avenx` |
| `action`       | an action (`reset`, `this.reset`)                           | `method`    | `entity.name.function.action.avenx`               |
| `resource`     | a resource                                                  | `property`  | `variable.other.property.resource.avenx`          |
| `loopVariable` | the variable of a `<@for>`                                  | `parameter` | `variable.parameter.loop.avenx`                   |
| `component`    | a component tag (`<UserCard>`)                              | `class`     | `support.class.component.avenx`                   |
| `controlFlow`  | `@if`, `@for`, `@else`, … and `in` / `of` in a loop         | `keyword`   | `keyword.control.compiler.avenx`                  |
| `styleBlock`   | a block of the stylesheet (`@css title`, `title { … }`)     | `class`     | `entity.other.attribute-name.class.css.avenx`     |
| `directive`    | the `@css` attribute and element, `data-ax-*` attributes    | `decorator` | `entity.other.attribute-name.data.avenx`          |
| `variable`     | a design token in a stylesheet (`@def primary`, `@primary`) | (standard)  | the theme's own                                   |

| Modifier         | Marks                                                                    |
| ---------------- | ------------------------------------------------------------------------ |
| `declaration`    | where the name is declared (`<state>` key, `name="…"`, the loop binding) |
| `readonly`       | every computed value and design token                                    |
| `defaultLibrary` | a built-in component (`<VirtualList>`)                                   |

Event attributes (`@click`) stay with the grammar. The VS Code extension maps the types to the scopes above through
`semanticTokenScopes`, so themes that only know TextMate scopes color them as well.

### Formatting

`textDocument/formatting` formats components, pages and their stylesheets as `avenx format` does: Prettier with
avenx-core's plugin (`avenx-core/tooling/prettierPlugin`), so the result is the same as the CLI's for the same file.

- Prettier is the project's (version 3 or later) when installed, otherwise the one bundled with the server. The
  plugin is the project's avenx-core's, falling back to the bundled avenx-core's.
- The project's `.prettierrc` (any form Prettier reads) and `.editorconfig` apply, as with the CLI. The editor's tab
  settings in the request do not, since `avenx format` would not see them either.
- Files matched by the project's `.prettierignore` or `.gitignore` are left alone.
- With `useWorkspaceAvenxCore: false` (untrusted workspace) neither the project's Prettier nor a config file that is
  code (`.prettierrc.js`, `prettier.config.mjs`, …) is loaded.
- A file Prettier cannot format gets no edit. When the reason is a syntax error in the file (an unclosed tag, a
  half-typed expression), nothing else happens: the diagnostics already show it, and format on save stays quiet while
  you type. The failure is logged at level `debug`.
- Any other failure (avenx-core's plugin cannot be loaded or fails, the `.prettierrc` is invalid, a Prettier plugin it
  lists is missing) is logged as a warning with its stack and shown as an error message, once per project and reason:
  further requests that fail the same way show nothing, until a file of the project is formatted successfully. Clients
  that support `window/showMessageRequest` get the message with a _Show Output_ action; choosing it sends
  `avenx/showOutput` (see [Status for clients](#status-for-clients)). Other clients get `window/showMessage`.
- An edit is never sent for a document that changed while it was formatted.

`textDocument/rangeFormatting` is not advertised: the plugin's parsers do not support ranges.

avenx-core 1.0.0-rc.1's plugin fails on every template (its HTML printer skips Prettier's own preprocessing), in
`avenx format` as well; until that is fixed upstream only stylesheets are formatted, and templates report the error.

### Code actions

Quick fixes (`quickfix`) for the diagnostics of a component or page:

| Diagnostic                                      | Fix                                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| `AVX_W49` style block missing in the stylesheet | Create block `name` in `x.component.css` (creates the stylesheet if there is none)    |
| `component-tag-naming`                          | Rename to `<Expected>` (open and close tag)                                           |
| `AVX_W03` undeclared name                       | Create `<action name="…">` when the template calls it, else add it to `<state>`       |
| `AVX_W28` second `<state>`                      | Merge into first `<state>` (keys the first has keep its value), remove the later ones |
| `AVX_W65` `<img>` without `alt`                 | Add `alt=""` (decorative image)                                                       |
| `AVX_W70` positive `tabindex`                   | Set `tabindex="0"`                                                                    |
| `AVX_W72` / `AVX_W73` unknown role / attribute  | Take the role or attribute the message suggests ("Did you mean …"), when it names one |
| `AVX_W58` unresolved `@def` token               | Replace it with the token the message suggests; Declare `@name` in `<@global>`        |
| any `AVX_W…`                                    | Disable `AVX_W…` in `avenx.config.json` (`"warnings": { "AVX_W…": "off" }`)           |

The other accessibility findings need a decision (a label text, a role and a keyboard handler) and get no fix. A new
style block contains `--name: initial;`, which styles nothing: avenx-core drops a block without declarations and
would report `AVX_W49` again.

Refactorings (`refactor.extract`) of a selection:

- **Extract into `<computed>`**: a value expression (an interpolation, a binding or an `@if` header; not an event
  handler) becomes `<computed name="extractedValue" value="…" />`. Not offered for an expression that reads a loop
  variable, which a computed value cannot see.
- **Extract into component**: whole sibling elements of the template become `<ExtractedPart />`, in a new
  `extracted-part.component.js` next to the component (or in `components/extracted-part/` when the component has a
  folder of its own, and for pages). What the part reads from the component (state, computed values, resources,
  loop variables) is passed as props, `name="{{ name }}"`, and read as `props.name`. The style blocks it uses move
  to a new `extracted-part.component.css` (copied when the rest still uses them). Not offered when the part calls
  actions or writes state in event handlers, or declares `data-ax-ref`s, since those cannot be passed.

Code actions cannot ask for a name: rename `extractedValue` or `ExtractedPart` with F2 afterwards (renaming a
component renames its files too). Actions that create files need a client with `documentChanges` and the `create`
resource operation; for other clients they are not offered.

## Adding a feature

Features are registered in [`src/features/index.js`](src/features/index.js). The `initialize` capabilities are built
from that list alone, so a capability is advertised only when the feature implementing it is registered. Register
handlers through `context.onRequest` / `context.onNotification`: a thrown error is logged and answered with an LSP
error instead of ending the process.

See the [repository README](../../README.md) for the project goal and roadmap.
