<h1 align="center">
  <img src="docs/assets/agent-workbench-logo.svg" alt="Madronis Fleet View — Agent Workbench" width="240" height="76" />
</h1>

<p align="center">
  <a href="apps/web/package.json"><img src="https://img.shields.io/badge/React-19.3%20%2B%20Compiler-149ECA?logo=react&logoColor=white" alt="React 19" /></a>
  <a href="apps/web/vite.config.ts"><img src="https://img.shields.io/badge/Vite-8.3-646CFF?logo=vite&logoColor=white" alt="Vite 8" /></a>
  <a href="apps/web/src/styles/app.css"><img src="https://img.shields.io/badge/Tailwind%20CSS-v4-06B6D4?logo=tailwindcss&logoColor=white" alt="Tailwind CSS v4" /></a>
  <a href="apps/web/vendor/MANIFEST.json"><img src="https://img.shields.io/badge/Design%20System-mad--core--ux%20(13%20pkgs)-6D28D9" alt="mad-core-ux" /></a>
  <a href="apps/web/biome.json"><img src="https://img.shields.io/badge/Biome-0%20errors%20%2F%200%20warnings-22C55E" alt="Biome clean" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-334155" alt="MIT License" /></a>
</p>

**Madronis Fleet View** (`@agent-workbench/cli` / `mad-fleet-view`) is a local web workspace built on **React 19 + React Compiler, Vite 8, Tailwind CSS v4, and `mad-core-ux`** for managing native coding-agent sessions (Codex CLI, Claude Code, Gemini, Qwen, Copilot, Brainstorm Mix) and tracking tasks across **Session**, **Board**, **Graph**, and **Settings** views (plus on-demand **Handoffs** review/history dialogs).

## Interface Mosaic

<table>
  <tr>
    <td align="center" width="50%">
      <a href="docs/assets/mosaic-board.png"><img src="docs/assets/mosaic-board.png" alt="Session Board — Obsidian-Violet Dark" width="440" /></a><br />
      <sub><strong>Session Board (Dark)</strong> · 3-column Kanban, pins, tags &amp; stack steps</sub>
    </td>
    <td align="center" width="50%">
      <a href="docs/assets/mosaic-graph.png"><img src="docs/assets/mosaic-graph.png" alt="Session Dependency Graph — Obsidian-Violet Dark" width="440" /></a><br />
      <sub><strong>Dependency Graph (Dark)</strong> · Ordered stacks, edges &amp; handoffs</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="docs/assets/mosaic-palette.png"><img src="docs/assets/mosaic-palette.png" alt="Command Palette (Ctrl/Cmd+K) — Obsidian-Violet Dark" width="440" /></a><br />
      <sub><strong>Command Palette (<code>Ctrl/Cmd+K</code>)</strong> · Instant view &amp; session switcher</sub>
    </td>
    <td align="center" width="50%">
      <a href="docs/assets/mosaic-settings-light.png"><img src="docs/assets/mosaic-settings-light.png" alt="Settings &amp; Backend Health — Light Mode" width="440" /></a><br />
      <sub><strong>Settings &amp; Health (Light Mode)</strong> · Live runtime config &amp; backend status</sub>
    </td>
  </tr>
</table>

## Architecture

