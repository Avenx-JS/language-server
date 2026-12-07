# JavaScript features in action bodies and expressions

Status: accepted and implemented (follow-ups #34–#39) · Spike #20 for "JavaScript in components" (milestone M2) ·
Depends on the region model (#6) · Two [open questions](#open-questions-for-review) still need a maintainer decision

## Decision

Implement **option A**, a virtual JavaScript file per component with the TypeScript language service on it. Ship it
in two steps:

1. **Syntax errors in action bodies, with the build's own parser (option C).** These come first because they are
   small, the compiler misses them today, and they need no new dependency.
2. **Completion, hover and signature help through the TypeScript language service.** It runs on a generated file and
   is loaded only when it is first needed.

Option B (VS Code request forwarding) is rejected. It only works in VS Code, and it would still need the generated
file to know a component's names.

## What the editor has to understand

There are two kinds of JavaScript in a component, and avenx-core treats them differently. Any solution has to follow
those rules, not plain JavaScript's:

| Region                                                                       | What avenx-core runs                                                                                                                                                                                                                                                                                                                                                                                                                | Today in the editor                                                                                 |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `<action>` / `<resource>` body                                               | Full JavaScript, parsed by `lib/compiler/codegen/actions.js` with avenx-core's **own parser** on main (`lib/compiler/parser/js/parser.js`), with **acorn** in 1.0.0-rc.1 (`ecmaVersion: 'latest'`, strict, `allowReturnOutsideFunction`, `allowAwaitOutsideFunction`). **Free identifiers are the component's scope:** `count = 0` writes state. Restricted globals (`window`, `fetch`, `setTimeout`, …) are refused at build time. | Avenx names only. A syntax error is **not reported** by `avenx check` (rc.1 and main, tried below). |
| Template expressions (`{{ }}`, `@click`, `@if`, `data-ax-bind`, `<@for>`, …) | Avenx's own **expression language** (`lib/core/expression/parser.js`): expressions up to arrow functions, no statements, `async`, destructuring or regex literals. Only `ALLOWED_GLOBALS` (`Math`, `JSON`, `console`, …).                                                                                                                                                                                                           | Avenx names only. Syntax errors are reported (`AVX_R32`).                                           |

So the targets differ by region. In both, JavaScript features should offer what the component and the allowed globals
provide, and nothing avenx-core refuses. Syntax errors are missing only for action bodies.

## Options

### A. A virtual file per component and the TypeScript language service (Volar's approach)

The server generates one JavaScript file per component from the region model (#6) and keeps an offset map back to
the component. It runs `typescript`'s `LanguageService` on that file in the server process:

- each state key becomes a `let` with the value the compiler reads (`readStateValue`), so its type is inferred;
- each computed value becomes a `const` of its expression;
- each action becomes a function. Its body, copied verbatim, goes into a function whose `this` is the component.
  Free names resolve to the state `let`s, as in avenx-core;
- template expressions are wrapped the same way. A `<@for>` becomes a `for … of`, so the loop variable gets its type;
- only `lib.es2023` is loaded, not the DOM or Node libraries. Most refused globals then do not exist, and a small
  ambient file declares `console`, `$emit` and `$refs` (`props` is declared in the generated file, see
  [The virtual file as built](#the-virtual-file-as-built)).

Results map back through the offset map. A position in the generated frame maps to the end of the copied span before
it, which is where a parser that ran out of input points.

- **Pros:** real completion, hover, signature help, go-to-definition into imported modules, and later checks
  (`checkJs`), in **every LSP client**. One implementation, owned by the server, in pure JavaScript. It reuses the
  region model and `readStateValue`.
- **Cons:** `typescript` is a 24 MB dependency, and a project costs about 60 MB of memory. The generator has to follow
  avenx-core's scoping rules, and it is code to maintain. TypeScript's parser is not the build's, so syntax errors
  still need the build's parser to match it exactly (see C). In a JavaScript file TypeScript appends every word of the
  file as a `warning` completion; those, the frame's helper names and the refused globals the ES library still declares
  (`eval`, `Function`, `Reflect`, `Proxy`, `Symbol`, `globalThis`) must be filtered out.
- **Effort:** M–L, about 2–3 weeks for completion, hover and signature help in both kinds of region (see the
  follow-ups).
- **Editor coverage:** all LSP clients (VS Code, Neovim, JetBrains via LSP4IJ, Zed, Helix, …).
- **Performance (proof of concept, one component, Node 24, TypeScript 6.0):**
  - cold start to the first completion: **240–680 ms**. Loading TypeScript and parsing `lib.es2023` dominate this;
    it is paid once per server, lazily;
  - after an edit (regenerating the file, syntax diagnostics and a completion): **13–18 ms**;
  - heap: **about 60 MB**.

### B. Request forwarding in VS Code

The VS Code client serves virtual documents with a `TextDocumentContentProvider`. It forwards completion and hover in
JavaScript regions to VS Code's own JavaScript support (`vscode.executeCompletionItemProvider` on the virtual URI)
through the language client's middleware.

- **Pros:** no TypeScript in the server; it uses the user's TypeScript version and VS Code's JavaScript features.
  Little server work.
- **Cons:**
  - **VS Code only.** Every other editor gets nothing, and the server's position is to be editor-neutral.
  - The virtual document still needs the component's names (state, computed values, actions), so the generator from
    A is needed anyway.
  - No diagnostics: VS Code does not publish JavaScript diagnostics for virtual documents.
  - Filtering refused globals has to happen in the client middleware.
  - An extra round trip per request.
  - It depends on the client (#21), which does not exist yet.
- **Effort:** M (client middleware plus the generator).
- **Editor coverage:** VS Code only.
- **Performance:** as fast as VS Code's own JavaScript, plus one round trip.

### C. Syntax only, with the build's parser

Parse each action body with the parser and options avenx-core's action codegen uses, and report what it throws.

> **Changed since the spike:** the spike assumed acorn. avenx-js main no longer parses action bodies with acorn but
> with its own parser (`lib/compiler/parser/js/parser.js`); 1.0.0-rc.1 still uses acorn. So option C goes through
> avenx-core, not through acorn directly: the adapter loads whichever parser the project's avenx-core uses (see
> [Syntax errors as built](#syntax-errors-as-built)).

- **Pros:**
  - Exactly the parser and options the build uses, so the editor reports what the compiler refuses, no more and no
    less.
  - No new dependency: the parser comes from the project's avenx-core (its own on main, its acorn on rc.1).
  - 0.06 ms per body.
  - Works in every editor.
  - It closes a real gap: `avenx check` does not report a syntax error in an action body today.
- **Cons:** no completion, hover or signature help, which is what users asked for. Template expressions already get
  `AVX_R32`.
- **Effort:** S (1–2 days).
- **Editor coverage:** all LSP clients.
- **Performance:** negligible.

### Comparison

|                        | A: virtual file + TypeScript LS | B: VS Code forwarding | C: build's parser     |
| ---------------------- | ------------------------------- | --------------------- | --------------------- |
| Completion, hover      | yes                             | yes                   | no                    |
| Syntax errors          | yes (use C for parity)          | no                    | yes, exactly as built |
| Knows the component    | yes                             | only via A's file     | n/a                   |
| Refused globals hidden | yes (lib choice and filter)     | in client middleware  | n/a                   |
| Editors                | all                             | VS Code               | all                   |
| New dependency         | `typescript` (24 MB)            | none                  | none                  |
| Cold / warm            | 240–680 ms / ~15 ms             | VS Code's             | <1 ms                 |
| Effort                 | M–L                             | M                     | S                     |

## Proof of concept

[`javascript-poc/poc.mjs`](javascript-poc/poc.mjs) implements option A for one component (a todo list with state,
a computed value, an action, an event and a `<@for>`). It uses the server's region model and the bundled avenx-core.
Run it from the repository root:

```sh
node docs/design/javascript-poc/poc.mjs            # results
node docs/design/javascript-poc/poc.mjs --virtual  # and the generated file
```

Output (abridged):

```text
completion after `console.` (action body):              ["debug","error","info","log","table","warn"]
completion after `item.text.` (template, loop variable): ["includes","slice","split",…,"toUpperCase"]
hover `draft` (action body):                            "let draft: string"
hover `items` (action body):                            "let items: { id: number; text: string; done: boolean; }[]"
hover `open` (template):                                "const open: number"
hover `item` (template):                                "const item: { id: number; text: string; done: boolean; }"
globals offered in an action body:                      ["console","Math","JSON","Date","items","draft","open","$emit"]
restricted globals offered:                             []
syntax errors, at their place in the component:         ["10:11 Identifier expected."]
timing: cold start to first completion 238 ms; edit, regenerate, diagnostics + completion 16 ms
```

The PoC found what the implementation has to handle:

- In a JavaScript file TypeScript appends every word of the file as a `warning` completion. These need filtering.
- The frame's helper functions need a reserved prefix (`__ax`) and a filter.
- `eval` and friends come from `lib.es2023` and need filtering, while `window` and `fetch` are simply not declared.
- A parser that runs out of input points into the frame. Mapping such a position to the end of the copied span before
  it puts the error where the user is typing.
- State types come for free from `readStateValue`. An empty initial value (`items="[]"`) can only give `any[]`, so
  there is no completion on its elements. A JSDoc type on the state key would help there (a later option, not part
  of the follow-ups).

## Syntax errors as built

Follow-up 1 (#34) is
[`packages/server/src/diagnostics/javascript.js`](../../packages/server/src/diagnostics/javascript.js), with the
parser loaded by `loadActionParser` / `AvenxCore#actionParser` in
[`avenx/adapter.js`](../../packages/server/src/avenx/adapter.js). It differs from the issue text in these points:

- **The parser comes from avenx-core.** On main the adapter imports `lib/compiler/parser/js/parser.js` and
  `lib/compiler/parser/resourceBody.js` by file path; on 1.0.0-rc.1, which has neither, it resolves acorn from the
  avenx-core package directory. An avenx-core with neither gets no diagnostics.
- **Strict mode.** The bundle is `'use strict'`, so bodies are parsed as strict code (`with` and legacy octal literals
  are errors). acorn has no option for it, so for acorn a `'use strict';` directive is prepended and offsets are
  shifted back.
- **Resource bodies** are parsed as the compiler sees them, after `resourceBody` (which adds a `return` to a bare
  expression); an error inside what the compiler added lands on the nearest character of the body.
- **Code `AVX_LS01`**, a server code (avenx-core has none), documented in the server README. Only the first error of
  each body; none for an unnamed `<action>` (the compiler skips it), a body without its close tag, or a body where
  avenx-core already reports an error itself.

## The virtual file as built

Follow-up 2 implemented the generator in
[`packages/server/src/javascript/virtualFile.js`](../../packages/server/src/javascript/virtualFile.js), with the offset
map in [`mapping.js`](../../packages/server/src/javascript/mapping.js). The PoC now uses it. It differs from the
sketch above in these points:

- **Frame prefix `__ax_`** (with the underscore). Every name the frame declares starts with it: `__ax_each`,
  `__ax_Component`, `__ax_template_0`, `__ax_action_0` for an action without a usable name.
- **`state` and `props` are declared in the file.** `const state = { count, … }` over the state `let`s, because action
  bodies write `state.count = …` as well as `count = …`; `const props = ({})` typed `Record<string, any>`, so the
  ambient file no longer declares it.
- **`<@for>` iterates `__ax_each(list)`**, a frame helper whose JSDoc return type follows avenx-core's loop: the items
  of an array or other iterable, the entries of a map or object (`[key, value]`), `0 … n - 1` of a number
  (`<@for n in 5>`). A plain `for … of` would type objects and numbers wrongly. The implicit `index` is declared in
  every loop (unless the loop binds that name), and the second name of `(item, i)` as a number.
- **One wrapper function per template region**, `this` typed as the component (`@this {__ax_Component}`). Event
  handlers become `(async (event) => { … })`, because they may be statement lists (`busy = true; save()`); every other
  expression is `void ( … );`. An empty expression gets `undefined`, so `{{ }}` still parses and still maps.
- **Resources** become `async function name() { … }`; actions take `(event)`.
- **Names are declared once.** A second declaration of a name, or one that is not a usable identifier (`data-x`,
  `class`), is not declared, but its expression or body is still copied, under a frame name.
- **The builder** is `CodeBuilder` of `regions/virtual.js` (`append` for frame code, `copy` for verbatim spans), now
  exported.
- **Mapping:** span ends are inclusive both ways; frame positions map to the end of the copied span before them
  without its trailing whitespace (`toSourceNear`); a range that crosses into another span or the frame is clipped to
  its first span.
- **Caching:** per document snapshot (one URI and version), like the region map. The file depends on the component's
  own text only.
- **`export {};` at the end.** It makes the file a module even without `import` lines, so in one TypeScript program
  the state, actions and frame names of one component are not globals visible in another's.

Generating the file takes about 0.1 ms for the slowest fixture component, the 300-line one included (bench case
`virtualFile`, budget 2 ms).

## The TypeScript service as built

Follow-up 3 hosts the language service in
[`packages/server/src/javascript/`](../../packages/server/src/javascript): `service.js` (one project's
`LanguageService` and its host), `registry.js` (services per project, lifecycle), `typescript.js` (which TypeScript,
loading it) and `ambient.js` / `ambient.d.ts` (the ambient file). The `javascript` feature puts the registry into the
feature context as `context.javascript`; the features of follow-up 4 will call `service.request(uri, name, token, run)`.

- **Lazy.** Locating TypeScript reads `package.json` files only; `require` runs on the first `serviceFor`. A test
  runs every existing request against the server and checks that TypeScript is not in the module cache afterwards.
- **Which TypeScript.** `typescript` (`~6.0.3`) is a dependency of the server. A trusted workspace's own TypeScript is
  preferred when its major version is at least the bundled one, the way avenx-core is resolved; with
  `useWorkspaceAvenxCore: false` it is never loaded. `avenx/status` reports `typescript: { version, source, loaded }`
  per project.
- **Generated file names.** `<component>.__ax.js` next to the real file, so imports resolve relative to it. Versions
  are the document version for open components and a counter per disk snapshot for closed ones; other files use their
  modification time.
- **Ambient file.** `ambient.d.ts` (`console`, `$emit`, `$refs`) plus `declare var name: any;` for the bare helpers
  of the project's avenx-core metadata and its `ALLOWED_GLOBALS` (read through the adapter) that `lib.es2023` does not
  declare. `props` stays in the generated file, as above.
- **Shared registry, idle disposal.** One `DocumentRegistry` per TypeScript installation, shared by the services of all
  projects. A service is disposed 5 minutes after its project's last document closed, when the project is removed or
  its configuration changes, and replaced when TypeScript threw.
- **Cancellation.** The LSP token reaches TypeScript through the host's `getCancellationToken`; a cancelled request is
  answered with `RequestCancelled`.

Measured (bench cases `javascriptCold`, `javascriptEdit`, `javascriptHeap`): the first answer, TypeScript loading
included, about 270 ms (budget 700 ms); an answer after an edit of the 300-line component about 14 ms (budget 20 ms);
the heap of a project of 21 components about 33 MB (budget 80 MB), well under the 60 MB estimated above.

## Completion, hover and signature help as built

Follow-up 4 answers in
[`packages/server/src/javascript/features.js`](../../packages/server/src/javascript/features.js) (`completionAt`,
`resolveCompletion`, `quickInfoAt`, `signatureHelpAt`), called from the completion and hover features and the new
signature help feature. Each maps the cursor with `toGenerated`, asks TypeScript and maps every range back; a result
whose range lands outside the region at the cursor is dropped. It differs from the issue text in these points:

- **Which globals, by region.** avenx-core resolves a free name in an action or resource body to the page's global
  (`readAmbientIdentifier`), refusing only `DYNAMIC_CODE_GLOBALS` (`eval`, `Function`); a template expression may
  name only `ALLOWED_GLOBALS` and refuses every other global the host defines. Completion follows that: in bodies
  everything but `eval` / `Function`, in expressions only `ALLOWED_GLOBALS` and the bare helpers (which also removes
  `Reflect`, `Proxy`, `Symbol`, `globalThis`, `Intl`, …). The lists come from avenx-core through the adapter
  (`globalRules()`, `javascript/globals.js`), with the 1.0.0-rc.1 lists as fallback. Globals are recognized by
  TypeScript's sort text for globals (`15`).
- **Browser APIs in the ambient file.** Since action bodies reach them (`fetch` is the acceptance example), the
  ambient file declares the common ones briefly (`fetch` and `Response`, timers, `localStorage`, `alert`, …;
  `window`, `document`, `location` as `any`). The DOM library itself stays out: it is large, and its globals would
  have to be filtered from expressions one by one.
- **Expression keywords** are an allow-list: `true`, `false`, `null`, `typeof`, `instanceof`, `in`, `new`, `void`,
  `this`. `arguments` (the frame's function scope) is never offered.
- **Not waiting for TypeScript.** `JavaScriptRegistry#readyServiceFor` answers the service only once it is made;
  until then it starts making it and the request answers with the Avenx results. After a failure it waits 30 s
  before trying again, instead of on every keystroke.
- **Hover.** Where the Avenx hover already shows the type (`(state) count: number = 0`, a state array's element
  type), nothing is appended; otherwise the type is appended without the declaration keyword (`total: number`). The
  frame's `this: __ax_Component` parameter is removed from action signatures.

Completion in the 300-line component, TypeScript included, takes about 6 ms at p95 (bench case `completion`, which
now waits until TypeScript answers before measuring; budget 50 ms).

## Go to definition as built

Follow-up 5 adds `definitionAt` to `features.js`, used by the navigation feature after the Avenx navigator answered
nothing, for `textDocument/definition` and the new `textDocument/typeDefinition`. Definitions in real files are
returned as they are (converted to the negotiated position encoding); those in the component's own generated file
are mapped back, and dropped where only the frame declares them; those in another generated file, the TypeScript
libraries or the ambient file are dropped. Unlike completion it waits for TypeScript on the first request: going to
a definition is asked on purpose, and an answer a moment later is better than none.

## Type checking as built

Follow-up 6 adds `typeCheckRecords` to
[`packages/server/src/diagnostics/javascript.js`](../../packages/server/src/diagnostics/javascript.js), run by the
unit check of an open component when `avenx.diagnostics.typeCheck` is `warning` or `error`. It decides the open
questions as proposed: off by default, and `// @ts-ignore` / `// @ts-expect-error` work (TypeScript honours them,
the README says so). Points the issue did not foresee:

- **`strict: false`, explicitly.** TypeScript 6 turns `strict` on by default, which reports implicit `any` on every
  frame parameter and types `null` state as `null`. The service compiles with `strict: false` and
  `noImplicitAny: false`, so implicit-any codes never arise and need no suppression.
- **Empty literals at any depth.** The generator types `[]` as `any[]` and `{}` as `Record<string, any>`, also
  inside objects (`{ list: [] }`), not only at the top.
- **`TS2684` suppressed.** A bare action call in the template (`@click="reset()"`) calls a function declared with a
  `this` type; avenx-core binds `this` itself.
- **`TS2304` and `TS2552`.** In expressions they repeat `AVX_W03`; in action bodies avenx-core resolves a free name to
  the page's global at run time, so it is not an error there either.
- **Waits for TypeScript.** The check waits for the project's service (loading TypeScript the first time) and is
  cancelled through the service's token when the document changes meanwhile.
- **No project switch.** The setting is per editor; `avenx.config.json` gets no switch, since `avenx check` does not run
  TypeScript.

## Follow-up issues

All six are implemented.

1. **Syntax errors in action bodies (#34).** Parse each `<action>` / `<resource>` body with the parser avenx-core's
   action codegen uses (its own parser on main, acorn in 1.0.0-rc.1) and its options, through the adapter. Report the
   error at its place, under a server code, since avenx-core has no code for it. Effort S. Independent of the rest.
2. **Virtual component file (#35).** Generate one JavaScript file per component from the region model, with an offset
   map: state `let`s, computed `const`s, action functions, bodies with `this` as the component, template expressions
   with `<@for>` as `for … of`. Map frame positions to the nearest copied span. Cache it per document version, like
   the region map. Export the region model's `Builder` for it. Effort M.
3. **TypeScript language service in the server (#36).** Add `typescript` as a dependency and load it on the first
   JavaScript request. Run one service per project with a shared document registry. Load `lib.es2023` plus an ambient
   file (`console`, `$emit`, `$refs`; `props` is in the generated file). The generated file already copies the
   component's `import` lines, so bridges and modules resolve. Respect `useWorkspaceAvenxCore: false`, which also
   means no workspace TypeScript. Effort M.
4. **JavaScript completion, hover and signature help (#37).** Merge TypeScript's answers with the existing Avenx
   completion and hover in action bodies and expressions. Drop `warning` entries, frame names and refused globals
   (taken from avenx-core's `RESTRICTED_GLOBALS` through the adapter). Offer no statement keywords in template
   expressions, which are not statements. Effort M.
5. **Go to definition into modules (#38, optional).** Use TypeScript's definitions for names that come from imports
   (bridges, helpers). Effort S, after 3.
6. **Type checking (#39, opt-in).** `checkJs` on the virtual file, behind a setting. It needs a decision on false
   positives (prop types are unknown; `AVX_W03` already reports undeclared names). Effort M.

## Open questions for review

Both still need a maintainer decision. The proposals are in #36 and #34.

- Is `typescript` (24 MB) acceptable as a server dependency, loaded lazily? Follow-up 3 (#36) adds it as one and
  prefers the workspace's copy when it is trusted and not older by major version (see
  [The TypeScript service as built](#the-typescript-service-as-built)). This needs the maintainers' sign-off before
  it is released.
- Should a syntax error in an action body also become an avenx-core check (upstream), so that `avenx check` and CI
  report it too? Follow-up 1 (#34) would then use that code instead of its server code `AVX_LS01`.
