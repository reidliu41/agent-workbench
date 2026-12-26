# Technology and configuration

The root package publishes `@agent-workbench/cli`. The `aw` and `agent-workbench` commands run the same bundled entry. Use `aw --version` or the root `package.json` for the product version. Workspace versions and the health response serve separate purposes.

## Runtime dependencies

| Layer | Implementation | Responsibility |
| --- | --- | --- |
| CLI | Node.js 20.19+ as declared by the root package, TypeScript, Commander | Start a foreground server, manage optional services, print completions and run Capture. |
| Web | React, Vite, xterm.js, CSS, Marked | Desktop and mobile entries, terminal rendering, Markdown and interactive workspaces. |
| Gateway | Fastify, Fastify WebSocket, ws | HTTP routes, static assets and live channels. |
| Terminal host | node-pty, headless xterm.js and serialization | Run CLI and Shell processes, retain screens and reattach clients. |
| Persistence | JSON, Markdown, better-sqlite3, localStorage and IndexedDB | See the [storage map](data_model.md). |
| Backup | tar-stream and Node gzip streams | Build a private archive on demand. |
| Capture | playwright-core, Chromium and the recording tools | Open a fresh local preview for PNG and WebM output. `aw capture install` prepares the optional browser tools. |
| Optional Linux services | systemd user units, OpenSSL for LAN HTTPS, Go and tsnet for private mobile access | The Go helper is built separately. Ordinary CLI and browser use does not need Go. |
| Build | npm workspaces, Vite, esbuild and TypeScript | Build assets and the CLI, type-check workspaces and generate dependency notices. |

Install the native CLI tools you use separately. The gateway resolves them on the machine running AW. A Shell alias in an interactive login shell may be unavailable to a background service.

## Configuration reference

These are selected runtime settings. The defaults below assume a fresh setup. A running service can have saved values.

| Variable | Purpose |
| --- | --- |
| `AGENT_WORKBENCH_HOST`, `AGENT_WORKBENCH_PORT` | Foreground bind address and port. Default `127.0.0.1:3030`. Managed commands also accept `--host` and `--port`. |
| `AGENT_WORKBENCH_TOKEN` | Private access token. A foreground gateway generates one when absent. The managed service persists its own configuration. |
| `AGENT_WORKBENCH_STORE_PATH` | Full path of the JSON catalog. Defaults to `~/.agent-workbench/store.json`. |
| `AGENT_WORKBENCH_CAPTURE_DIR` | Capture index and media root. Defaults to `captures/` beside the catalog. |
| `CODEX_CLI_COMMAND`, `CLAUDE_CODE_COMMAND`, `OPENCODE_CLI_COMMAND` | Executable paths or names. Defaults are `codex`, `claude` and `opencode`. |
| `CODEX_HOME`, `CLAUDE_CONFIG_DIR` | Native profile locations. Defaults are `~/.codex` and `~/.claude`. |
| `OPENCODE_DB`, `OPENCODE_CONFIG_DIR` | OpenCode session database and configuration directory. See [agent integrations](adapters.md#opencode). |
| `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY` | Proxy settings used for child launches. Lowercase variants are recognized. Connection preferences are stored separately. |
| `AGENT_WORKBENCH_MIX_TIMEOUT_MS` | Per-member CLI turn timeout in milliseconds. Defaults to 180000. |
| `AGENT_WORKBENCH_WEB_HOST`, `AGENT_WORKBENCH_WEB_PORT` | Vite development listener. Defaults to `127.0.0.1:5173`. |

## Local development

From a clean checkout with the lockfile, install dependencies, check types and build the distributable.

```sh
npm ci
npm run typecheck
npm run build:package
node dist/cli/index.js --help
npm run check:package
```

`npm run dev` starts Fastify and Vite together. Vite forwards `/api` and `/ws` to the local API port. Keep this development pair private. The server development script has a known fallback token. Set different ports if a managed service is already using the defaults.

`npm run serve` starts the source CLI's foreground gateway. `node dist/cli/index.js serve` exercises the built CLI. A standalone gateway serves the built frontend. Rebuild after frontend changes or use Vite during development.

`npm run build:package` produces both web entries and `dist/cli/index.js`, sets executable permissions and regenerates `THIRD_PARTY_NOTICES.txt`. The native dependencies and Playwright remain external to the CLI bundle. `npm run check:package` runs a dry pack and checks the file list against the approved public contents.

[Development checks](implementation_plan.md) · [Architecture](architecture.md) · [Access and credentials](security.md)