```mermaid
%%{init: {
  "theme": "base",
  "themeVariables": {
    "background": "#0B0E1A",
    "primaryColor": "#1C1833",
    "primaryTextColor": "#F8FAFC",
    "primaryBorderColor": "#6D28D9",
    "secondaryColor": "#151224",
    "secondaryTextColor": "#EDE9FE",
    "secondaryBorderColor": "#5B21B6",
    "tertiaryColor": "#0F172A",
    "tertiaryTextColor": "#E2E8F0",
    "tertiaryBorderColor": "#7C3AED",
    "lineColor": "#A78BFA",
    "clusterBkg": "#0F172A",
    "clusterBorder": "#5B21B6",
    "fontFamily": "Inter, ui-sans-serif, system-ui, sans-serif"
  }
}}%%
flowchart TB
    classDef navy fill:#0F172A,stroke:#5B21B6,stroke-width:1.5px,color:#F8FAFC
    classDef midNavy fill:#151224,stroke:#7C3AED,stroke-width:1.5px,color:#F8FAFC
    classDef deepPurple fill:#4C1D95,stroke:#A78BFA,stroke-width:1.75px,color:#F8FAFC
    classDef royalPurple fill:#5B21B6,stroke:#C4B5FD,stroke-width:1.75px,color:#FFFFFF
    classDef storeNavy fill:#1C1833,stroke:#6D28D9,stroke-width:1.5px,color:#EDE9FE

    subgraph WEB["apps/web — React 19 · Vite 8 · Tailwind v4 · mad-core-ux"]
        direction LR
        SHELL["App Shell · Sidebar · Cmd+K Palette · Theme"]:::royalPurple
        VIEWS["Session / xterm.js · Board · Graph · Handoffs · Brainstorm · Settings"]:::deepPurple
        UX["13 Vendored @madronis/* Packages (MANIFEST SHA-256 Verified)"]:::midNavy
    end

    subgraph GW["apps/server & apps/cli — Fastify HTTP / WebSocket Gateway"]
        direction LR
        CLI["aw / agent-workbench CLI (serve · start · stop · doctor)"]:::midNavy
        API["Fastify REST + WS Gateway (Token Auth · Lazy node-pty)"]:::deepPurple
        PTY["Terminal Multiplexer · Headless xterm · Shell Readiness"]:::navy
    end

    subgraph CORE["packages/* — Shared Domain & Adapters"]
        direction LR
        PROTO["@agent-workbench/protocol — Typed Graph, Prompts, Handoffs, Terminal"]:::navy
        STORE["@agent-workbench/core — LocalStore (~/.agent-workbench/store.json) & EventBus"]:::storeNavy
        ADAPT["@agent-workbench/adapters — Codex · Claude Code · Gemini · Qwen · Copilot"]:::storeNavy
    end

    SHELL --> VIEWS
    UX --> SHELL
    UX --> VIEWS
    VIEWS -->|"HTTP / WS + Token"| API
    CLI --> API
    API --> PTY
    API --> STORE
    API --> ADAPT
    VIEWS -.-> PROTO
    API -.-> PROTO

    style WEB fill:#16122B,stroke:#7C3AED,stroke-width:1.5px,color:#EDE9FE
    style GW fill:#111329,stroke:#6D28D9,stroke-width:1.5px,color:#DDD6FE
    style CORE fill:#0F172A,stroke:#5B21B6,stroke-width:1.5px,color:#DDD6FE
```

## Why Agent Workbench

Coding agents often run directly on a development machine or a test server, where the terminal is the most practical way to work. As sessions and tasks accumulate, it becomes harder to find the right conversation, see what is in progress, and keep track of related work.

Desktop tools can also tie a workflow to a particular operating system or local setup. A browser-based interface lets you access the workspace across operating systems and devices, without depending on a specific desktop app or terminal. The coding agents and test tools still run in the environment where they are installed.

Agent Workbench brings session management, task status, and dependencies into a visual workspace, while keeping sessions connected to their original working directories and environments. Follow progress on the Board, explore task relationships in Graph, and return to the agent or open a shell to continue working and testing in the same environment.

## Interface previews

### Home

A sample Agent CLI session with an independent Shell pane.

<details>
<summary>Select and run commands in Shell</summary>

Use **Select commands** in Agent CLI to draw a green rectangle around commands. Releasing the mouse opens an editable **Run in Shell** preview; confirming opens Shell and executes the block in order. Ordinary text dragging keeps the CLI's native selection and copy behavior, and browser-owned text selections copy on release. There is no extra Copy button or disappearing floating action. The preview shows the actual destination directory; busy shells, unfinished input and destinations changed since review are blocked. If the selected source changes while drawing, AW asks you to select again. Previewing or cancelling does not execute anything or start a Shell. Command transfers use the local gateway without model calls.

