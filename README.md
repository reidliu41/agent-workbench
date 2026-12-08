<h1 align="center">
  <img src="docs/assets/agent-workbench-logo.svg" alt="Agent Workbench" width="240" height="76" />
</h1>

Agent Workbench is a local web workspace for managing native coding-agent sessions and tracking tasks in development and test environments.

## Why Agent Workbench

Coding agents often run directly on a development machine or a test server, where the terminal is the most practical way to work. As sessions and tasks accumulate, it becomes harder to find the right conversation, see what is in progress, and keep track of related work.

Desktop tools can also tie a workflow to a particular operating system or local setup. A browser-based interface lets you access the workspace across operating systems and devices, without depending on a specific desktop app or terminal. The coding agents and test tools still run in the environment where they are installed.

Agent Workbench brings session management, task status, and dependencies into a visual workspace, while keeping sessions connected to their original working directories and environments. Follow progress on the Board, explore task relationships in Graph, and return to the agent or open a shell to continue working and testing in the same environment.

## Interface previews

### Home

A sample Agent CLI session with an independent Shell pane.

![Agent CLI and Shell with fictional test content](docs/assets/home-preview.png)

### Board

Sample sessions organized into To do, Doing and Done, with reusable tags and Stack membership.

![Three-column Board with fictional test sessions](docs/assets/board-preview.png)

### Graph

A sample Stack showing ordered steps and branching dependencies between sessions.

![Session dependency Graph with fictional test steps](docs/assets/graph-preview.png)

## Requirements

- Node.js 20.19 or newer, npm, and git.
- An installed Codex CLI with `app-server` session APIs, or Claude Code, depending on the agent you use.
- Authenticate the selected CLI or configure its supported local model provider before starting a session.
- Native transcript disclosure requires a Codex version supporting `tui.fullscreen_transcript` and `tui.collapse_turn_details` (verified with 0.174.0).
- Install and authenticate other coding CLIs separately if you use them.

## Run from source

```bash
npm install
npm run build
npm run serve
```

The server prints a URL containing its access token. The default bind address is `127.0.0.1:3030`.

To access the service through the machine's IP:

```bash
npm run serve -- --host 0.0.0.0 --port 3031
```

Keep the tokenized URL private. Voice and clipboard capabilities depend on browser permissions and the browser's secure-context requirements.

Check local dependencies:

```bash
npm run doctor
```

`CODEX_CLI_COMMAND` can select a specific Codex executable. Workbench uses the same executable for session discovery and terminal resume.

`CLAUDE_CODE_COMMAND` selects the Claude Code executable, and `CLAUDE_CONFIG_DIR` selects its native profile. Selecting Claude Code discovers conversations across its native project directories without launching agents. Opening a conversation resumes its original ID in its original working directory; creating one starts Claude with a stable new ID in the folder you choose. Project-local model and provider settings continue to apply, including a local Ollama configuration.

Claude sessions support the Board, Stacks, dependencies, tags, Workbench names/icons/pins, summaries, new tabs, reusable Prompts, and an independent Shell. Native slash commands, tool disclosures and permissions stay inside Claude Code. Question navigation supports its classic and fullscreen transcript viewers; Shift+Enter inserts a newline. Delete requires confirmation and removes the selected native transcript and recorded subagent history while preserving the project directory and other conversations.

## Development

```bash
npm run dev
```

The Vite development server proxies HTTP and WebSocket requests to the local gateway.

Validation:

```bash
npm run typecheck
npm run build:package
npm run smoke:native
npm run smoke:questions
npm run smoke:graph
npm run smoke:claude
```

The native smoke check uses a temporary mock Codex executable and temporary directories. It checks pagination, persistent board positions, Workbench names/icons/pins without native renames or agent startup, lazy attachment, native IDs and directories, PTY reuse, ANSI screen restoration, terminal query replies, durable new sessions, an independent project shell with resize and reattachment, summaries, and preservation of original directories and history.

