# Sublime Text

**Tested with:** _not tested yet_ (fill in the Sublime Text build and the LSP package version)

Requires Sublime Text 4 (build 4075 or later, for syntax inheritance) and the [LSP](https://packagecontrol.io/packages/LSP)
package from Package Control. Install the server first: `npm i -g avenx-language-server` (see the
[overview](README.md#install)).

## 1. File type detection

Sublime Text needs a syntax for the `avenx` files, otherwise they open as JavaScript. Create
`Packages/User/Avenx.sublime-syntax` (_Preferences → Browse Packages…_, folder `User`):

```yaml
%YAML 1.2
---
# Avenx-JS components, pages and their stylesheets.
# Highlighting is inherited from HTML until there is an Avenx grammar.
name: Avenx
scope: source.avenx
version: 2
extends: Packages/HTML/HTML.sublime-syntax
file_extensions:
  - component.js
  - page.js
  - component.avx
  - page.avx
  - component.css
  - page.css
contexts: {}
```

Compound extensions such as `component.js` are matched before `js`. App files, bridges and guards (`*.app.js`,
`*.bridge.js`, `*.guard.js`) keep the JavaScript syntax, and `avenx.config.json` keeps the JSON syntax.

Check: open a component; the syntax in the bottom-right corner reads `Avenx`.

## 2. Language server

_Preferences → Package Settings → LSP → Settings_, in `LSP.sublime-settings`:

```json
{
  "clients": {
    "avenx": {
      "enabled": true,
      "command": ["avenx-language-server", "--stdio"],
      "selector": "source.avenx | source.js | source.json",
      "initializationOptions": {
        "logLevel": "info",
        "useWorkspaceAvenxCore": true
      },
      "settings": {
        "avenx.diagnostics.accessibility": true,
        "avenx.diagnostics.componentTagNaming": true
      }
    }
  }
}
```

`source.json` attaches the server to `avenx.config.json`, `source.js` to app files, bridges and guards; it answers
nothing for other JSON and JavaScript files. In app files, bridges and guards, hover on an import may show the answers
of your JavaScript server (LSP-typescript) and the Avenx server. The LSP package expands
the dotted `settings` keys and answers `workspace/configuration` from them. On Windows, if the server does not start,
use `"command": ["cmd.exe", "/c", "avenx-language-server", "--stdio"]`.

Open the project folder (_File → Open Folder…_), not a single file, so the server finds the project root.

## Check

Open a `.component.js` file: the status bar shows `avenx`. Hover a state key; diagnostics appear as you type. In an `<action>` body, type `console.`: JavaScript completion offers `log`, `warn`, … (the very first time, a moment later: the server loads TypeScript on that request). Signature help opens inside the parentheses of a call. Server
output: _LSP: Toggle Log Panel_; for more, set `"logLevel": "debug"`. Semantic tokens are applied when
`"semantic_highlighting": true` is set in the LSP settings.