Run becomes available when Shell is at an empty prompt. Clearing a draft with Ctrl+U or Backspace restores readiness without submitting it; running programs and remaining multiline input still block delivery. The preview explains the blocking condition; click **Recheck Shell** after returning Shell to its prompt.

</details>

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

`aw` is the short command; `agent-workbench` provides the same commands if the short name is already used by another tool. Both run the packaged CLI directly.

<details>
<summary>Service controls and foreground mode</summary>

Background management currently uses a Linux systemd user service and does not require root. `start` waits for the authenticated gateway to become ready and reuses an already running service. Its address and private token persist across restarts; it preserves an existing Workbench service's settings. It does not enable login-time startup automatically.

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

</details>

## Run from source

<details>
<summary>Build, run and register the local CLI</summary>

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

</details>

## Features

<details>
<summary>OpenCode native sessions and themed agent picker</summary>

`OPENCODE_CLI_COMMAND` selects the OpenCode executable, `OPENCODE_CONFIG_DIR` its native profile, and `OPENCODE_DB` its session database. Workbench reads only the native metadata index (an SQLite catalog) for discovery; it never launches a CLI to list sessions, never scans transcripts, and never migrates the native database. Catalog reads are cached and invalidated by file metadata, so large session stores stay fast.

Opening a session resumes its original ID in its original working directory. Creating one preallocates a stable `ses_…` ID and starts OpenCode with `-s`. The live working indicator uses OpenCode's own busy/idle metadata, only read when the terminal produces output. Native permissions, prompts and logins stay inside OpenCode. OpenCode sessions support the Board, Stacks, dependencies, tags, Workbench names/icons/pins, Question navigation, personal Skills, an independent Shell, and confirmed native deletion (including recorded subagent history) that preserves the project directory.

The Agent picker uses the Workbench theme. Hover to open, keep the pointer inside to choose, and move away to collapse; hovering preserves your current input focus. Click, touch, Arrow keys, Home/End, Enter and Escape remain available. It offers Codex CLI, Claude Code, OpenCode and Brainstorm Mix. Gemini, Qwen and GitHub Copilot entries are temporarily hidden; their existing integrations and saved data remain intact.

Settings uses the same visible-agent list for backend commands, health and diagnostic warnings. Hidden legacy terminal defaults and the generic fallback are omitted. Node, Git, storage and server diagnostics remain visible, as do missing-installation warnings for the supported agents.

</details>

<details>
<summary>Codex CLI and Claude Code sessions</summary>

`CODEX_CLI_COMMAND` can select a specific Codex executable. Workbench uses the same executable for session discovery and terminal resume.

`CLAUDE_CODE_COMMAND` selects the Claude Code executable, and `CLAUDE_CONFIG_DIR` selects its native profile. Selecting Claude Code discovers conversations across its native project directories without launching agents. Opening a conversation resumes its original ID in its original working directory; creating one starts Claude with a stable new ID in the folder you choose. Project-local model and provider settings continue to apply, including a local Ollama configuration.

Claude sessions support the Board, Stacks, dependencies, tags, Workbench names/icons/pins, summaries, new tabs, reusable Prompts, and an independent Shell. Native slash commands, tool disclosures and permissions stay inside Claude Code. Question navigation supports its classic and fullscreen transcript viewers; Shift+Enter inserts a newline. Delete requires confirmation and removes the selected native transcript and recorded subagent history while preserving the project directory and other conversations.

Sidebar and Board cards start collapsed to their titles. The compact button beside Refresh in the sidebar and the one before Tags on the Board independently expand or collapse all cards. Use **Expand card / Collapse card** in a card's three-dot or right-click menu for individual exceptions. Preferences stay in the current browser, separately for each view and CLI. Expanded Board cards and Graph nodes show the native session's last update time in the same local format as the sidebar; hover the time for its full date and timezone.

