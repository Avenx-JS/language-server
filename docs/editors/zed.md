# Zed

**Tested with:** _not tested yet_ (fill in the Zed version from _Zed → About Zed_)

Zed starts language servers only through extensions, and a new file type needs one too. Until an Avenx extension is
published, install the small dev extension below. It adds the `Avenx` language (with the HTML grammar) and starts the
globally installed server.

Install the server first: `npm i -g avenx-language-server` (see the [overview](README.md#install)). Building a dev
extension needs Rust installed through [rustup](https://rustup.rs).

## 1. The dev extension

Create a folder, for example `zed-avenx/`, with these files:

`extension.toml`

```toml
id = "avenx"
name = "Avenx"
version = "0.0.1"
schema_version = 1
authors = ["Avenx Team"]
description = "Avenx-JS language support through avenx-language-server"
repository = "https://github.com/Avenx-JS/language-server"

[language_servers.avenx-language-server]
name = "Avenx Language Server"
languages = ["Avenx", "JavaScript", "JSON"]

[language_servers.avenx-language-server.language_ids]
"Avenx" = "avenx"
"JavaScript" = "javascript"
"JSON" = "json"

[grammars.html]
repository = "https://github.com/tree-sitter/tree-sitter-html"
rev = "5a5ca8551a179998360b4a4ca2c0f366a35acc03" # v0.23.2
```

`Cargo.toml`

```toml
[package]
name = "zed-avenx"
version = "0.0.1"
edition = "2021"

[lib]
crate-type = ["cdylib"]

[dependencies]
zed_extension_api = "0.6"
```

`src/lib.rs`

```rust
use zed_extension_api::{self as zed, serde_json, settings::LspSettings, LanguageServerId, Result};

struct AvenxExtension;

impl zed::Extension for AvenxExtension {
    fn new() -> Self {
        AvenxExtension
    }

    fn language_server_command(&mut self, _id: &LanguageServerId, worktree: &zed::Worktree) -> Result<zed::Command> {
        let command = worktree
            .which("avenx-language-server")
            .ok_or("avenx-language-server is not on PATH: run `npm i -g avenx-language-server`")?;
        Ok(zed::Command {
            command,
            args: vec!["--stdio".into()],
            env: worktree.shell_env(),
        })
    }

    fn language_server_initialization_options(
        &mut self,
        id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<Option<serde_json::Value>> {
        Ok(LspSettings::for_worktree(id.as_ref(), worktree)
            .ok()
            .and_then(|settings| settings.initialization_options))
    }

    fn language_server_workspace_configuration(
        &mut self,
        id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<Option<serde_json::Value>> {
        Ok(LspSettings::for_worktree(id.as_ref(), worktree)
            .ok()
            .and_then(|settings| settings.settings))
    }
}

zed::register_extension!(AvenxExtension);
```

`languages/avenx/config.toml`

```toml
name = "Avenx"
grammar = "html"
path_suffixes = ["component.js", "page.js", "component.avx", "page.avx", "component.css", "page.css"]
block_comment = ["<!-- ", " -->"]
tab_size = 2
```

`languages/avenx/highlights.scm`

```scheme
(tag_name) @tag
(erroneous_end_tag_name) @tag
(attribute_name) @attribute
(attribute_value) @string
(quoted_attribute_value) @string
(comment) @comment
["<" ">" "</" "/>"] @punctuation.bracket
"=" @punctuation.delimiter
```

Then run **zed: install dev extension** from the command palette and pick the `zed-avenx/` folder.

## 2. File types and settings

Zed matches `path_suffixes` against the extension (`js`), so also map the patterns in `settings.json` (globs win
over extensions). The server's options go under `lsp`:

```jsonc
{
  "file_types": {
    "Avenx": ["*.component.js", "*.page.js", "*.component.avx", "*.page.avx", "*.component.css", "*.page.css"],
  },
  "lsp": {
    "avenx-language-server": {
      "initialization_options": {
        "logLevel": "info",
        "useWorkspaceAvenxCore": true,
      },
      "settings": {
        "avenx": {
          "diagnostics": { "accessibility": true, "componentTagNaming": true },
        },
      },
    },
  },
}
```

App files, bridges and guards (`*.app.js`, `*.bridge.js`, `*.guard.js`) stay `JavaScript` with Zed's own JavaScript
server, and `avenx.config.json` stays `JSON`. The server is attached to all JavaScript and JSON files and answers
nothing for those that are not Avenx modules or `avenx.config.json`. In a bridge, hover on an import may show the
answers of both servers.

## Check

Open a `.component.js` file: the language selector in the status bar shows `Avenx`, and **dev: open language server
logs** lists `avenx-language-server`. Hover a state key; diagnostics appear as you type. In an `<action>` body, type `console.`: JavaScript completion offers `log`, `warn`, … (the very first time, a moment later: the server loads TypeScript on that request). Signature help opens inside the parentheses of a call. The server's semantic tokens
are used when `"semantic_tokens"` is enabled for the language in your Zed version.
