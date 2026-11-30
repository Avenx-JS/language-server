# avenx-language-server

The [Language Server Protocol](https://microsoft.github.io/language-server-protocol/) server for Avenx-JS projects.

> Work in progress: the server speaks LSP but does not provide language features yet. See the
> [issue index (#27)](https://github.com/Avenx-JS/language-server/issues/27).

## Usage

```bash
avenx-language-server [--stdio | --node-ipc | --socket=<port>]
avenx-language-server --version   # server version and the avenx-core it uses
```

`--stdio` is the default. With `--socket=<port>` the client listens on `127.0.0.1:<port>` and the server connects to it.

### avenx-core

The server analyses each project with the `avenx-core` installed in it (resolved from the project root like
`require.resolve`) and falls back to the copy bundled with the server. The log names the version and the source used
for every project, and `--version` shows the one used for the current directory. A project `avenx-core` outside the
supported range (the server's own `avenx-core` dependency range) is still used, but the user gets a warning. If it
cannot be loaded, the bundled one is used instead.

Loading the project's `avenx-core` runs code from the workspace. Clients should pass `useWorkspaceAvenxCore: false`
for untrusted workspaces.

All calls into `avenx-core` go through [`src/avenx/adapter.js`](src/avenx/adapter.js); no other module imports it.

### Initialization options

| Option                  | Values                           | Default |
| ----------------------- | -------------------------------- | ------- |
| `logLevel`              | `error`, `warn`, `info`, `debug` | `info`  |
| `useWorkspaceAvenxCore` | `true`, `false`                  | `true`  |

Log messages are sent as `window/logMessage`. Per-request traces are sent as `$/logTrace` and follow the client's
trace setting (`initialize.trace` and `$/setTrace`).

## Adding a feature

Features are registered in [`src/features/index.js`](src/features/index.js). The `initialize` capabilities are built
from that list alone, so a capability is advertised only when the feature implementing it is registered. Register
handlers through `context.onRequest` / `context.onNotification`: a thrown error is logged and answered with an LSP
error instead of ending the process.

See the [repository README](../../README.md) for the project goal and roadmap.