</details>

<details>
<summary>Create and rename sessions</summary>

The New session folder picker filters folder names as you type, highlights matching prefixes, and narrows to an exact match. Add a trailing slash, press Enter on a single match, or click a folder to browse its children. Create session uses only a validated folder. Directory listings are cached briefly in the dialog; typing never creates a session or saves your search history.

You can edit **Session name** before creating a session, or use **Rename** afterward. Leaving the default name or clearing the field keeps the original naming behavior. Custom names stay in Workbench's private local store; sessions created from the CLI are still discovered automatically with their native names, and their original records are never renamed.

</details>

<details>
<summary>Prompt library and Send with Enter</summary>

Each saved Prompt has a small checkbox beside its title with the tooltip **Send with Enter**. It is initially unchecked: clicking the prompt inserts its content at the Agent CLI cursor with an extra newline before and after. Check it to send Enter immediately after insertion. Clicking the checkbox, Copy or Edit never submits anything. The prompt library is available in Agent CLI; the option stays with that prompt while the current workspace is open.

The small triangle below the checkbox opens **Temporary content** for a changing PR URL or other context. It starts empty. When filled, Insert and Copy both use the temporary text, a blank line, and the saved prompt; empty or whitespace-only text uses the saved prompt alone. Insert still follows the checkbox; Copy never sends Enter or adds insertion padding. Each prompt keeps its own temporary text in the current session view, without changing the saved prompt or writing the extra text to storage. Clear it to return to the original prompt; refreshing or leaving the session discards it.

</details>

<details>
<summary>Terminal links and independent zoom</summary>

In both Agent CLI and Shell, HTTP(S) addresses and native hyperlinks open a small preview showing the actual destination. Select its link to open a new browser tab. Escape, the close button, or clicking outside dismisses it. Escape and the close button return focus to the source terminal. Previewing does not fetch the destination or interrupt the agent.

Agent CLI and Shell each have their own **− / percentage / +** font controls, from 80% to 200%. Each pane's zoom is saved separately in this browser and restored after a reload or reopening Shell. Adjusting the font resizes that terminal without restarting its process.

</details>

<details>
<summary>Graph layout and saved node positions</summary>

Graph nodes in the selected Stack can move in every direction, including left and above the original canvas origin. Drag the background to pan into more space, or use **Fit** to bring all connected nodes back into view. Manual positions are saved in the private local store and restored after refresh; **Auto layout** returns the Stack to its automatic arrangement.

</details>

<details>
<summary>Dictation, IME and input diagnostics</summary>

Terminal input includes compatibility handling for dictation and IME commits, including pressing left Option twice or holding right Option for voice input. Workbench reconciles composition and browser text edits through one terminal input path, preserving confirmed voice text before a focus change can clear it. IME candidate keystrokes remain with the input method, and switching input sources does not depend on receiving every OS shortcut key release. Committed textarea content is cleared after pending composition work, and stale completion notifications after a mouse click do not resend it. Intentional repeated phrases remain intact. Option and window-focus restoration can return to the last terminal input after an OS dictation focus change while preserving focus in other text fields, modal dialogs and the Shell pane.

Printable keyboard input reaches the browser before it is sent to the CLI, so an input method can start composing after the first keydown. Accessibility dictation payloads containing a full word or sentence follow the same text path. Returning from a native window or clicking an already focused terminal refreshes the browser's native input context when no edit is pending; active preedit is preserved. A composition interrupted by a native focus change is released when a later non-IME key confirms it has ended. This keeps the running CLI and its draft intact without reloading the page.

For intermittent input issues, append `&inputDebug=1` to an existing tokenized session URL. This enables an **Input trace** button for a bounded, in-memory report of event types, text lengths and focus state. Reports exclude input text, audio, printable key characters, URLs, tokens and session IDs; they are not saved to browser storage or sent to the server. Reproduce the issue, then open **Input trace** and use **Copy trace** to share the report manually. Remove the parameter to disable tracing.

