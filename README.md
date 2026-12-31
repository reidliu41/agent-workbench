# Mad Fleet View - Local Web Workspace for Coding-Agent Sessions

> **Security-hardened, `mad-core-ux`-powered fork of
> [Agent Workbench](https://github.com/reidliu41/agent-workbench) (`@agent-workbench/cli`
> `v0.3.4`) by Madronis.**
> Licensed under the [MIT License](LICENSE), with regenerated dependency licenses and
> notices in [`THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt).

[![CI](https://github.com/madronis/mad-fleet-view/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/madronis/mad-fleet-view/actions/workflows/ci.yml)
[![Workflow security](https://github.com/madronis/mad-fleet-view/actions/workflows/zizmor.yml/badge.svg?branch=main)](https://github.com/madronis/mad-fleet-view/actions/workflows/zizmor.yml)
[![Scorecard](https://github.com/madronis/mad-fleet-view/actions/workflows/scorecard.yml/badge.svg?branch=main)](https://github.com/madronis/mad-fleet-view/actions/workflows/scorecard.yml)
[![CodeQL](https://github.com/madronis/mad-fleet-view/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/madronis/mad-fleet-view/actions/workflows/codeql.yml)
![React 19.3 + Compiler](https://img.shields.io/badge/React-19.3%20%2B%20Compiler-4C1D95?style=flat-square&logo=react&logoColor=white)
![Vite 8.3 / Tailwind v4](https://img.shields.io/badge/Vite%208.3-Tailwind%20v4-6D28D9?style=flat-square&logo=vite&logoColor=white)
![Design System: mad-core-ux v1.0 (13 pkgs)](https://img.shields.io/badge/Design%20System-mad--core--ux%20v1.0%20(13%20pkgs)-6D28D9?style=flat-square)
![Node.js 20.19+ / Fastify 5](https://img.shields.io/badge/Node.js%2020.19%2B-Fastify%205-3B0764?style=flat-square&logo=nodedotjs&logoColor=white)
![Biome: 0 errors / 0 warnings](https://img.shields.io/badge/Biome-0%20errors%20%2F%200%20warnings-3B0764?style=flat-square)
[![License: MIT](https://img.shields.io/badge/License-MIT-5B21B6?style=flat-square)](LICENSE)
[![Support on Ko-fi](https://img.shields.io/badge/Support-Ko--fi-6D28D9?style=flat-square&logo=kofi&logoColor=white)](https://ko-fi.com/madronis)

`aw` (`@agent-workbench/cli`, also installed as `agent-workbench`) is a local web workspace
that unifies a React 19 + React Compiler, Vite 8, Tailwind CSS v4, and `mad-core-ux`
(`DESIGN.md` v1.0) frontend with a Fastify 5 HTTP/WebSocket gateway and a lazy-loaded
`node-pty` multiplexer for managing native coding-agent sessions (**Mad Hermes**, Codex CLI,
Claude Code, OpenCode, and Brainstorm Mix) across **Session**, **Board**, **Graph**,
**Projects**, **Pull requests** (GitHub PR workspace with custom tags, filters and
persistent text zoom), and **Settings** views, plus on-demand **Handoffs**, **Captures**,
**Notes**, and a global **Activity Center**. Sidebar sessions rename inline with a
double-click, new sessions can carry an optional first prompt that is delivered only once
the CLI shows its empty composer, and Codex answers can show persistent line numbers for
precise references. Sessions stay attached to their original working directories and native
stores, while every HTTP, WebSocket, terminal, and Git action crosses explicit Bearer-token
(browsers exchange it for a single-use WebSocket ticket, so the gateway token never
appears in a connection URL), `Host`/`Origin`, CSP, environment-sanitization, and
worktree-containment boundaries.

## Quickstart

**Prerequisites:** [Node.js `20.19+`](https://nodejs.org/), `npm`, `git`, and at least one installed and authenticated coding-agent CLI (Codex CLI with `app-server` APIs - native transcript disclosure targets Codex `0.174.0` compatibility, covered by mock fixtures in the repository - Claude Code, or OpenCode).

Hover over or click **Views** in the sidebar to open **Settings**, **Graph**, **Board**, **Projects** or **Pull requests**. Use **Projects** to find conversations across agents, **Activity** to see who needs input, **Board** to track progress, **Graph** to connect related tasks, and **Pull requests** to review public GitHub PRs and link them to sessions. Open a Shell to test in the same environment; sessions in one checkout share file changes, so choose separate working directories or Git worktrees when you need independent edits.

### Build and run

Install and build directly from this repository:

```bash
git clone https://github.com/madronis/mad-fleet-view.git && cd mad-fleet-view
npm install
npm run build:package
node dist/cli/index.js serve
```

The foreground server prints a tokenized URL and defaults to `127.0.0.1:3030`. Check local dependencies with `node dist/cli/index.js doctor`. Register built `aw` / `agent-workbench` launchers in `~/bin` (override with `AGENT_WORKBENCH_BIN_DIR`) via `node scripts/install-local-cli.mjs`, then manage the Linux user service:

```bash
node scripts/install-local-cli.mjs
aw start --host 127.0.0.1 --port 3030
aw url
```

`aw` and `agent-workbench` provide identical commands; use `agent-workbench` if the short name is already taken. `aw serve --host 127.0.0.1 --port 3030` runs in the foreground on any platform. For remote or SSH access, opt in explicitly with `aw start --host 0.0.0.0 --port 3030`; keep the token private and prefer SSH port forwarding over binding all interfaces.

<details>
<summary>Service controls and foreground mode</summary>

`aw start` manages a Linux `systemd` user service (no root required), waits for the authenticated gateway, and reuses an already running service. Its address and private token persist across restarts in `~/.agent-workbench/gateway-service.env` with owner-only permissions. It does not enable login-time startup automatically.

```bash
aw status
aw stop
aw start
aw restart
aw restart --cold
aw doctor
aw --version
```

`status` hides the token; `url` deliberately prints private, tokenized access links. `aw restart` loads the new gateway routes while preserving running CLI and Shell processes, terminal buffers, working directories, drafts, and pending approvals. It verifies the replacement before switching and keeps the old gateway when the new one cannot start. Refresh the browser tab to load a new frontend. `aw stop` and `aw restart --cold` intentionally stop running session terminals. The first restart of a service created before the session host must use `--cold`. Service management refuses to overwrite unrelated units or follow configuration-file symlinks.

Foreground mode, for any platform or a host without `systemd --user`:

```bash
aw serve --host 127.0.0.1 --port 3030
```

</details>

### Development server

`npm run dev` starts Vite and the Fastify gateway together, but `apps/server` binds `3030` by default while Vite's dev proxy (`apps/web/vite.config.ts`) targets `3031`. Align them before starting:

```bash
AGENT_WORKBENCH_SERVER_PORT=3030 npm run dev
```

Alternatively, set `AGENT_WORKBENCH_PORT=3031` for the server to match Vite's default proxy target.

### Build and verify

```bash
npm run check:vendor
npm run typecheck
npm run lint:web
npm run test:web
npm run build:package
npm run check:package
npm run smoke:security
```

## Interface showcase

<table align="center">
  <tr>
    <td align="center" width="50%">
      <strong>Mad Hermes Fleet Board (Cyber Obsidian Dark)</strong><br/>
      <a href="docs/assets/mosaic-board.png"><img src="docs/assets/mosaic-board.png" width="440" alt="Mad Hermes Fleet Session Board Kanban in Cyber Obsidian dark mode" /></a><br/>
      <sub>Multi-profile Mad Hermes sessions, pins, tags, and stack steps</sub>
    </td>
    <td align="center" width="50%">
      <strong>Dependency Graph (Cyber Obsidian Dark)</strong><br/>
      <a href="docs/assets/mosaic-graph.png"><img src="docs/assets/mosaic-graph.png" width="440" alt="Mad Hermes session dependency graph in Cyber Obsidian dark mode" /></a><br/>
      <sub>Ordered stacks, dependency edges, and handoff routes</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <strong>Command Palette (<code>Ctrl/Cmd+K</code>)</strong><br/>
      <a href="docs/assets/mosaic-palette.png"><img src="docs/assets/mosaic-palette.png" width="440" alt="Command palette in Cyber Obsidian dark mode" /></a><br/>
      <sub>Instant view, action, and session switcher</sub>
    </td>
    <td align="center" width="50%">
      <strong>Settings &amp; Backend Health (Daylight Light Mode)</strong><br/>
      <a href="docs/assets/mosaic-settings-light.png"><img src="docs/assets/mosaic-settings-light.png" width="440" alt="Settings and backend health view in light mode" /></a><br/>
      <sub>Pure White &amp; Mist Lavender runtime configuration and live Mad Hermes status</sub>
    </td>
  </tr>
</table>

_All screenshots above are captured against synthetic temporary fixtures (`hermes` mock CLI and fictional `/tmp` demo directories); no live repositories or credentials are shown._

<details>
<summary>Additional live Mad Hermes session, board, and graph previews</summary>

| Mad Hermes CLI Session | Board | Graph |
|---|---|---|
| <a href="docs/assets/home-preview.png"><img src="docs/assets/home-preview.png" width="260" alt="Live Mad Hermes CLI session with status badges and independent Shell controls" /></a> | <a href="docs/assets/board-preview.png"><img src="docs/assets/board-preview.png" width="260" alt="Three-column Mad Hermes session board" /></a> | <a href="docs/assets/graph-preview.png"><img src="docs/assets/graph-preview.png" width="260" alt="Mad Hermes session dependency graph" /></a> |

</details>

## Status at a glance

| Area | Current status |
|---|---|
| Upstream base | Fork of [`reidliu41/agent-workbench`](https://github.com/reidliu41/agent-workbench) (`@agent-workbench/cli@0.3.4`), incorporating upstream features (OpenCode native sessions, Native Skill Library, Saved Shell Commands, Favorite Folders, live session activity, global Activity Center, session-preserving gateway reload, Handoffs, Captures, Notes, Backups, Projects, split panes) plus native **Mad Hermes** fleet support, the `mad-core-ux` `DESIGN.md` v1.0 redesign, and security hardening. |
| Monorepo workspaces | 6 npm workspaces (`apps/cli`, `apps/server`, `apps/web`, `packages/protocol`, `packages/core`, `packages/adapters`) on Node.js `>=20.19.0` and TypeScript `5.8`. |
| Design system | `13` active `@madronis/*` packages vendored under `apps/web/vendor/` from `16` entries in `apps/web/vendor/MANIFEST.json` (`DESIGN.md` v1.0 Cyber Obsidian `#0E091C`, Pure White `#FFFFFF`, Madronis Purple `#6C5CE7`, canonical emblem, `SHA-256` and `SHA-512` metadata). `npm run check:vendor` verifies the `SHA-256` digests of all present tarballs. |
| Frontend quality | Biome `2.6.7` (`99` files checked, `0` errors / `0` warnings / `0` infos) and Vitest `5.1.1` + `axe-core` (`12` test files, `96` passing tests). |
| Smoke & security coverage | `20` smoke scripts (`smoke` plus `19` `smoke:*` scripts) in `package.json`, including `smoke:hermes`, `smoke:security`, `smoke:cli`, `smoke:native`, `smoke:claude`, `smoke:opencode`, `smoke:handoffs`, `smoke:handoffs:claude`, `smoke:graph`, `smoke:skills`, `smoke:prompts`, `smoke:clipboard`, `smoke:links`, `smoke:directories`, `smoke:questions`, `smoke:activity`, and `smoke:shell-commands`. |
| Packaging hygiene | `prepack` / `npm run check:package` (`scripts/check-package-contents.mjs`) enforces an explicit allowlist of public release files plus hashed Vite asset patterns, rejecting unexpected or missing files. Auto-generated [`THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt) is bundled. |
| Repository screenshots | Updated `DESIGN.md` v1.0 mosaic and preview PNGs under `docs/assets/` showcase the native Mad Hermes fleet in both Cyber Obsidian dark and Pure White light themes. |

## Architecture

The browser never touches local files or spawns processes directly. Every privileged action crosses the Fastify 5 local gateway, which coordinates `WorkbenchOrchestrator`, lazy `node-pty` terminals, `GitClient`, `LocalStore`, and the backend adapters over shared `@agent-workbench/protocol` types.

`apps/web/vendor/MANIFEST.json` records `16` design-system package entries with `SHA-256` and `SHA-512` metadata; the `13` active `@madronis/*` tarballs it lists are present and installed by `apps/web/package.json`, and `npm run check:vendor` verifies their `SHA-256` digests.

**1. Monorepo Dependency DAG (6 Workspaces + Vendored mad-core-ux)**

```mermaid
flowchart TB
    subgraph ENTRY["Entry"]
        WEB["apps/web<br/>React 19 + Compiler · Vite 8 · Tailwind v4 · mad-core-ux"]
        VENDOR["apps/web/vendor<br/>13 active @madronis/* tarballs · 16 MANIFEST entries"]
        CLI["apps/cli<br/>aw / agent-workbench · commander 13"]
    end
    subgraph GATEWAY["Gateway"]
        SERVER["apps/server<br/>Fastify 5 · HTTP / WebSocket · TerminalManager"]
    end
    subgraph DOMAIN["Domain & Adapters"]
        CORE["packages/core<br/>WorkbenchOrchestrator · LocalStore · GitClient"]
        ADAPTERS["packages/adapters<br/>Codex · Claude Code · OpenCode · Gemini · Qwen · Copilot"]
    end
    subgraph FOUNDATION["Foundation"]
        PROTOCOL["packages/protocol<br/>shared request / response / event types"]
    end

    CLI --> SERVER
    SERVER --> ADAPTERS
    SERVER --> CORE
    SERVER --> PROTOCOL
    WEB --> PROTOCOL
    WEB --> VENDOR
    WEB -. "HTTP / WS + Bearer" .-> SERVER
    ADAPTERS --> CORE
    ADAPTERS --> PROTOCOL
    CORE --> PROTOCOL

    classDef surface fill:#6D28D9,stroke:#EDE9FE,stroke-width:2px,color:#FFFFFF;
    classDef root fill:#7C3AED,stroke:#F5F3FF,stroke-width:2px,color:#FFFFFF;
    classDef edge fill:#5B21B6,stroke:#EDE9FE,stroke-width:2px,color:#FFFFFF;
    classDef engine fill:#4C1D95,stroke:#DDD6FE,stroke-width:2px,color:#FFFFFF;
    classDef cap fill:#3B0764,stroke:#C4B5FD,stroke-width:1.5px,color:#F5F3FF;
    classDef infra fill:#2E1065,stroke:#A78BFA,stroke-width:2px,color:#EDE9FE;
    classDef foundation fill:#1E1B4B,stroke:#8B5CF6,stroke-width:2px,color:#EDE9FE;
    class WEB surface
    class VENDOR cap
    class CLI root
    class SERVER edge
    class CORE,ADAPTERS engine
    class PROTOCOL infra
    style ENTRY fill:#130B24,stroke:#7C3AED,stroke-width:2px,color:#EDE9FE
    style GATEWAY fill:#1B1033,stroke:#6D28D9,stroke-width:2px,color:#EDE9FE
    style DOMAIN fill:#221041,stroke:#5B21B6,stroke-width:2px,color:#EDE9FE
    style FOUNDATION fill:#1E1B4B,stroke:#8B5CF6,stroke-width:2px,color:#EDE9FE
```

**2. Request & Security Boundary Flow**

```mermaid
flowchart LR
    BROWSER["Browser UI<br/>React 19 + xterm.js"]
    EDGE["HTTP / WS Edge<br/>Host / Origin + SHA-256 timingSafeEqual Bearer + CSP"]
    GATEWAY["Fastify Gateway & Orchestrator<br/>256 KiB WS cap · /assets realpath · normalized errors"]
    EXEC["Execution & Git Gate<br/>sanitizedChildEnv · lazy node-pty · worktree containment"]
    NATIVE["Native CLIs & Local Store<br/>Codex / Claude / OpenCode + 0700/0600 store.json"]

    BROWSER --> EDGE
    EDGE --> GATEWAY
    GATEWAY --> EXEC
    EXEC --> NATIVE

    classDef surface fill:#6D28D9,stroke:#EDE9FE,stroke-width:2px,color:#FFFFFF;
    classDef root fill:#7C3AED,stroke:#F5F3FF,stroke-width:2px,color:#FFFFFF;
    classDef edge fill:#5B21B6,stroke:#EDE9FE,stroke-width:2px,color:#FFFFFF;
    classDef engine fill:#4C1D95,stroke:#DDD6FE,stroke-width:2px,color:#FFFFFF;
    classDef cap fill:#3B0764,stroke:#C4B5FD,stroke-width:1.5px,color:#F5F3FF;
    classDef infra fill:#2E1065,stroke:#A78BFA,stroke-width:2px,color:#EDE9FE;
    classDef foundation fill:#1E1B4B,stroke:#8B5CF6,stroke-width:2px,color:#EDE9FE;
    class BROWSER root
    class EDGE edge
    class GATEWAY engine
    class EXEC cap
    class NATIVE infra
```

## Feature matrix

| Capability area | Components | Highlights |
|---|---|---|
| **Native coding-agent sessions** | **Mad Hermes**, Codex CLI, Claude Code, OpenCode, Brainstorm Mix | Mad Hermes discovers read-only SQLite session catalogs across default and named profiles (`HERMES_HOME`, `HERMES_CLI_COMMAND`), supports native personal/project skills, and detects self-evolution capability; OpenCode, Claude Code, and Codex CLI likewise resume by native ID and original `cwd`. |
| **Global Activity Center** | Bell, filters, read state and per-session mute | Tracks working, approval, input, finished and failed turns across Codex (managed and external), Claude Code, OpenCode, profile-scoped Mad Hermes, and the local Brainstorm Mix session runner. Upstream `MixRooms` P2P lifecycle hooks are intentionally omitted, so no peer-to-peer listener, proxy, or exposure path is added. Live decisions stay in memory; the private bounded journal stores titles, IDs, timestamps, read state and mute choices only. |
| **Session Board & Stacks** | 3-column To do / Doing / Done Kanban | Sidebar **Move on Board** shortcuts that update Board and Graph without polling, reusable tags, pins, remembered new-session lane and split preferences, custom names/icons, independent expand/collapse controls, and native session timestamps. |
| **Dependency Graph & Handoffs** | Pan / Fit / Auto layout, Review and Auto handoff modes | Saved negative and positive node coordinates, editable message instructions, handoff history, and native receipt tracking. |
| **Terminal & Independent Shell** | `xterm.js 6` plus headless serialization | Lazy PTY attach, Select commands to editable Run in Shell preview with empty-prompt readiness check, independent 80%-200% zoom, hyperlink preview popover, resizable splits and tabs per session with renaming, maximization and divider drag. |
| **Libraries & Discovery** | Prompt Library, Native Skill Library, Saved Shell Commands, Favorite Folders | Send with Enter and per-prompt Temporary content, native skill catalog, saved commands, and a validated folder picker. |
| **Input & Accessibility** | Dictation/IME unified composition pipeline | `&inputDebug=1` privacy-safe Input trace, OSC 52 browser clipboard forwarding, and `axe-core` verified dialogs with focus restoration. |
| **Dual-mode `mad-core-ux` UI** | Dark / Light / System themes | High-Contrast and Density tokens, `Ctrl/Cmd+K` Command Palette, and a hover/keyboard themed Agent Picker. |

<details>
<summary>Activity Center across agents</summary>

The bell in the sidebar shows live turns and unread results across Codex, Claude Code, OpenCode, Mad Hermes, and local Brainstorm Mix sessions. Hermes profiles remain distinct even when two profiles reuse a native session ID. Upstream `MixRooms` P2P rooms are intentionally omitted, so no peer-to-peer lifecycle, listener, or proxy is exposed. **Needs you** keeps approval and input decisions visible without answering them. **Working** follows managed PTYs, plus listed Codex conversations resumed in another terminal when the local turn index is available. A nonzero unexpected CLI exit is **Failed**; an idle indicator alone is never treated as success.

Activity reuses the existing authenticated WebSocket. The list is sent only while the panel is open, unchanged polls produce no frames, and terminal output is never retained. **Mark all read** affects finished and failed history only. Per-session mute silences both bell indicators without changing CLI approvals. The last 100 results, read state, and mute choices are shared by browsers using that gateway. The private journal beside the store is bounded and metadata-only.

</details>

## Workspace package map

| Workspace | Purpose | Key guarantees |
|---|---|---|
| `apps/cli` | `serve`, `start`, `stop`, `restart`, `restart --cold`, `status`, `doctor`, and systemd user-service controls | Refuses unit overwrite and configuration symlinks; keeps service credentials owner-only; validates live replacements and rolls back failed binds. |
| `apps/server` | Fastify 5 HTTP/WebSocket gateway, PTYs, terminal snapshots, handoffs, Activity Center | Token auth, `Host`/`Origin` checks, hardened headers, bounded WS payloads, private metadata-only activity state. |
| `apps/web` | React 19 frontend: Session, Board, Graph, Settings, Handoffs, Activity Center | React Compiler, Tailwind v4, `mad-core-ux`, Biome and Vitest coverage. |
| `apps/web/vendor/` | Vendored `@madronis/*` design-system tarballs | `16` manifest entries record `SHA-256` and `SHA-512` metadata; the `13` active tarballs are installed by `apps/web/package.json`, and their `SHA-256` digests are checked by `npm run check:vendor`. |
| `packages/protocol` | Shared request, response, and event types | Single typed contract between web and gateway. |
| `packages/core` | Orchestrator, local store, Git client, security helpers | Atomic private writes, sanitized child env, worktree containment, redacted output. |
| `packages/adapters` | Codex, Claude Code, OpenCode, Gemini, Qwen, Copilot backends | Native-session resume and separate CLI authentication. |

## UI, Themes & Keyboard Shortcuts

### Theme modes

| Theme mode | Behavior |
|---|---|
| Dark | Default palette; Obsidian-Violet surfaces with the `purple` accent. |
| Light | Light surfaces for bright environments. |
| System | Follows `prefers-color-scheme`. |
| High-Contrast | `data-ux-contrast="high"` semantic tokens. |
| Density | `compact` / `standard` / `generous` spacing tokens. |

`apps/web/src/theme/themeInit.ts` reads `localStorage` directly before paint to set the `data-ux-*` attributes and `colorScheme`, while `ThemeProvider` (`@madronis/themes`, wired in `apps/web/src/main.tsx`) and `@madronis/tokens` CSS (`apps/web/src/styles/app.css`) bind the runtime palette and tokens with the `purple` accent.

### Keyboard shortcuts & terminal controls

| Control / action | Shortcut or UI control |
|---|---|
| Command Palette | `Ctrl+K` / `Cmd+K` |
| Multiline newline in Claude Code | `Shift+Enter` |
| Dismiss popover/modal and restore source terminal focus | `Esc` |
| Font zoom (80%-200%) | Zoom-out (`-`) and zoom-in (`+`) buttons with live percentage readout |
| Themed Agent Picker navigation | `Arrow` / `Home` / `End` / `Enter` / `Esc` |

## Operational workflows & verification

<details>
<summary>Native agent sessions (OpenCode, Codex CLI, Claude Code, create and rename)</summary>

`OPENCODE_CLI_COMMAND`, `OPENCODE_CONFIG_DIR`, and `OPENCODE_DB` select the OpenCode executable, profile, and database; they apply in a foreground `aw serve` session or when placed in `~/.agent-workbench/gateway-service.env`, whereas `aw start` automatically captures `CODEX_CLI_COMMAND`, `CLAUDE_CODE_COMMAND`, `CLAUDE_CONFIG_DIR`, and `AGENT_WORKBENCH_*`. Workbench reads only the native metadata index (an SQLite catalog) for discovery; it never launches a CLI to list sessions, never scans transcripts, and never migrates the native database. Opening a session resumes its original ID in its original directory; creating one preallocates a stable `ses_` ID. Native permissions, prompts, and logins stay inside OpenCode.

`CODEX_CLI_COMMAND` selects the Codex executable, used for both discovery and terminal resume. `CLAUDE_CODE_COMMAND` and `CLAUDE_CONFIG_DIR` select the Claude Code executable and profile; conversations are discovered across native project directories and resume by original ID. Native slash commands, tool disclosures, and permissions stay inside each CLI.

Sidebar and Board cards start collapsed. Use the compact button beside Refresh in the sidebar or before Tags on the Board to expand or collapse all cards, and **Expand card / Collapse card** in a card menu for individual exceptions. Custom names live in Workbench's private store; native records are never renamed. Rename or edit **Session name** before creating a session; clearing it keeps the original naming behavior.

In the sidebar, open **… → Move on Board** and choose **To do**, **Doing**, or **Done** without leaving the current session. The highlighted lane is the current one, and moving to Done follows the same handoff settings as dragging the card on Board. Board and Graph update immediately from this menu without extra polling, and the active terminal keeps running.

The new-session dialog remembers **Open to the right** and the last selected Board lane in private browser storage across agents and reloads. Stored preferences are accepted only when they exactly match a known lane or the checkbox state, so tampered values fall back to safe defaults. When splitting is unavailable, the saved split preference is preserved for later.

</details>

<details>
<summary>Shell splits and tabs</summary>

Open **Shell** in a session. Choose **Split down** or **Split right** to run another terminal alongside the first, or **+** for a separate tab. The new terminal starts in the selected Shell's current directory when available, falling back to the session directory. Each terminal has its own process and input. Narrow panels show tabs when the split cannot fit.

- Drag a divider to resize the two adjacent areas. Double-click it to restore an equal split. With the divider focused, use the arrow keys to resize or Enter to reset.
- Double-click a name to rename a terminal. Double-click the header background to maximize or restore a pane.
- **Run in Shell** selects the last terminal you focused in this browser tab. Check the name and directory or choose another terminal before running. A busy terminal never redirects your command to a different one.
- Collapse **Shell** to leave tasks running. **×** ends that terminal for everyone viewing the session. Workbench asks before closing a busy terminal or discarding unfinished input.
- Layouts and names stay with the running session host across page reloads and managed gateway restarts. A full shutdown ends all terminals and clears their layouts.
- Reloading a session in the same tab restores its open **Shell**, **Notes** or linked PR panel. A collapsed panel stays closed.

</details>

<details>
<summary>Notes</summary>

Open **Notes** in a Codex, Claude Code, OpenCode or Mad Hermes session to keep Markdown notes beside the terminal. **Preview** renders the note, **Edit** saves changes to the Workbench host, and **Raw** shows the source to read and copy. **Updated** shows the last save time in your device's local time (`YYYY-MM-DD HH:mm`). Wait for **Saved on the Workbench host** before closing the browser.

Each session has one private file of up to 8 MiB under the gateway's notes directory. A save is rejected when the file changed on disk since it was loaded, so copy your draft before reloading it. A Brainstorm session's **Notes** tab shows the same **Updated** time after you save its discussion notes.

</details>

<details>
<summary>Select and run commands in Shell</summary>

Use **Select commands** in Agent CLI to draw a green rectangle around commands. Releasing the mouse opens an editable **Run in Shell** preview; confirming opens Shell and executes the block in order. Ordinary drag keeps the CLI's native selection. Run becomes available when Shell is at an empty prompt; busy shells, unfinished input, and destinations changed since review are blocked. Previewing or cancelling executes nothing and starts no Shell. Command transfers use the local gateway without model calls.

</details>

<details>
<summary>Prompt library, Temporary content, terminal links, and independent zoom</summary>

Each saved Prompt has a **Send with Enter** checkbox. Unchecked, clicking inserts the prompt with a newline before and after; checked, it also sends Enter immediately. The triangle below the checkbox opens **Temporary content** for changing context such as a PR URL; Insert and Copy use the temporary text, a blank line, and the saved prompt, and never alter the saved prompt. Each prompt keeps its own temporary text in the current session view.

HTTP(S) addresses and native hyperlinks open a small destination preview; select it to open a new tab. Escape, the close button, or clicking outside dismisses it and restores terminal focus, and previewing never fetches the destination. Agent CLI and Shell each have independent zoom-out (`-`) and zoom-in (`+`) buttons with a live percentage readout from 80% to 200%, saved per browser and restored after reload without restarting the process.

</details>

<details>
<summary>Session handoffs (Review, Auto, editable instructions, history, and native delivery)</summary>

In Codex CLI and Claude Code Graphs, each source with outgoing connections has a **Handoff** button. Handoffs stay within the selected CLI. Choose **Review** for an editable six-section dialog (source goal, work summary, workspace, actions/changes, test results, open items) or **Auto** to send the latest saved draft immediately; Auto also applies to future transitions into **Done**. Saving or closing a draft never sends it.

New handoffs start with **Message instructions**; the default asks the target to read for context, reply exactly `Yes, I understand`, and wait. **Regenerate** refreshes the report from the latest saved source summary and workspace metadata without calling a model API. Delivery uses Codex's native message queue or Claude Code's local inbox, reusing an open process or resuming its exact UUID in its original directory. The history panel distinguishes queued messages, native receipt, and replies; a restart before confirmation becomes uncertain and is not replayed automatically.

</details>

<details>
<summary>Dictation, IME, input diagnostics, and browser clipboard forwarding</summary>

Terminal input reconciles composition and browser text edits through one path, preserving confirmed voice text before focus changes, keeping IME candidate keystrokes with the input method, and handling Option shortcut sequences and native focus restoration. Printable input reaches the browser before it is sent to the CLI so an input method can start composing after the first keydown.

For intermittent input issues, append `&inputDebug=1` to a tokenized session URL to enable an in-memory **Input trace** of event types, text lengths, and focus state. Reports exclude input text, audio, printable key characters, URLs, tokens, and session IDs; they are not saved to browser storage or sent to the server. Remove the parameter to disable tracing.

Codex copies are forwarded to the attached browser over the terminal clipboard protocol, including when the server has its own desktop clipboard. Its PTY receives a remote-terminal hint and does not inherit an enclosing tmux/screen identity. This startup change applies to newly started Codex PTYs. A live `aw restart` preserves existing PTYs; use `aw restart --cold` only when a full process restart is acceptable.

</details>

<details>
<summary>Full validation, smoke, and browser regression commands</summary>

```bash
npm run check:vendor
npm run typecheck
npm run lint:web
npm run test:web
npm run build:package
npm run check:package
npm run smoke:security
npm run smoke:cli
npm run smoke:native
npm run smoke:claude
npm run smoke:opencode
npm run smoke:handoffs
npm run smoke:handoffs:claude
npm run smoke:graph
npm run smoke:skills
npm run smoke:prompts
npm run smoke:activity
npm run smoke:shell-commands
npm run smoke:clipboard
npm run smoke:links
npm run smoke:directories
npm run smoke:questions
```

Smoke checks use temporary mock CLIs, fictional profiles, and temporary directories, so they never read saved conversations or provider credentials. Set `AGENT_WORKBENCH_BROWSER_CHECK` to a script under `scripts/` (for example `scripts/handoff-browser-check.mjs`, `scripts/directory-browser-check.mjs`, `scripts/shell-browser-check.mjs`, `scripts/clipboard-browser-check.mjs`, `scripts/terminal-composition-browser-check.mjs`, or `scripts/graph-drag-browser-check.mjs`) alongside a native or Claude smoke command; set `AGENT_WORKBENCH_CHROME_PATH` and optionally `AGENT_WORKBENCH_PUPPETEER_MODULE` for browser suites. Real-CLI opt-ins such as `npm run smoke:claude:local` and `npm run smoke:handoffs:claude:local` use temporary profiles that are removed afterward.

</details>

## Security & reliability invariants

- **Loopback-first binding and constant-time Bearer auth.** The gateway binds `127.0.0.1:3030` by default; HTTP `Authorization: Bearer` and WebSocket auth are verified with SHA-256 digests and `timingSafeEqual`, using `AGENT_WORKBENCH_TOKEN` or an auto-generated local token. The browser exchanges its Bearer for a short-lived single-use WebSocket ticket over an authenticated POST, and a legacy query token can never override or rescue an invalid Authorization header.
- **DNS-rebinding and CSWSH defense.** When bound to loopback (`127.0.0.1` / `::1`, the default), `isAllowedHost` enforces loopback hostnames (including IPv6 wildcard checks) and `isAllowedOrigin` checks same-host origins (`[::1]`, `:80`/`:443`, case-insensitive) on both HTTP and WebSocket upgrades; binding all interfaces (`0.0.0.0` / `::`) or explicitly opting into remote origins widens accepted hosts while keeping constant-time Bearer token auth enforced.
- **Hardened headers and asset containment.** Responses set `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a strict `Content-Security-Policy` with `script-src 'self'` and `frame-ancestors 'none'`; `/files/raw` is sandboxed and `/assets/*` resolves through realpath containment.
- **Bounded WebSocket and terminal lifecycle.** The gateway uses `maxPayload: 256 KiB`, `perMessageDeflate: false`, bounded session file reads, lazy-loaded `node-pty`, and a hardened `TerminalManager` lifecycle.
- **Private, bounded Activity Center state.** The activity journal is owner-only `0600`, opened with `O_NOFOLLOW`, capped at 1 MiB, and validated on load. Activity actions require Bearer auth, strict UUIDs and no unknown fields. Only titles, session IDs, profiles, timestamps and read/mute flags are persisted; commands, prompts and terminal output are never retained. External Codex turn metadata is read only from the status columns of a regular, non-symlinked `thread_history_1.sqlite` and its companions.
- **Owner-only live restart rendezvous.** `aw restart` uses a private `0700` local directory, validates the requesting PID, accepts no executable path or network request, and rolls environment settings back when a replacement gateway fails to bind.
- **Sanitized child processes and Git safety.** `sanitizedChildEnv` strips `AGENT_WORKBENCH_TOKEN` from spawned children; `GitClient` rejects option injection, enforces timeouts and buffers, and redacts credentials; realpath worktree containment is enforced by `isInsideDirectory`, and private `0700`/`0600` temp dirs hold Gemini ACP data.
- **Crash-durable local store and redacted telemetry.** `~/.agent-workbench/store.json` uses atomic `0700`/`0600` writes, persisted session IDs are re-validated, logger output redacts tokens, systemd units refuse overwrite or symlink following, and the opt-in `&inputDebug=1` trace excludes text, tokens, and URLs.
- **Supply-chain and package verification.** `npm run check:vendor` verifies `SHA-256` digests for all present vendored `@madronis/*` tarballs in `apps/web/vendor/MANIFEST.json` (at least `13` required, absent manifest entries skipped); `prepack` / `npm run check:package` enforce an allowlist of `22` fixed public file paths plus the two hashed asset patterns. There is no `preinstall` hook, so run `npm run check:vendor` explicitly before or after installing.

## Honest scope

- **Public npm package tracks upstream.** `@agent-workbench/cli` on public npm points to upstream rather than this hardened fork, so install and build from source as shown in Quickstart.
- **Local code-execution surface, not a sandbox or multi-user SaaS.** There is no multi-user RBAC; do not expose it directly to the public internet. Keep tokenized URLs private and prefer SSH port forwarding for remote access.
- **Coding-agent CLIs are separate.** Codex CLI, Claude Code, OpenCode, and other agents are installed and authenticated independently and are not bundled with Mad Fleet View.
- **Hidden legacy backends.** Gemini, Qwen, and GitHub Copilot entries are hidden in the default Agent Picker while their adapters and saved data remain intact.
- **Platform service controls.** `aw start`/`stop`/`restart` manage a Linux `systemd` user service; live `restart` keeps the session host, while `stop` and `restart --cold` replace it. Use foreground `aw serve` on macOS, Windows, or hosts without `systemd --user`.
- **Volatile terminal screen buffers.** Live screen snapshots live in gateway memory. A live restart keeps them in the same session host; after a cold restart, selecting a session resumes it cleanly through its native CLI.

## Documentation map

| Document | Purpose |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | Upstream architecture notes on the gateway, orchestrator, adapters, and storage boundaries. |
| [`docs/security.md`](docs/security.md) | Upstream threat model and default settings; see the invariants above for the hardened fork. |
| [`docs/adapters.md`](docs/adapters.md) | Upstream adapter reference for Gemini, Codex, Claude Code, Qwen, and Copilot; predates OpenCode support and does not document the current environment variables. |
| [`docs/data_model.md`](docs/data_model.md) | Upstream JSON store data model; predates the `better-sqlite3`-backed OpenCode catalog reading. |
| [`docs/design.md`](docs/design.md) | Upstream design principles and product thesis; predates the `mad-core-ux` redesign. |
| [`docs/product.md`](docs/product.md) | Upstream product scope and user workflows. |
| [`docs/tech_stack.md`](docs/tech_stack.md) | Upstream stack overview; predates `mad-core-ux`, `better-sqlite3`, and OpenCode support. |
| [`docs/session_native_direction.md`](docs/session_native_direction.md) | Upstream direction notes on native-session discovery and resume. |
| [`docs/gemini_parity.md`](docs/gemini_parity.md) | Upstream Gemini backend parity notes. |
| [`docs/implementation_plan.md`](docs/implementation_plan.md) | Upstream implementation milestones and sequencing. |
| [`docs/roadmap.md`](docs/roadmap.md) | Upstream planned features and open work. |
| [`docs/market_analysis.md`](docs/market_analysis.md) | Upstream positioning against adjacent tools. |
| [`THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt) | Required dependency licenses and copyright notices. |

## License

MIT License - see [`LICENSE`](LICENSE). Required dependency licenses and copyright notices are maintained in [`THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt) (regenerated by `npm run build:package`). Built by Madronis as a hardened, `mad-core-ux`-powered fork of [Agent Workbench](https://github.com/reidliu41/agent-workbench); coding-agent executables are installed separately and are not bundled.
