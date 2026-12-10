# Avenx Language Server

Editor support for [Avenx-JS](https://github.com/Avenx-JS/avenx-js) projects through the
[Language Server Protocol](https://microsoft.github.io/language-server-protocol/).

> **Status:** early development, not released yet. The server provides diagnostics, completion, hover, navigation,
> rename, linked editing, document links, outline, semantic tokens, formatting and code actions; see the
> [server README](packages/server/README.md).

## Editors

- **VS Code:** the [Avenx extension](https://github.com/Avenx-JS/vscode-extension) starts this server. It also brings
  the grammar, snippets and, when the server cannot start, save-time `avenx check` diagnostics.
- **Other editors:** `npm i -g avenx-language-server`, then run `avenx-language-server --stdio` for
  `*.component.js`, `*.page.js` (or `*.component.avx` / `*.page.avx`), their `*.component.css` / `*.page.css` stylesheets, `avenx.config.json` and, next to
  the editor's JavaScript server, `*.app.js`, `*.bridge.js` and `*.guard.js`. Setup guides: [Neovim](docs/editors/neovim.md), [Zed](docs/editors/zed.md),
  [Helix](docs/editors/helix.md), [Sublime Text](docs/editors/sublime-text.md),
  [JetBrains (LSP4IJ)](docs/editors/jetbrains.md); file types, options and settings are in the
  [overview](docs/editors/README.md).

## Compatibility

Which `avenx-core` versions each server release supports. The server analyses a project with the project's own
`avenx-core`; outside the supported range it still does, but warns. Without one it uses the `avenx-core` it bundles
("Tested with"). Which server each VS Code extension release ships is in the
[extension README](https://github.com/Avenx-JS/vscode-extension/tree/master/extensions/avenx-vscode#compatibility).

| avenx-language-server | avenx-core    | Tested with  |
| --------------------- | ------------- | ------------ |
| `main` (unreleased)   | `^1.0.0-rc.1` | `1.0.0-rc.1` |

Releases follow [SemVer](https://semver.org/); changes are listed in [CHANGELOG.md](CHANGELOG.md). Pre-releases
(`0.2.0-next.0`) are published under the npm dist-tag `next` (`npm i avenx-language-server@next`), for testing with
`avenx-core` release candidates.

## Goal

Any LSP-capable editor (VS Code, Neovim, Zed, Helix, JetBrains via an LSP plugin) should get the same diagnostics,
completions and navigation the Avenx compiler already knows about. That covers `*.component.js` / `*.page.js` files (and their `*.component.avx` / `*.page.avx` form),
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

Requires Node.js 20.19 or later. Linting needs Node.js 22.22.2 or later (see [CONTRIBUTING.md](CONTRIBUTING.md)).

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