</details>

<details>
<summary>Browser clipboard forwarding</summary>

Codex copies are forwarded to the attached browser over the terminal clipboard protocol, including when the server has its own desktop clipboard. Its PTY receives a remote-terminal hint and does not inherit an enclosing tmux/screen identity; GUI, project and provider settings remain available to user commands. If the browser blocks copying, use the inline Copy retry. Successful copies remain silent in Workbench. Existing processes keep their original environment: this startup change requires a gateway update and a newly started Codex PTY. A gateway restart stops running terminals; use the session's Stop control before reconnecting only when its work can be interrupted.

</details>

<details>
<summary>Session handoffs: Review, Auto and editable instructions</summary>

In Codex CLI and Claude Code Graphs, each source with outgoing connections has a visible **Handoff** button beside its connector. Handoffs stay within the selected CLI. Open the button to see the source → target route and choose **Review** or **Auto**; sources with multiple downstream sessions have a target selector, and every connection keeps its own mode. Review opens an editable dialog with six sections and the exact complete message, including the source and target names/IDs and a report of the source session's work. The sections cover the source goal, work summary, workspace, actions/changes, test results and open items. Saving or closing a draft never sends it. Clicking Auto immediately sends the latest saved draft for that connection, preserving its instructions and report edits; if none exists, it prepares and sends a new handoff. Auto also applies to future transitions of that source into **Done** on the Board. A normal model reply or process exit does not trigger a handoff. Moving a source to Done in Review mode creates a draft for human approval. Longer chains are supported; each link is configured separately.

New handoffs start with **Message instructions**. The default asks the target to read for context, reply exactly `Yes, I understand`, and wait for the user's next instruction without starting work or returning another report. In Review, use **Edit → Save** below the prompt to change or clear it; this saves only the instructions and preserves unsaved report edits. **Regenerate** refreshes the six report sections from the latest locally saved source summary and workspace metadata, replacing manual report edits while preserving the saved instructions. It does not call a model API or use the prompt to rewrite the report. **Save draft** saves your manually edited report. The footer has Close, Save draft and Send handoff; closing never sends, and the Review/Auto choice panel closes after either choice. Instructions stay in the private draft, appear in the exact preview, and are sent exactly as reviewed. Auto reuses a saved draft when available; newly prepared Auto handoffs use the default instructions. Send handoff closes the dialog once the native CLI has queued the message; failures keep the content visible with an explanation.

</details>

<details>
<summary>Handoff history, delivery and model usage</summary>

Starting or refreshing Workbench loads historical drafts without opening a review dialog. Use the connection's **Handoff → Review** to resume its saved draft; the same dialog includes recent handoff history. There is no separate toolbar or floating Handoffs button. The pending draft count appears once inside the history panel as **awaiting review**, not as a total history count. History rows keep their height and scroll inside the panel; long session names show up to two lines, with the full source → target route available on hover. Explicit Review clicks and newly created Done-triggered reviews during the current page visit still open the dialog; background polling and focus do not reopen historical drafts.

Codex delivery uses its installed CLI's native message queue. Claude Code delivery on Linux and macOS uses the selected session's local inbox, reusing an open process or resuming its exact UUID in its original directory. It leaves the target's input draft untouched. Claude's native inbound rules and permission prompts remain authoritative: a socket write is recorded as queued, and receipt/reply is confirmed only from the native transcript. Held or refused messages are never reported as received; a restart before confirmation becomes uncertain and is not replayed automatically. Late native confirmation can resolve that state. The Claude inbox adapter is compatibility-tested against Claude Code 2.1.339; missing or incompatible metadata fails with the saved message preserved. See [Claude Code cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging).

Both paths reuse the CLI's existing authentication and model/provider configuration. Workbench does not call a paid model API to prepare, regenerate or transport the report. A target's model response still consumes its configured subscription allowance or provider usage. The handoff history distinguishes queued messages, native receipt and replies; a reply is not an acceptance verdict. Drafts use the saved summary/latest final reply and current workspace metadata, and test results remain explicitly unverified until edited. Records stay in the private local store.