For browser tag regressions, set `AGENT_WORKBENCH_BROWSER_CHECK=scripts/tags-browser-check.mjs` when running `npm run smoke:native`. Install `puppeteer-core` locally, or set `AGENT_WORKBENCH_PUPPETEER_MODULE` to its module path, and set `AGENT_WORKBENCH_CHROME_PATH` to a Chrome executable. The check exercises typing a new tag and saving directly, cross-session reuse, visible badges, rename/color edits, removal, failure/retry, reloads, filtering and global deletion against temporary data.

With the same browser configuration, `AGENT_WORKBENCH_BROWSER_CHECK=scripts/stacks-browser-check.mjs` checks Stack deletion from Graph and the editor, confirmation/cancellation, failure/retry, remaining/empty groups, reloads, and preservation of sessions, history, tags and Board positions.

`AGENT_WORKBENCH_BROWSER_CHECK=scripts/session-tabs-browser-check.mjs` checks new-tab navigation from all three session views using both context menus and three-dot buttons, keyboard activation, automatic session selection and terminal attachment, reloads, source-tab preservation and reuse of the same CLI process.

`AGENT_WORKBENCH_BROWSER_CHECK=scripts/navigation-browser-check.mjs` checks Back/Forward, Board column scroll/search/tag restoration and reloads, session history, Graph group selection, backend changes, and leaving a pending session-open request without starting a hidden CLI.

The Claude smoke check uses a mock CLI, temporary native transcripts and a separate store. With the browser configuration above, `AGENT_WORKBENCH_BROWSER_CHECK=scripts/claude-browser-check.mjs npm run smoke:claude` also checks the session list, reloads, new tabs, question jumps, multiline input, Prompt Copy/Insert, Shell, Board, Graph, tags, folder selection and confirmed deletion.

For an optional real CLI test, set `AGENT_WORKBENCH_TEST_CLAUDE_MODEL` to an already installed local Ollama model and run `npm run smoke:claude:local`. It creates and removes a separate Claude profile and fictional project; it does not use your saved conversations or provider credentials. Add `AGENT_WORKBENCH_TEST_CLAUDE_FULLSCREEN=1` to exercise fullscreen rendering, and `AGENT_WORKBENCH_BROWSER_CHECK=scripts/claude-real-browser-check.mjs` for real browser input/navigation checks.

Additional legacy backend checks are available through `npm run smoke`.

## Structure

- `apps/web`: React, xterm.js, session browser, session board, native terminal views, and summaries.
- `apps/server`: Fastify HTTP/WebSocket gateway, PTYs, and terminal screen snapshots.
- `apps/cli`: `serve` and `doctor` commands.
- `packages/core`: session metadata, Codex session-service integration, and persistence.
- `packages/protocol`: shared request, response, and event types.
- `packages/adapters`: coding-agent backend integrations.

Workbench metadata, including personal prompts, Stacks, dependencies, node layouts and tags, is stored in `~/.agent-workbench/store.json`. The local store, its backups, and private prompt, graph and tag exports are excluded by `.gitignore` when saved inside the repository. Codex remains responsible for its own session history. Terminal screen state is held in memory while the gateway is running; after a gateway restart, selecting a session resumes it through Codex again.

Local state, credentials, environment files, logs, browser profiles, test reports, screenshots, dependencies, and build output are excluded from Git. Keep custom runtime data under `.agent-workbench/` or `data/` when storing it inside the checkout, and use sanitized `.env.example` templates for shared configuration. Private screenshots and exports are excluded from the npm package. Existing Git history is unaffected by ignore rules.

The npm package uses an explicit list of public documents, preview images and built application files. A `prepack` check rejects unexpected files, including private README or LICENSE variants that npm would otherwise include automatically. Run `npm run check:package` to inspect release contents without publishing.

The project uses the [MIT license](LICENSE). Required dependency licenses and copyright notices are included in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt), regenerated by `npm run build:package`. Coding-agent executables are installed separately and are not bundled with Workbench.

Detailed design notes, including earlier worktree and review workflows, are in `docs/`.
