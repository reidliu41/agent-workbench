<h1 align="center">
  <img src="docs/assets/agent-workbench-logo.svg" alt="Agent Workbench" width="240" height="76" />
</h1>

Agent Workbench is a local web interface for native coding-agent sessions. Codex CLI is the primary workflow: browse saved sessions, resume one on selection, and interact with its real terminal from the browser.

## Current workflow

- The sidebar opens directly to Sessions, with Codex CLI selected by default.
- Codex sessions load automatically across working directories, using Codex's local session service.
- Loading or refreshing the list does not start coding sessions.
- Settings and Board sit below the Agent Workbench title. Board toggles the right pane between the current view and a three-column session board: To do, Doing, Done. Drag cards between columns or reorder them within a column; each card also has a column selector. Click a card to open its session.
- New and previously unorganized sessions start in To do. Board positions are saved by native session ID and CLI in the Workbench store, independently of whether the coding agent is running. Sidebar search also filters the board. Returning from Board preserves the current terminal, project shell, and unsaved summary draft.
- Right-click a session or use its three-dot button in the sidebar or board to Pin, Rename, or Edit Icon. Pins appear first in the sidebar and within their board column. Custom names and icons are shared between views and persist in the Workbench store, scoped to each CLI and original session ID. Rename changes only the Workbench display name; clearing it or choosing Use original name restores the provider's name. Search matches both names. Default icon and Unpin restore the other defaults.
- Codex sessions also have a red Delete menu action. Its confirmation shows the Workbench name and native session UUID, and explains that Codex permanently deletes the original conversation and spawned subagent sessions. Workbench calls `codex delete <UUID> --force` only after confirmation, then removes the affected cards, local display settings, board positions and task bindings, and stops their Agent CLI and Shell processes. A native deletion failure leaves the cards and settings intact.
- Selecting a session runs `codex resume --no-alt-screen --cd <original-directory> <native-id>`, retaining native terminal scrollback.
- The center displays the original terminal output, including colors, cursor movement, menus, and native CLI prompts.
- Type directly into the center's native Codex terminal. Shift+Enter inserts a newline without submitting.
- Scroll up to read history without following new output. Back to bottom (or Esc) returns to the live prompt; the terminal retains up to 50,000 rows, including colors, bold text, and underlines, across browser reconnects.
- The small question-directory button at the terminal's upper right lists saved Codex questions with ten-character previews. Hover or focus to read the full question; click to jump to its retained terminal position. The list scrolls independently and updates while open. Questions outside the retained terminal history are shown as unavailable.
- When Codex advertises its local daemon socket, Workbench explicitly attaches to that shared backend and sets the terminal replay limit to 50,000 rows. This preserves long history without a renderer setting forcing a private backend and conflicting with other clients. Without a daemon socket, Workbench uses normal Codex startup without configuration overrides.
- Agent CLI labels the central native coding-agent terminal. Shell opens an independent shell on the right in the session's directory. Drag the divider to resize either pane, or use its arrow to collapse the shell.
- Switching sessions keeps their running terminals available. Reconnect restores the screen without restarting the CLI.
- New session (+), the empty-view New session button, and Folder… open the same folder picker, starting in the server user's Home directory every time. Browse folders, go up, return Home, or open a typed path, then choose Create session. Only confirmation creates and opens a durable native Codex session in that folder; the highlighted session's directory is never inherited.
- A compact, editable Session summary appears below the session title and is saved with the session. It starts collapsed; click its title to expand or collapse it. The browser remembers this choice across sessions and reloads. Existing notes appear in this area too.
- Minus/plus controls beside the question-directory button adjust the center terminal in 10% steps (80–200%, initially 120%). The browser remembers the selected zoom across sessions and reloads.
- Clipboard images can be pasted into the terminal as uploaded file references.

Projects, Session Overview, review, snapshots, and git delivery are not part of the current interface. Codex sessions retain their native working directories; opening one does not create a new branch or worktree.

Other native CLI backends and Brainstorm Mix remain available. Automatic discovery of external session history currently focuses on Codex.

## Requirements

- Node.js 20.19 or newer, npm, and git.
- An installed and authenticated Codex CLI with `app-server` session APIs.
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
```

The native smoke check uses a temporary mock Codex executable and temporary directories. It checks pagination, persistent board positions, Workbench names/icons/pins without native renames or agent startup, lazy attachment, native IDs and directories, PTY reuse, ANSI screen restoration, terminal query replies, durable new sessions, an independent project shell with resize and reattachment, summaries, and preservation of original directories and history.

Additional legacy backend checks are available through `npm run smoke`.

## Structure

- `apps/web`: React, xterm.js, session browser, session board, native terminal views, and summaries.
- `apps/server`: Fastify HTTP/WebSocket gateway, PTYs, and terminal screen snapshots.
- `apps/cli`: `serve` and `doctor` commands.
- `packages/core`: session metadata, Codex session-service integration, and persistence.
- `packages/protocol`: shared request, response, and event types.
- `packages/adapters`: coding-agent backend integrations.

Workbench metadata is stored in `~/.agent-workbench/store.json`. Codex remains responsible for its own session history. Terminal screen state is held in memory while the gateway is running; after a gateway restart, selecting a session resumes it through Codex again.

Local state, credentials, environment files, logs, browser profiles, test reports, screenshots, dependencies, and build output are excluded from Git. Keep custom runtime data under `.agent-workbench/` or `data/` when storing it inside the checkout, and use sanitized `.env.example` templates for shared configuration. The local `agent-workbench.png` screenshot is also excluded from the npm package. Existing Git history is unaffected by ignore rules.

Detailed design notes, including earlier worktree and review workflows, are in `docs/`.
