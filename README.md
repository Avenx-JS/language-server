# Avenx Language Server

Editor support for [Avenx-JS](https://github.com/Avenx-JS/avenx-js) projects through the
[Language Server Protocol](https://microsoft.github.io/language-server-protocol/).

> **Status:** early development, not released yet. The server provides diagnostics, completion, hover, navigation,
> rename, outline, semantic tokens, formatting and code actions; see the
> [server README](packages/server/README.md).

## Editors

- **VS Code:** the [Avenx extension](https://github.com/Avenx-JS/vscode-extension) starts this server. It also brings
  the grammar, snippets and, when the server cannot start, save-time `avenx check` diagnostics.
- **Other editors:** `npm i -g avenx-language-server`, then run `avenx-language-server --stdio` for
  `*.component.js`, `*.page.js`, `*.bridge.js`, `*.guard.js`, their `*.component.css` / `*.page.css` stylesheets and
  `avenx.config.json`. Setup guides: [Neovim](docs/editors/neovim.md), [Zed](docs/editors/zed.md),
  [Helix](docs/editors/helix.md), [Sublime Text](docs/editors/sublime-text.md),
  [JetBrains (LSP4IJ)](docs/editors/jetbrains.md); file types, options and settings are in the
  [overview](docs/editors/README.md).

## Goal

Any LSP-capable editor (VS Code, Neovim, Zed, Helix, JetBrains via an LSP plugin) should get the same diagnostics,
completions and navigation the Avenx compiler already knows about. That covers `*.component.js` / `*.page.js` files,
their `*.css` companions with `<@css>` blocks, and `avenx.config.json`.

The server reuses `avenx-core` (parser, compiler, tooling) instead of re-implementing the language. APIs it is missing
are added upstream in avenx-js.

**Requirements, milestones and the full issue index:**
[#27 – Avenx Language Server – Requirements & Issue Index](https://github.com/Avenx-JS/language-server/issues/27)

## Repository layout

This is an npm workspaces monorepo:

| Package                              | npm name                | Description                                         |
| ------------------------------------ | ----------------------- | --------------------------------------------------- |
| [`packages/server`](packages/server) | `avenx-language-server` | The language server, binary `avenx-language-server` |

## Development

Requires Node.js 18 or later. Linting needs Node.js 22.13 or later (see [CONTRIBUTING.md](CONTRIBUTING.md)).

```bash
npm install
npm test               # run all tests (Vitest)
npm run test:coverage  # tests + coverage thresholds
npm run lint           # ESLint
npm run format         # Prettier
npm run bench          # performance budgets (see benches/README.md)
npm run test:fuzz      # fuzz test; FUZZ_RUNS=2000 for a nightly-sized run
```

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our
[Code of Conduct](CODE_OF_CONDUCT.md). Report security issues as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