</details>

## Development

```bash
npm run dev
```

The Vite development server proxies HTTP and WebSocket requests to the local gateway.

<details>
<summary>Validation commands and regression coverage</summary>

Validation:

```bash
npm run typecheck
npm run build:package
npm run smoke:cli
npm run smoke:links
npm run smoke:directories
npm run smoke:clipboard
npm run smoke:native
npm run smoke:questions
npm run smoke:graph
npm run smoke:claude
npm run smoke:handoffs
npm run smoke:handoffs:claude
```

The Handoff checks use fictional temporary profiles and cover exact reviewed delivery, duplicate requests, native reply correlation, recovery without replay, provider isolation, and native hold/refuse rules. Run the shared browser suite with `AGENT_WORKBENCH_BROWSER_CHECK=scripts/handoff-browser-check.mjs` for either Handoff smoke command. For an opt-in real Claude CLI check using an already installed local Ollama model, run `AGENT_WORKBENCH_TEST_CLAUDE_MODEL=<local-model> npm run smoke:handoffs:claude:local`. Its sessions, provider settings and data remain in temporary directories and are removed afterward.

The native smoke check uses a temporary mock Codex executable and temporary directories. It checks pagination, persistent board positions, Workbench names/icons/pins without native renames or agent startup, lazy attachment, native IDs and directories, PTY reuse, ANSI screen restoration, terminal query replies, durable new sessions, an independent project shell with resize and reattachment, summaries, and preservation of original directories and history.

For folder picker browser checks, set `AGENT_WORKBENCH_BROWSER_CHECK=scripts/directory-browser-check.mjs` when running `npm run smoke:native`, using the browser configuration below. These checks use fictional temporary directories and cover live matching, cached filtering, exact folder selection, relative paths, hidden folders, Home, IME composition, stale responses and error recovery. Creation requests are intercepted without starting extra agents.

`AGENT_WORKBENCH_BROWSER_CHECK=scripts/card-details-browser-check.mjs` with either native or Claude smoke tests checks default collapsed cards, independent bulk and individual controls, context menus, saved browser preferences, cross-tab updates, backend isolation, native timestamps, unchanged Graph dimensions, collapsed drag and session opening, expanded status controls, and unavailable browser storage. The checks use fictional profiles and verify that display toggles never write native data or start agents.

Set `AGENT_WORKBENCH_BROWSER_CHECK=scripts/session-name-browser-check.mjs` with either `npm run smoke:native` or `npm run smoke:claude` to verify editable creation names, Rename, reload and Board persistence, default/blank names, duplicate clicks, creation retry, name-save failure recovery, and preservation of existing native session titles and transcripts.

With the same browser configuration, `AGENT_WORKBENCH_BROWSER_CHECK=scripts/handoff-history-browser-check.mjs` checks forty fictional history entries, long titles, scrolling, selection, shorter windows and the single pending count with either native or Claude smoke tests. These display checks never save or send handoffs.

`AGENT_WORKBENCH_BROWSER_CHECK=scripts/terminal-composition-browser-check.mjs` with either `npm run smoke:native` or `npm run smoke:claude` checks synthetic dictation events, full-text accessibility keyboard payloads, both Option shortcut sequences, visible Chromium IME preedit and commits, ordinary keydown before composition starts, native-window focus without textarea blur, real browser-tab switches, immediate focus changes after dictation, delayed DOM updates, cancelled and interrupted compositions, whole-field replacement, rapid consecutive phrases, and repeated Chinese/English/punctuation edits without a reload. It also checks delayed completion replays, mixed key/text events, exact browser/native input counts, intentional repetition, normal typing, Shift+Enter, window-focus restoration, Shell IME isolation and focus ownership between Agent CLI, Shell and search. Mouse-drag selection followed by Backspace or Delete is checked with another browser IME edit without automatically restoring focus. Input tracing remains opt-in, bounded and excludes input text and credentials. No microphone or speech service is used in these tests; these checks do not replace validation with native desktop IMEs or a macOS dictation app.

