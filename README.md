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

## Install and run

```bash
npm install -g @agent-workbench/cli
aw start --host 0.0.0.0 --port 3031
aw url
```

`aw` is the short command; `agent-workbench` provides the same commands if the short name is already used by another tool. Both run the packaged CLI directly. Background management currently uses a Linux systemd user service and does not require root. `start` waits for the authenticated gateway to become ready and reuses an already running service. Its address and private token persist across restarts; it preserves an existing Workbench service's settings. It does not enable login-time startup automatically.

```bash
aw status
aw stop
aw start
aw restart
aw doctor
aw --version
```

`stop` and `restart` affect the whole Workbench service, including its running session terminals. Switching sessions and closing browser tabs still preserve their processes; there is no automatic idle timeout. `status` hides the token; `url` deliberately prints private, tokenized access links. Service credentials remain in `~/.agent-workbench/gateway-service.env` with owner-only permissions. Service management refuses to overwrite unrelated units or follow configuration-file symlinks.

Use a foreground server on any supported platform, or where a systemd user service is unavailable:

```bash
aw serve --host 0.0.0.0 --port 3031
```

## Run from source

```bash
npm install
npm run build:package
node dist/cli/index.js serve
```

The foreground server prints a URL containing its access token. The default bind address is `127.0.0.1:3030`.

To access the service through the machine's IP:

```bash
node dist/cli/index.js serve --host 0.0.0.0 --port 3031
```

Keep the tokenized URL private. Voice and clipboard capabilities depend on browser permissions and the browser's secure-context requirements.

Check local dependencies:

```bash
node dist/cli/index.js doctor
```

To register `aw` and `agent-workbench` from a built source checkout in `~/bin`:

```bash
node scripts/install-local-cli.mjs
aw --help
```

The installer checks existing executable names, refuses to overwrite unrelated commands, and privately backs up an older Workbench launcher before replacing it. Set `AGENT_WORKBENCH_BIN_DIR` to select a different bin directory.

`CODEX_CLI_COMMAND` can select a specific Codex executable. Workbench uses the same executable for session discovery and terminal resume.

`CLAUDE_CODE_COMMAND` selects the Claude Code executable, and `CLAUDE_CONFIG_DIR` selects its native profile. Selecting Claude Code discovers conversations across its native project directories without launching agents. Opening a conversation resumes its original ID in its original working directory; creating one starts Claude with a stable new ID in the folder you choose. Project-local model and provider settings continue to apply, including a local Ollama configuration.

Claude sessions support the Board, Stacks, dependencies, tags, Workbench names/icons/pins, summaries, new tabs, reusable Prompts, and an independent Shell. Native slash commands, tool disclosures and permissions stay inside Claude Code. Question navigation supports its classic and fullscreen transcript viewers; Shift+Enter inserts a newline. Delete requires confirmation and removes the selected native transcript and recorded subagent history while preserving the project directory and other conversations.

## Development

In Codex CLI and Claude Code Graphs, each source with outgoing connections has a visible **Handoff** button beside its connector. Handoffs stay within the selected CLI. Open the button to see the source → target route and choose **Review** or **Auto**; sources with multiple downstream sessions have a target selector, and every connection keeps its own mode. Review opens an editable dialog with six sections and the exact complete message, including the source and target names/IDs and a report of the source session's work. The sections cover the source goal, work summary, workspace, actions/changes, test results and open items. Saving or closing a draft never sends it. Clicking Auto immediately sends the latest saved draft for that connection, preserving its instructions and report edits; if none exists, it prepares and sends a new handoff. Auto also applies to future transitions of that source into **Done** on the Board. A normal model reply or process exit does not trigger a handoff. Moving a source to Done in Review mode creates a draft for human approval. Longer chains are supported; each link is configured separately.

New handoffs start with **Message instructions**. The default asks the target to read for context, reply exactly `Yes, I understand`, and wait for the user's next instruction without starting work or returning another report. In Review, use **Edit → Save** below the prompt to change or clear it; this saves only the instructions and preserves unsaved report edits. **Regenerate** refreshes the six report sections from the latest locally saved source summary and workspace metadata, replacing manual report edits while preserving the saved instructions. It does not call a model API or use the prompt to rewrite the report. **Save draft** saves your manually edited report. The footer has Close, Save draft and Send handoff; closing never sends, and the Review/Auto choice panel closes after either choice. Instructions stay in the private draft, appear in the exact preview, and are sent exactly as reviewed. Auto reuses a saved draft when available; newly prepared Auto handoffs use the default instructions. Send handoff closes the dialog once the native CLI has queued the message; failures keep the content visible with an explanation.

Starting or refreshing Workbench loads historical drafts without opening a review dialog. Resume a saved draft through **Handoffs**. Explicit Review clicks and newly created Done-triggered reviews during the current page visit still open the dialog; background polling and focus do not reopen historical drafts.

Codex delivery uses its installed CLI's native message queue. Claude Code delivery on Linux and macOS uses the selected session's local inbox, reusing an open process or resuming its exact UUID in its original directory. It leaves the target's input draft untouched. Claude's native inbound rules and permission prompts remain authoritative: a socket write is recorded as queued, and receipt/reply is confirmed only from the native transcript. Held or refused messages are never reported as received; a restart before confirmation becomes uncertain and is not replayed automatically. Late native confirmation can resolve that state. The Claude inbox adapter is compatibility-tested against Claude Code 2.1.339; missing or incompatible metadata fails with the saved message preserved. See [Claude Code cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging).

Both paths reuse the CLI's existing authentication and model/provider configuration. Workbench does not call a paid model API to prepare, regenerate or transport the report. A target's model response still consumes its configured subscription allowance or provider usage. The handoff history distinguishes queued messages, native receipt and replies; a reply is not an acceptance verdict. Drafts use the saved summary/latest final reply and current workspace metadata, and test results remain explicitly unverified until edited. Records stay in the private local store.

```bash
npm run dev
```

The Vite development server proxies HTTP and WebSocket requests to the local gateway.

Validation:

```bash
npm run typecheck
npm run build:package
npm run smoke:cli
npm run smoke:native
npm run smoke:questions
npm run smoke:graph
npm run smoke:claude
npm run smoke:handoffs
npm run smoke:handoffs:claude
```

The Handoff checks use fictional temporary profiles and cover exact reviewed delivery, duplicate requests, native reply correlation, recovery without replay, provider isolation, and native hold/refuse rules. Run the shared browser suite with `AGENT_WORKBENCH_BROWSER_CHECK=scripts/handoff-browser-check.mjs` for either Handoff smoke command. For an opt-in real Claude CLI check using an already installed local Ollama model, run `AGENT_WORKBENCH_TEST_CLAUDE_MODEL=<local-model> npm run smoke:handoffs:claude:local`. Its sessions, provider settings and data remain in temporary directories and are removed afterward.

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
