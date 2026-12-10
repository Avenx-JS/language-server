# Helix

**Tested with:** _not tested yet_ (fill in the output of `hx --version`)

Requires Helix 23.10 or later (glob file types). Install the server first: `npm i -g avenx-language-server` (see the
[overview](README.md#install)).

## 1. Language and server

Add to `languages.toml` (`~/.config/helix/languages.toml`, on Windows `%AppData%\helix\languages.toml`, or
`.helix/languages.toml` in the project):

```toml
[language-server.avenx]
command = "avenx-language-server"
args = ["--stdio"]

# Helix sends `config` as initializationOptions and answers workspace/configuration from it.
[language-server.avenx.config]
logLevel = "info"
useWorkspaceAvenxCore = true

[language-server.avenx.config.avenx.diagnostics]
accessibility = true
componentTagNaming = true

[[language]]
name = "avenx"
scope = "source.avenx"
language-id = "avenx"
# Globs take precedence over the `js` / `css` extensions of the built-in languages.
file-types = [
  { glob = "*.component.js" },
  { glob = "*.page.js" },
  { glob = "*.component.avx" },
  { glob = "*.page.avx" },
  { glob = "*.component.css" },
  { glob = "*.page.css" },
]
roots = ["avenx.config.json", "package.json"]
language-servers = ["avenx"]
grammar = "html"
block-comment-tokens = { start = "<!--", end = "-->" }
indent = { tab-width = 2, unit = "  " }

# avenx.config.json stays JSON, with the Avenx server attached as well.
[[language]]
name = "avenx-config"
scope = "source.json"
language-id = "json"
file-types = [{ glob = "avenx.config.json" }]
roots = ["avenx.config.json"]
language-servers = ["vscode-json-language-server", "avenx"]
grammar = "json"

# App files, bridges and guards stay JavaScript, with the Avenx server attached as well.
# Helix attaches servers per language, so the server gets every JavaScript file and
# answers nothing for those that are not Avenx modules.
[[language]]
name = "javascript"
language-servers = ["typescript-language-server", "avenx"]
```

Drop `vscode-json-language-server` from the `avenx-config` block if it is not installed. The `javascript` block only
changes the servers of the built-in language; keep your own JavaScript server first in the list. Hover on an import in
a bridge may show both servers' answers.

## 2. Highlighting

Helix looks for queries under the language name. Let both languages inherit the existing ones: create
`~/.config/helix/runtime/queries/avenx/highlights.scm` (Windows: `%AppData%\helix\runtime\queries\avenx\`) containing

```scheme
; inherits: html
```

and `runtime/queries/avenx-config/highlights.scm` containing

```scheme
; inherits: json
```

Helix does not support semantic tokens, so state keys and actions are not colored by the server.

## Check

```bash
hx --health avenx
```

lists `avenx-language-server` as found. Open a `.component.js` file: the status line shows `avenx`, diagnostics appear
as you type, `space k` shows hover. In an `<action>` body, type `console.`: JavaScript completion offers `log`, `warn`, … (the very first time, a moment later: the server loads TypeScript on that request). Signature help opens by itself inside the parentheses of a call. Server logs: `:log-open` (start Helix with `-v` for more).