`AGENT_WORKBENCH_BROWSER_CHECK=scripts/shell-browser-check.mjs` with either native or Claude smoke tests checks Shell's plain/wrapped/OSC web links, Cmd-click, themed preview, new-tab navigation and source focus. It also checks separate Shell/Agent CLI font sizes, saved percentages, zoom limits, reload and collapse/reopen, with the same shell PID and no agent restart. All commands run in a fictional temporary project's shell.

`npm run smoke:clipboard` checks the Codex PTY's clipboard-routing environment without changing its parent. With the browser configuration below, `AGENT_WORKBENCH_BROWSER_CHECK=scripts/clipboard-browser-check.mjs npm run smoke:native` checks actual paste after both native host-copy forwarding and OSC 52 writes, consecutive copies, Unicode, HTTP fallback, blocked-copy retry, background tabs, reloads and Shell. These checks use fictional sessions and never read the server's desktop clipboard.

For browser tag regressions, set `AGENT_WORKBENCH_BROWSER_CHECK=scripts/tags-browser-check.mjs` when running `npm run smoke:native`. Install `puppeteer-core` locally, or set `AGENT_WORKBENCH_PUPPETEER_MODULE` to its module path, and set `AGENT_WORKBENCH_CHROME_PATH` to a Chrome executable. The check exercises typing a new tag and saving directly, cross-session reuse, visible badges, rename/color edits, removal, failure/retry, reloads, filtering and global deletion against temporary data.

With the same browser configuration, `AGENT_WORKBENCH_BROWSER_CHECK=scripts/stacks-browser-check.mjs` checks Stack deletion from Graph and the editor, confirmation/cancellation, failure/retry, remaining/empty groups, reloads, and preservation of sessions, history, tags and Board positions.

`AGENT_WORKBENCH_BROWSER_CHECK=scripts/graph-drag-browser-check.mjs` with either native or Claude smoke tests checks both nodes crossing the original left/top origin, background panning, negative-coordinate edge rendering and clicks, Handoff controls, zoom, final-pointer persistence, refresh and Auto layout. It uses fictional temporary profiles and verifies that Graph interactions never start or modify native sessions.

`AGENT_WORKBENCH_BROWSER_CHECK=scripts/session-tabs-browser-check.mjs` checks new-tab navigation from all three session views using both context menus and three-dot buttons, keyboard activation, automatic session selection and terminal attachment, reloads, source-tab preservation and reuse of the same CLI process.

`AGENT_WORKBENCH_BROWSER_CHECK=scripts/navigation-browser-check.mjs` checks Back/Forward, Board column scroll/search/tag restoration and reloads, session history, Graph group selection, backend changes, and leaving a pending session-open request without starting a hidden CLI.

The Claude smoke check uses a mock CLI, temporary native transcripts and a separate store. With the browser configuration above, `AGENT_WORKBENCH_BROWSER_CHECK=scripts/claude-browser-check.mjs npm run smoke:claude` also checks the session list, reloads, new tabs, question jumps, multiline input, Prompt Copy/Insert, Shell, Board, Graph, tags, folder selection and confirmed deletion.

For an optional real CLI test, set `AGENT_WORKBENCH_TEST_CLAUDE_MODEL` to an already installed local Ollama model and run `npm run smoke:claude:local`. It creates and removes a separate Claude profile and fictional project; it does not use your saved conversations or provider credentials. Add `AGENT_WORKBENCH_TEST_CLAUDE_FULLSCREEN=1` to exercise fullscreen rendering, and `AGENT_WORKBENCH_BROWSER_CHECK=scripts/claude-real-browser-check.mjs` for real browser input/navigation checks.

Additional legacy backend checks are available through `npm run smoke`.

</details>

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
