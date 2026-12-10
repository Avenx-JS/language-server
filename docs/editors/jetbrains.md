# JetBrains IDEs (LSP4IJ)

**Tested with:** _not tested yet_ (fill in the IDE, its version and the LSP4IJ version)

Works in every JetBrains IDE (IntelliJ IDEA, WebStorm, …, Community editions included) with the
[LSP4IJ](https://plugins.jetbrains.com/plugin/23257-lsp4ij) plugin. Install the server first:
`npm i -g avenx-language-server` (see the [overview](README.md#install)).

## 1. File type detection

Components, pages and their stylesheets must not be opened as JavaScript, or the IDE's JavaScript support reports
errors on every template. App files, bridges and guards (`*.app.js`, `*.bridge.js`, `*.guard.js`) are plain JavaScript
and stay so.

_Settings → Editor → File Types_, select **HTML** (highlighting of templates and tags, no JavaScript inspections),
and add under _File name patterns_:

```text
*.component.js
*.page.js
*.component.avx
*.page.avx
*.component.css
*.page.css
```

Confirm reassigning the patterns when the IDE asks. Compound patterns such as `*.component.js` win over `*.js`.
`avenx.config.json` stays JSON.

Check: a component shows the HTML icon in the project tree.

## 2. Language server

_Settings → Languages & Frameworks → Language Servers_, **+** (New Language Server):

- **Server** tab
  - Name: `Avenx`
  - Command: `avenx-language-server --stdio`
    (on Windows `avenx-language-server.cmd --stdio`)
- **Mappings** tab, _File name patterns_, add three rows:

  | File type  | File name patterns                                                               | Language Id  |
  | ---------- | -------------------------------------------------------------------------------- | ------------ |
  | HTML       | `*.component.js;*.page.js;*.component.avx;*.page.avx;*.component.css;*.page.css` | `avenx`      |
  | JavaScript | `*.app.js;*.bridge.js;*.guard.js`                                                | `javascript` |
  | JSON       | `avenx.config.json`                                                              | `json`       |

- **Configuration** tab
  - Server / _Initialization options_:

    ```json
    { "logLevel": "info", "useWorkspaceAvenxCore": true }
    ```

  - Server / _Configuration_ (answered for `workspace/configuration`):

    ```json
    { "avenx": { "diagnostics": { "accessibility": true, "componentTagNaming": true } } }
    ```

Only files matching these patterns are sent to the server; ordinary HTML and JavaScript files are not. In app files,
bridges and guards the IDE's own JavaScript support keeps working; hover on an import may show its answer and the
server's.

## Check

Open a `.component.js` file. The _Language Servers_ tool window lists `Avenx` as started. Hover a state key;
diagnostics appear as you type. In an `<action>` body, type `console.`: JavaScript completion offers `log`, `warn`, … (the very first time, a moment later: the server loads TypeScript on that request). Signature help opens inside the parentheses of a call. Traces: in the tool window, set _Debug → Trace_ to `verbose`.
