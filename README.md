<h1 align="center">
  <img src="docs/assets/agent-workbench-banner.webp" alt="Agent Workbench" width="100%" />
</h1>

Agent Workbench (AW) is a browser workspace for Codex CLI, Claude Code and OpenCode sessions on your development machine. Resume conversations in their original folders, compare live terminals, discuss a problem in Mix and review public GitHub pull requests alongside a session.

[Quick start](#install-and-run) · [User workflows](docs/product.md) · [Architecture](docs/architecture.md) · [Backup and recovery](docs/data_model.md) · [All documentation](#documentation)

## Why Agent Workbench

Coding agents often run directly on a development machine or a test server, where the terminal is the most practical way to work. As sessions and tasks accumulate, it becomes harder to find the right conversation, see what is in progress, and keep track of related work.

Desktop tools can also tie a workflow to a particular operating system or local setup. A browser-based interface lets you access the workspace across operating systems and devices, without depending on a specific desktop app or terminal. The coding agents and test tools still run in the environment where they are installed.

On desktop, hover over or click **Views** beside **Projects** to open **Settings**, **Graph**, **Board**, **Note Board** or **PR**. On mobile, use the bottom bar.

Use **Projects** to find conversations across agents, **Activity** to see who needs input, **Board** to track progress and **Graph** to connect related tasks. Open a Shell to test in the same environment. Sessions in one checkout share file changes. Choose separate working directories or Git worktrees when you need independent edits.

## Interface previews

### Home

A sample Agent CLI session with an independent Shell pane.

<details>
<summary>Shell splits and tabs</summary>

Open **Shell** in a session. Choose **Split down** or **Split right** to run another terminal alongside the first, or **+** for a separate tab. The new terminal starts in the selected Shell’s current directory when available, falling back to the session directory. Each terminal has its own process and input. Phones and narrow panels show tabs when the split cannot fit.

- Drag a divider to resize the two adjacent areas. Double-click it to restore an equal split. With the divider focused, use the arrow keys to resize or Enter to reset.
- Double-click a name to rename a terminal. Double-click the header background to maximize or restore a pane.
- **Run in Shell** selects the last terminal you focused in this browser tab. Check the name and directory or choose another terminal before running. A busy terminal never redirects your command to a different one.
- Collapse **Shell** to leave tasks running. **×** ends that terminal for everyone viewing the session. Workbench asks before closing a busy terminal or discarding unfinished input.
- Layouts and names stay with the running session host across page reloads and managed gateway restarts. A full shutdown ends all terminals and clears their layouts.

</details>

<details>
<summary>Select and run commands in Shell</summary>

Use **Select commands** in Agent CLI to draw a green rectangle around commands. Releasing the mouse opens an editable **Run in Shell** preview; confirming opens Shell and executes the block in order. Ordinary text dragging keeps the CLI's native selection and copy behavior, and browser-owned text selections copy on release. There is no extra Copy button or disappearing floating action. The preview shows the actual destination directory; busy shells, unfinished input and destinations changed since review are blocked. If the selected source changes while drawing, AW asks you to select again. Previewing or cancelling does not execute anything or start a Shell. Command transfers use the local gateway without model calls.

Run becomes available when Shell is at an empty prompt. Clearing a draft with Ctrl+U or Backspace restores readiness without submitting it; running programs and remaining multiline input still block delivery. The preview explains the blocking condition; click **Recheck Shell** after returning Shell to its prompt.

Hover **Select commands** to open a saved-command library beneath the button, with the same style as Prompts and Skills. Clicking the toolbar button still starts rectangle selection. Each saved command has a name/alias and multiline command text; list entries show one name line and one truncated command line. Hover an entry to read the full command beside the library. **New command**, **Edit** and confirmed **Del** manage these private shortcuts independently of AI Prompts and Skills. The list scrolls within the available window height, and keyword search uses already-loaded text without extra requests.

Clicking an entry opens the existing **Run in Shell** confirmation, showing the actual destination and editable command text. Confirming sends it and expands the independent Shell; cancelling does not start a Shell or execute anything. Edits in this one-time review do not change the saved shortcut. Execution retains the existing busy-shell, unfinished-input, changed-destination and duplicate-request checks, and never calls a model or sends text to Agent CLI.

Prompts and saved commands each support **Pin to top**. In Prompts, the small pin sits between the Send with Enter checkbox and the temporary-content triangle. In Commands it sits beside the name. Pinned items appear first, keeping their original order within that group; unpinning restores their original position. Pin state is saved privately in Workbench, survives reloads and stays independent between the two libraries. Pinning does not insert, submit or execute text.

</details>

![Agent CLI and Shell with fictional test content](docs/assets/home-preview.png)

### Study

Use **Study → Docs → Save last answer** to keep a plan beside the session that produced it. Read it section by section, check off steps or select a passage and send a question back to the same CLI.

Open **Study → Learn** in a session, choose **Quick**, and ask “What is an AI agent?” Click **Teach me** to follow a three-step whiteboard lesson and try the quiz.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/learn-agent.webp">
  <img src="docs/assets/learn-agent.gif" alt="A live Codex session shows how an AI agent checks calendars and asks for approval before booking a meeting.">
</picture>

This 20-second preview skips the wait for generation. [Watch the full 48-second recording][learn-video] with English narration starting at 0:23.

[learn-video]: https://cdn.jsdelivr.net/gh/reidliu41/agent-workbench@v0.3.9/docs/assets/learn-agent.mp4

### Board

Sample sessions organized into To do, Doing and Done, with reusable tags and Stack membership.

![Three-column Board with fictional test sessions](docs/assets/board-preview.png)

### Graph

A sample Stack showing ordered steps and branching dependencies between sessions.

![Session dependency Graph with fictional test steps](docs/assets/graph-preview.png)

### Mobile

Connect to your Workbench, browse sessions, choose a working folder, and use Agent CLI from your phone.

<p align="center">
  <img src="docs/assets/mobile-login.webp" alt="Connect to Agent Workbench" width="23%" />
  <img src="docs/assets/mobile-sessions.webp" alt="Browse saved sessions" width="23%" />
  <img src="docs/assets/mobile-new-session.webp" alt="Choose a folder for a new session" width="23%" />
  <img src="docs/assets/mobile-agent-cli.webp" alt="Use Agent CLI with touch controls" width="23%" />
</p>

## Requirements

- Node.js 20.19 or newer, npm, and git.
- Install the agents you want to use. AW supports Codex CLI with `app-server` session APIs, Claude Code and OpenCode v2. Mix uses Codex CLI and Claude Code members.
- Authenticate the selected CLI or configure its supported local model provider before starting a session.
- Native transcript disclosure requires a Codex version supporting `tui.fullscreen_transcript` and `tui.collapse_turn_details` (verified with 0.174.0).
- Linux with a systemd user manager is required for the managed service and the optional HTTPS and private mobile gateways. The foreground server runs without systemd.

## Install and run

```bash
npm install -g @agent-workbench/cli
aw serve
```

Open the private link printed by the foreground server. A fresh setup listens on `127.0.0.1:3030`. Keep the terminal open while using AW.

For a background service on Linux, use this alternative after installation. Choose one startup mode per address and port.

```bash
aw start
aw url
```

`aw` and `agent-workbench` run the same packaged CLI. Anyone with the link and network access can operate terminals on the host. See [connection options and access controls](docs/security.md) before enabling remote access.

<details>
<summary>Tab completion for Bash, Zsh, Fish and PowerShell</summary>

Run the line for your current shell. In Zsh, initialize completion with `autoload -Uz compinit && compinit` first if needed.

| Shell | Enable for this session |
| --- | --- |
| Bash | `source <(aw completion bash)` |
| Zsh | `source <(aw completion zsh)` |
| Fish | `aw completion fish \| source` |
| PowerShell | `aw completion powershell \| Out-String \| Invoke-Expression` |

Type `aw mob` and press Tab, or try `aw mobile on --duration ` followed by Tab. Both `aw` and `agent-workbench` use the same suggestions. Tab works locally without starting AW or contacting the gateway.

To keep completions across sessions, save the generated script and source it from your shell profile. Regenerate it after CLI updates. In Fish, you can save it directly to `~/.config/fish/completions/aw.fish` for automatic loading.

</details>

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

**Keep sessions running.** Use `aw restart` to load the updated HTTP routes and handlers for new WebSocket connections. Workbench checks the replacement before switching over. Existing connections stay open, and the session host retains the same CLI and Shell processes, terminal buffers, working directories, drafts, pending approvals and Mix jobs. The service PID normally stays the same. Refresh a browser tab to load a new frontend. If the replacement cannot start, the existing gateway stays available.

**First upgrade from an older service.** A running legacy service cannot transfer its terminals. When you can interrupt its work, run `aw restart --cold` once to install the session host. The default restart refuses to stop an older service automatically.

**Full shutdown.** `aw stop`, `aw restart --cold`, restarting the systemd unit directly and rebooting the computer end running terminals. Use a cold restart to replace the session host itself, including its in-memory terminal and agent implementations, or to change Node versions. Foreground `aw serve` is independent of these managed-service commands.

`aw status` hides the token. `aw url` prints private sign-in links. Workbench clears the token from the address bar on startup and remembers the login in that browser after a successful request. Reloading or opening a session in a new tab on the same origin reuses that login. A copied session address alone cannot sign another browser in. Use the private link on a new device.

Service credentials remain in `~/.agent-workbench/gateway-service.env` with owner-only permissions. Service management refuses to overwrite unrelated units or follow configuration-file symlinks.

For a foreground server on a different local port, run the following command.

```bash
aw serve --host 127.0.0.1 --port 3031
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

For access from a different device, see [connection options](docs/security.md#choose-how-to-connect). On a trusted network with appropriate access controls, the following command exposes HTTP on all IPv4 interfaces.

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
<summary>Phone access and home screen installation</summary>

Open an address reachable from your phone. A loopback link points to the device you open it on. Use the LAN HTTPS or private mobile gateway options below for a host listening only on loopback. The phone layout opens at `/mobile/`. If the installed app has separate storage, paste the private AW link or token into **Connect**. Keep the link private.

- Tap a session to open Agent CLI. **Tools** opens prompts, skills, commands, zoom and the question index. Switch between **Shell** and **Agent CLI** without splitting the screen.
- From a full-screen panel such as Checks, tap **‹ Agent CLI** or use the browser's Back button to return to the same session. Tap **‹ Sessions** to return to the list.
- Tap the picture icon next to **Esc** in Agent CLI to choose one or more screenshots or photos. For a new photo, use **Tools → Take photo** on phones with camera support. Each image can be up to 12 MB. AW saves the originals on the Workbench machine and inserts their references into your draft. Add your question and tap **Enter** when ready.
- Use **← ↑ ↓ →** under Agent CLI or Shell to navigate a terminal menu without opening the phone keyboard. Check the highlighted option, then tap **Enter** to confirm or **Esc** to cancel. Workbench never selects a trust decision for you.
- Use the bottom bar for Sessions, Board, Graph and Settings. Swipe to browse Board columns. To move a card, drag its six-dot grip or press and hold the card, then drag. Hold near either screen edge to scroll to another column. You can also change the status on an expanded card.
- Drag down inside the terminal to read older output. When a computer and phone share a terminal, the computer controls its dimensions. Swipe sideways to see wider lines. Dragging past the top or bottom of the shared screen scrolls through history. Local scrollback stays on the phone. In a fullscreen CLI such as Codex, scrolling can change the view on both devices.

For PWA installation and offline connection notices, use a trusted HTTPS address. A plain HTTP LAN address still opens the mobile layout. The app needs a live connection to work with sessions. Its service worker is scoped to `/mobile/` and does not store terminal output or session data.

</details>

<details>
<summary>Trusted HTTPS on a local network (optional, Linux)</summary>

Use this for browser features such as Voice Approval when opening AW from another computer on the same private LAN. It requires OpenSSL 1.1.1 or newer and the managed gateway from `aw start` reachable on loopback. The gateway can stay bound to loopback. No Tailscale setup or public domain is required.

```bash
aw https on
aw https status
aw https url
aw https off
```

1. Run `aw https on`. It starts a separate user service on one private IPv4 address and port 3032. If there are several interfaces, specify the LAN address with `aw https on --address <ip> --port 3032`. No firewall rules are changed.
2. On first use, transfer only the displayed **aw-root-ca.crt** to your client over a trusted connection such as SSH. Run `aw https cert` to see the path and SHA-256 fingerprint again, or `aw https cert --out ~/aw-root-ca.crt` to create a public copy. It refuses to overwrite a file.
3. On the client, run `openssl x509 -in aw-root-ca.crt -noout -fingerprint -sha256` and compare with the fingerprint on the server before trusting the certificate. On macOS, import it in Keychain Access, open the certificate and [set its SSL trust](https://support.apple.com/guide/keychain-access/change-the-trust-settings-of-a-certificate-kyca11871/mac). Trust only a server you control. Keep the private key under `~/.local/state/aw-https/` on the server.
4. Open the **private** link from `aw https url`. It includes your existing AW token. Confirm there is no certificate warning. Browser permissions and site settings apply separately to this address.

Use `aw https off` to disconnect HTTPS clients only. This leaves the original HTTP listener, sessions, `aw mobile` and your local CA intact. The service is off by default and does not enable startup at login. If the LAN IP changes, turn HTTPS off and on again. The service issues a fresh IP certificate on each start and renews it automatically under the same CA. Remove the CA from client trust stores when retiring the server.

</details>

<details>
<summary>Private phone access away from the LAN (optional, Linux)</summary>

Use the same Tailscale account on the phone and the computer. Keep the computer online with its systemd user manager running. Start the managed Workbench with `aw start` if needed. The default loopback binding works.

```bash
aw mobile on
aw mobile status
aw mobile url
```

Only building a new gateway needs Go. AW uses Go 1.27.5 or newer from your PATH when available. Otherwise, on Linux x64 and arm64, AW uses curl and tar to set up a temporary [official Go toolchain](https://go.dev/dl/) after verifying its SHA-256 checksum. If automatic setup fails, [install Go manually](https://go.dev/doc/install) and retry. Normal AW use, local phone access and an existing gateway all work without Go.

The first build uses the packaged Go source and downloads pinned modules. Allow several minutes and around 2 GB of temporary disk space. AW keeps the executable under `~/.local/opt/aw-tailscale` and removes the temporary compiler and build cache. Your system Go installation and PATH stay unchanged.

1. Follow the sign-in link from `aw mobile on` to authorize the device. Keep the link private. If requested, enable MagicDNS and HTTPS certificates in [DNS settings](https://login.tailscale.com/admin/dns). Issuing a certificate makes the full device DNS name public in [certificate transparency logs](https://tailscale.com/docs/how-to/set-up-https-certificates).
2. Run `aw mobile status` to check readiness. Open the full HTTPS address from `aw mobile url` on your connected phone. When offline, the command warns on stderr and prints the last known address if available.
3. On the AW login page, paste the private link from `aw url` into **Connect**. Only enter it in a trusted browser on your own device. The mobile URL itself never includes this token.

| Command | Effect |
| --- | --- |
| `aw mobile install` | Optional. Build the gateway without starting it. A working installation is reused. |
| `aw mobile login` | Optional. Authorize the device in the foreground without opening a new listener. A running gateway reuses its current sign-in flow. Older standalone gateways use `aw mobile on` for sign-in. |
| `aw mobile on --duration 2h` | Set a one-time stop using the systemd user timer. The countdown starts immediately, including any sign-in time. Use `off` before changing an existing timer. |
| `aw mobile off` | Stop the private gateway and disable its login-time startup. The AW service and agent processes keep running. |
| `aw mobile uninstall` | Confirm removal of the gateway and its service. Retain the local device identity for reinstallation. |
| `aw mobile uninstall --purge` | Also delete the local gateway credentials, certificates and saved address. Remove the device in the [admin console](https://login.tailscale.com/admin/machines) to revoke its registration. |

The gateway accepts untagged devices belonging to the same account. It forwards the entire AW site, including terminal WebSockets, over private HTTPS using [tsnet](https://tailscale.com/docs/features/tsnet). It leaves the existing LAN listener unchanged. Keep the private state under `~/.local/state/aw-tailscale` out of shared folders. Enable access before leaving the computer if this is your only way back in.

Existing standalone gateways on loopback port 3031 are reused. To rebuild after a dependency update or migrate to a different port, run `aw mobile uninstall` without `--purge`, then `aw mobile on`. Updating the npm package alone leaves the installed gateway binary in place.

</details>

<details>
<summary>Mix · discuss a project with multiple CLI agents</summary>

Choose **Mix → +**, pick a folder and press **Next**. Give each member a unique name and an optional role, such as `Reviewer` or `Tester`. A group can have one to eight members, including several using the same CLI. **Members → Manage** lets you change the team between rounds.

- Choose a **Connection** for each member. **Auto** uses the AW proxy when available. **Proxy** requires a configured proxy. **Direct** clears proxy variables for that member. Run `aw restart` from the intended shell to refresh proxy settings for future launches. Existing processes retain their environment.
- For Codex CLI, choose a **Codex model** from the local CLI cache or enter a model ID. The list may be incomplete and access depends on your CLI account. A blank field leaves model selection to Codex.
- Claude Code uses its own provider and model configuration. The connection choice controls proxy use.
- Type `/model` or `@Reviewer /model` between turns to change a Codex member’s model. For a Claude Code member, the command opens model status. **CLI default** clears the override. Save changes to apply them on the next turn in the same session. Type `/status` or open **Members → Status** to compare the selection with the last model reported by each CLI. Both commands stay local to Workbench.
- Tick **Save as default** next to a member's connection before creating the group or saving changes. New members inherit the saved connection and, for Codex, the optional model choice. Existing members keep their own settings.
- Send a topic to hear from everyone in order. Each member can see earlier answers. Type `@Reviewer` to ask one person, mention several names, or use `@all`. Mentions select speakers. The conversation is shared, including with members added later.
- **Reply** quotes a message. **+ Task** assigns a question to one member. Track it as **To do**, **Doing** or **Done**. Changing status alone does not start another turn.
- **Let them talk** invites another round. Members can request a follow-up by mentioning a teammate. The default limit is four automatic replies per topic. Adjust the limit or disable follow-ups in **Manage**.
- **Pause** lets the current answer finish and holds the queue. **Continue** resumes it. **Stop** interrupts the current member and clears queued replies. After a cold restart, interrupted work waits for your decision.

Mix uses the installed Codex CLI and Claude Code in discussion mode. Each member starts a separate native session on its first turn and resumes it on later turns. Members can inspect the project. Assignments are for analysis and discussion only. By default each CLI uses its own model, provider and authentication. Workbench does not contact a model API directly or require a subscription. Any usage charges depend on the CLI configuration available to the gateway. Opening a group or refreshing the page never sends a model prompt.

Group history and tasks stay in a private local database beside the Workbench store. Existing discussion events are imported on first open. Deleting a group removes its Workbench conversation and tasks while retaining native CLI histories and older transcript files.

</details>

<details>
<summary>OpenCode v2 native sessions and themed agent picker</summary>

The Agent picker uses the Workbench theme. Hover to open, keep the pointer inside to choose, and move away to collapse; hovering preserves your current input focus. Click, touch, Arrow keys, Home/End, Enter and Escape remain available. It offers Codex CLI, Claude Code, OpenCode and Mix. Gemini, Qwen and GitHub Copilot entries are temporarily hidden; their existing integrations and saved data remain intact.

Settings uses the same visible-agent list for backend commands, health and diagnostic warnings. Hidden legacy terminal defaults and the generic fallback are omitted. Node, Git, storage and server diagnostics remain visible, as do missing-installation warnings for the supported agents.

OpenCode discovers saved top-level sessions across projects from the native SQLite metadata index, including sessions created outside Workbench. Discovery is read-only and cached using database and WAL changes: it does not launch OpenCode, scan complete transcripts or contact a model. Select a session to run the original `opencode -s <id>` in its original directory. New sessions receive a stable `ses_…` ID before launch; OpenCode persists the conversation when its native UI creates it. Only the selected session gets a PTY, and tabs share the same process. Stop exits that managed CLI process while OpenCode retains responsibility for its own background service and other sessions.

Board, Graph, names, pins, icons, tags, summaries, favorite folders, new tabs, Prompts, saved Shell commands and the independent Shell work with OpenCode sessions. Working indicators reuse the existing output-driven, coalesced subscription and read only the native session's busy/idle timestamps. The question list reads only the selected session's user text; jumps are available when that question is in retained terminal scrollback. OpenCode's native scrolling and history controls stay available. Handoff delivery remains limited to Codex and Claude Code.

Personal OpenCode Skills use `~/.config/opencode/skills/<name>/SKILL.md`, respecting `XDG_CONFIG_HOME` and `OPENCODE_CONFIG_DIR`. The same create/edit/delete checks and confirmations apply. When Capture is enabled, AW also manages its bundled `aw-capture` definition in the personal profile. Session deletion requires confirmation and delegates to `opencode session delete <id>`, verifies removal and cleans Workbench metadata while preserving project directories and unrelated sessions. Native titles are never overwritten by Workbench aliases.

The executable respects `OPENCODE_CLI_COMMAND`; the native database defaults to `$XDG_DATA_HOME/opencode/opencode.db` or `~/.local/share/opencode/opencode.db`, with `OPENCODE_DB` respected. OpenCode v2 is the tested target; basic metadata discovery also recognizes the older `session` table. No CLI install, upgrade, login change, auto-approval flag or extra provider API is added. Existing OpenCode authentication, providers, permissions and commands stay native.

</details>

<details>
<summary>Activity · follow work across agents</summary>

Open the **bell** beside the Workbench name to see activity across Codex CLI, Claude Code, OpenCode and Mix. On a phone, the bell is also available in the session header. Select an entry to open its session or focus an existing split pane.

- **Needs you** lists approval requests and input prompts. They stay visible until the session moves on. Opening an entry or marking history as read never answers a prompt.
- **Working** shows live turns. **Finished** requires a completion signal. **Failed** includes reported errors and unexpected nonzero CLI exits. Available signals vary by CLI and version. An idle indicator alone does not count as success.
- A green dot pulses on the bell while a session is working. Hover to see how many are active. The number counts pending items and unread results. **Mark all read** affects results only. Muting a session silences both bell indicators without changing its CLI or approval settings.

The gateway tracks sessions running through Workbench. After the Codex session list loads, it also follows listed conversations resumed in another terminal on the same host, including over SSH, when Codex provides its local turn index. A single file watcher reads status metadata from that index in read-only mode. It never reads chat text or starts a CLI. Decisions in external terminals still need to be handled there. Workbench terminals take priority for approval and input prompts.

Activity reuses the existing connection and sends the list only while the panel is open. The last 100 results, read state and mute preferences are shared across devices on that gateway. The private file beside the store (`store.json.activity.json` by default) contains session titles, IDs, timestamps and status metadata. Live work and pending decisions are never saved there. On startup, the external Codex check looks for active turns among the 64 most recent turn records. Subsequent updates follow new and active turns without a duration limit.

</details>

<details>
<summary>Projects · browse sessions across agents</summary>

Choose **Projects** beside **Sessions** to group Codex CLI, Claude Code, OpenCode and Mix sessions by their full working directory. Separate checkouts and subdirectories stay distinct, even when they have the same folder name. Workbench keeps each conversation with its original agent.

- Use **All agents** or filter by one agent. Search matches folders, session titles, IDs and available previews. The current agent refreshes automatically. Use **Refresh projects** to update all agents in the filter or **Retry** if one catalog is unavailable.
- Click a folder to expand it. The badge shows the matching session count. The green dot counts working CLI sessions, and **!** marks the current Codex approval popup. Pin a folder to keep it above the most recently updated projects. Project pins are stored privately on the Workbench machine.
- Click **+** on a folder to create a session there. Choose an agent when viewing all agents. You can still change the prefilled folder, connection and Board column before creation.
- On desktop, drag a session into the workspace or use **Open to the right** to compare sessions across agents. Each pane keeps its own terminal. Board and Graph follow the active agent.

Opening Projects reads local session listings on demand. Browsing folders never resumes conversations or sends prompts. Large groups show 50 rows at a time, and search covers the full catalog.

</details>

<details>
<summary>Note Board · track personal tasks and progress</summary>

Open **Views → Note Board** on desktop or **Notes** on mobile. Choose **+ Note** to start with a title. You can use this board without opening any agent session.

- Start with **To do**, **Doing** and **Done**. Add columns with **+ Column**. Use **•••** to rename a column, set its color or decide whether its notes count as done. Empty a column before deleting it.
- Click **Layout** to switch between side-by-side columns and a vertical stack. Each section scrolls independently. This browser remembers the layout.
- Click a card to expand it in place. Click its heading again to collapse it. New and updated notes appear first in their column, below any pinned notes. Use the pin beside a title to pin or unpin it.
- Drag cards or column headers to reorder them. On touchscreens, drag the dotted grip. You can also change a card's column under **Edit note**.
- Combine workflow and priority. For example, put a **High** priority note in **Doing** and give it a due date. Filter by priority or search by title.
- Write Markdown, check off individual steps and record dated **Updates**. Use **+ Link session** to add context from one or more conversations. Linking saves the agent, session ID and display name. Only opening the link resumes a session. Removing a link or deleting a note leaves session history intact.
- Choose a conversation from the link count on a card or from **Sessions** in the expanded note. The session opens in a resizable pane on the right, or full-screen on a phone. Close the pane to return to the board and keep the session running.

Everyone with access to this Workbench store sees the same Note Board. Use **Refresh notes** to see changes from another device. **Settings → Backup** includes the board. The original **Board** organizes agent sessions, and **Study → Notes** keeps a separate list of Markdown notes for each session.

</details>

<details>
<summary>PR · browse public GitHub pull requests and link sessions</summary>

Open **PR → + Repo** and enter a public GitHub repository or its URL. A fresh browser starts with up to 100 of the newest open PRs. Linking a session keeps its working directory and leaves the checked-out branch unchanged. Each title has a state icon and a byline with the PR number, author and event time. Green means open, purple means merged, and red means closed without merging. Hover over the time for the exact local timestamp. Workbench automatically fills in missing dates and authors when loading an older repository page.

- Drag the dotted handle on a filter to rearrange the row. You can also focus the handle and use the left and right arrow keys. This browser remembers the layout, PR state and sort order across repositories. **Labels** applies the selected repository's labels on GitHub before pagination. Use **Load more** for the next page. The search box searches saved titles and numbers locally. Use the refresh button to check the list for new PRs.
- Click the tag icon beside a PR and choose **+ New tag** to name a tag and pick from 20 icons. New libraries start empty. Previously starred PRs keep their marks under **Saved**. Apply multiple tags, hover over an icon to see their names, or use the pencil to edit or delete a tag across repositories.
- **Own Tags** filters all cached PRs in the selected state and repository, including those outside the first page. Choose **Tagged** in the state menu to see tagged PRs across all states. Multiple selections match any selected tag. **Clear** removes the tag filter. Personal tags stay on the Workbench machine and never change GitHub labels or review decisions.
- Review badges load automatically alongside the list and **Find PR** results. Titles appear first while up to three anonymous GitHub searches check the whole page for **Approved**, **Changes requested** and **Review required**. A missing badge means the status is unknown. Workbench reuses saved results until a PR changes or you refresh the list. Local searches, history, tags and linked sessions use the cache.
- Use **Find PR** to look up an existing pull request by URL, `owner/repo#123` or number in the selected repository. This shows a single matching row, even for a PR outside the loaded pages. Click the row to open the description. Drag the divider to resize the two panes or double-click it to reset. Close the detail pane to restore the full list. Small screens show one pane at a time.
- Use **−** and **+** to resize PR text from 80% to 200%. This browser remembers the setting for both the PR workspace and linked PRs beside a session. Terminal and Shell zoom stay independent.
- **Files**, **Comments**, **Commits** and **CI** load when selected. In **Files**, expand a file and choose **Unified** or **Split** to compare lines without another request. Large sections have their own **Load more** button.
- Use **Link existing** or **… → Link PR** on a session. Open its PR badge to read alongside the terminal. Select the session name to open it, or use **×** to unlink it and keep the conversation.
- **+ New session** lets you select an agent, a working folder and an optional prompt. Check the prompt before choosing **Create and send**. If Workbench cannot verify an empty CLI input, check the terminal and insert the draft manually. Linking alone never sends a prompt.
- On desktop, open a linked session or choose **+ New session** with the default opening options. The PR list stays on the left, details stay in the middle and the interactive session opens on the right. You can expand or collapse the Sessions sidebar independently. Drag either divider to resize. Closing the session pane or switching PRs keeps the session running and linked.
- Browsing uses anonymous, read-only GitHub requests from the gateway. GitHub may include extra fields in search and lookup responses. Workbench discards the body until you open the PR. Reopening shows saved details first and checks for changes. Tabs reuse loaded results. There is no background polling.
- Workbench prioritizes titles when GitHub's search quota runs low. If GitHub reports a reset time, the list keeps cached data visible and shows when it will retry. Workbench retries once after the reset while the same list is visible. Changing filters or leaving the PR workspace cancels the retry.
- The SQLite file beside the store (`store.json.pr.sqlite` by default) holds cached PR data, viewing history, tags, label selections, links and review drafts. These are shared by clients of the same gateway and included in private backups.

### Draft a review from a session

Once you have discussed a specific public PR, say **“Add this to Review”** in the session. The bundled skill can use the PR URL or `owner/repo#123` from your discussion. The first successful save links the PR to the session and opens the local draft in **Dev → Review**. You can keep several PRs linked. If the target is unclear, specify the PR once.

**Keep the wording you agreed on.** Click **Save original** to save a recommended comment from recent replies. AW looks for a labelled Markdown quote or text block. When one reply contains several comments, you choose which to save. To keep any passage exactly as selected, highlight it in the terminal and click **Save as is**. Both actions skip the model and writing preferences. They leave existing edits intact. An old revision stays **Outdated**. Text without a location stays a local draft until you choose the file and line in **Edit**. You can copy the text immediately.

The skill can do this in one step with `aw review save --pr owner/repo#123 --original`. With one linked PR, `aw review save --original` is enough. Use `aw review list --pr owner/repo#123 --discussion` to see detected comments. Pass `--original <key>` to select one.

`aw review list --pr owner/repo#123` shows the head revision and drafts without linking the session. A missing overview is fetched with an anonymous read. Add `--refresh` to recheck a changed revision. `aw review save --pr owner/repo#123 --sha <reviewed-head>` reads a single JSON draft from stdin. It cannot submit a review.

**Set your writing preferences.** In **Dev → Review**, choose a saved **Prompt** and use **Preview** to read it. This browser remembers the choice for new panels, including when you select terminal text and click **Review**. **Additional instructions** apply to drafts and refinements while this panel stays open. They take precedence over the template. **Refine → Custom** takes priority for a single edit. Choose **Default · English** to clear the saved choice. If you delete the selected prompt, pick another or return to the default before generating.

1. Select a passage in a native session and click **Review** to generate a draft, or open **Dev → Review → From discussion**. With default preferences, **From discussion** first checks for a recommended comment in the latest reply. If none is detected, it drafts one. AW uses the linked public PR. If needed, confirm a suggested PR, paste its URL or enter `owner/repo#123`. Choose the target when multiple PRs are linked.
2. Work on one finding at a time. **Discuss** sends the finding to the same terminal. Use **Refine → Use original** to keep the agreed text as a new version, **Refine → From discussion** to rewrite it, or **Edit** to make your own changes. Each saved edit returns the card to **Draft**. The latest version opens first. Expand an older version below it to compare, copy or restore it in the editor. The latest 20 versions stay on the Workbench machine.
3. For a manual comment, click a line number in **PR → Files**, or use **+ Manual** and paste a location such as `src/queue.ts:13-14`. Select **Before −** for removed lines. Save with **Ctrl/⌘ + Enter**. All sessions linked to that PR share saved cards.
4. **Copy & Open GitHub** copies the comment and checks the latest revision before jumping to the diff. On GitHub, click the line's **+**, paste and add the comment. Back in AW, click **Mark added** or **Added & next**. This is a local checklist. AW cannot see what you pasted. If pop-ups are blocked, use **Files ↗**. A changed revision requires checking the new location and saving again.

This default workflow needs no GitHub connection in AW. Posting on the GitHub website requires signing in there. Drafting from discussion uses the existing session and may consume its normal quota. Supported sessions can answer separately. Other sessions receive an explicit request to save locally using the bundled `aw-review` skill. Manual edits use neither.

**Optional batch submission.** From HTTPS or localhost, enable **Settings → PR reviews → GitHub submission** and connect a trusted GitHub OAuth app with device flow enabled. Use its public client ID in Settings or configure `AGENT_WORKBENCH_GITHUB_CLIENT_ID` on the gateway. Never enter an app secret. The `public_repo` grant allows writes beyond reviews. Mark comments **Ready**, then choose **Review & submit**. Check the account, selected comments, action and summary before confirming. **Save GitHub drafts** creates a pending review. **Comment**, **Approve PR** and **Request changes** publish a review. If delivery is uncertain, check GitHub before retrying.

</details>

<details>
<summary>Codex CLI and Claude Code sessions</summary>

`CODEX_CLI_COMMAND` can select a specific Codex executable. Workbench uses the same executable for session discovery and terminal resume.

`CLAUDE_CODE_COMMAND` selects the Claude Code executable, and `CLAUDE_CONFIG_DIR` selects its native profile. Selecting Claude Code discovers conversations across its native project directories without launching agents. Opening a conversation resumes its original ID in its original working directory; creating one starts Claude with a stable new ID in the folder you choose. Configure the provider and model in Claude Code. Workbench leaves the native settings in effect for new and resumed sessions.

Claude sessions support the Board, Stacks, dependencies, tags, Workbench names/icons/pins, summaries, new tabs, reusable Prompts, and an independent Shell. Native slash commands, tool disclosures and permissions stay inside Claude Code. Question navigation supports its classic and fullscreen transcript viewers; Shift+Enter inserts a newline. Delete requires confirmation and removes the selected native transcript and recorded subagent history while preserving the project directory and other conversations.

Hover over Questions to open the session's question index. It stays open while the pointer is over the list or a full-question preview, and collapses after leaving. Keyboard and touch controls remain available. If you click to open the desktop list and reload while it is open, the list returns at the same position with the same question selected. Hover previews are temporary.

On desktop, drag the thin scrollbar at the right of each session or click the track to page through history. Hover to see your position. Standard terminal scrollback shows the remaining row count. Fullscreen Codex uses the pinned question and reply lengths to estimate progress (`≈`). If the question is ambiguous or the index is unavailable, the percentage stays hidden.

On desktop, click the triangle on the sidebar divider to hide the sidebar. Click it again at the left edge to restore it. The browser remembers this choice across views and reloads.

Reloading a session in the same tab restores the open **Shell**, **Learn**, **Notes**, **Docs** or linked PR panel in each pane. Collapsed panels stay closed. Mix also remembers whether you were viewing the discussion or its notes.

**Compare sessions on desktop.** Open a session, then drag another sidebar card onto the workspace or choose **Open to the right** from its menu. Repeat to add equal-width panes. Click a pane to select it. A normal sidebar click replaces the selected pane or focuses the session if it is already open. Use **×** beside a pane’s menu to close just that view. The CLI keeps running. Reloading the same tab restores the layout, and sharing the link opens only the selected session.

Sidebar and Board cards start collapsed to their titles. The compact button beside Refresh in the sidebar and the one before Tags on the Board independently expand or collapse all cards. Use **Expand card / Collapse card** in a card's three-dot or right-click menu for individual exceptions. Preferences stay in the current browser, separately for each view and CLI. Expanded Board cards and Graph nodes show the native session's last update time in the same local format as the sidebar; hover the time for its full date and timezone.

Use **Pin / Unpin** in a session card's three-dot or right-click menu in either Sessions or Board. A pinned session appears at the top of the sidebar and at the top of its current Board column, with a pin marker. The two views share this private Workbench preference and retain it after reload. Pinning does not change the Board column, its saved card order, or the native CLI session; unpinning restores the normal order.

In the sidebar, open **… → Move on Board** and choose **To do**, **Doing** or **Done** without leaving the current session. The highlighted column is the current one. Moving to Done follows the same handoff settings as dragging the card on Board.

When Codex, Claude Code or OpenCode is working, its icon pulses in the sidebar and in the open Board or Graph. Hover over the icon for **AI working**. Board uses the card icon. Graph shows it beside the step number. Leaving either view removes its activity indicators. Returning shows the current state. All three surfaces share one metadata-only connection, without extra polling, terminal streams or animation timers. Idle open CLIs remain static, and native approval prompts, completed turns and exited processes stop the pulse. This reflects the native live working indicator in CLI processes opened through Workbench, including sessions running in the background. For listed Codex conversations resumed outside Workbench, the same indicators can also use the local turn index described under Activity. Workbench uses each Codex terminal’s native activity signals when available, so opening Status or reading earlier messages keeps the indicator in sync. Older Codex versions and Claude Code use the visible working line. OpenCode uses native busy and idle timestamps when available. Only state changes trigger updates. Activity never scans conversation text, polls processes or calls a model. Custom icons are preserved. Reduced-motion preferences show a static marker.

</details>

<details>
<summary>Codex command approvals · Popup only and Voice Approval</summary>

**Popup only** is on by default and needs no microphone or speech support. The **Codex approvals** panel stays in the lower right across sessions. It shows the pending count and lists requests in arrival order. Four compact rows fit on a full-size screen. Scroll for more. Each row previews one line of the command. A ↵ marks a line break and an ellipsis indicates hidden text. Click the preview or session name to check the full command, working directory and reason. You can handle any row first. The panel closes when the last row clears.

Change the default in **Settings → Codex approvals**, or use **•••** on a session in Sessions, Board, Graph or a split pane. Each session can use one mode or have alerts switched off. Individual choices take precedence in this browser. **Turn off all** clears the exceptions too.

Keep a Workbench tab visible. When several windows use the same alert mode, the focused window gets new requests first. An existing request stays in its original window. Voice Approval still takes priority over Popup only.

If Codex is waiting for approval and this tab has no action buttons, the panel can show **Open in new tab**. This also works after the countdown expires. Click it to review the request in the original terminal while keeping your current tab in place. **Dismiss** hides that reminder in this tab. Both actions leave the decision to you. These reminders follow the session's alert setting and Activity Center mute setting.

Both alert modes use the actions offered by the live Codex request.

1. **Yes** approves just this command.
2. **Yes, remember** appears only when Codex offers a rule. Hover to review the command prefix, or check it in Codex on touch screens. Future commands beginning with that prefix may have different trailing arguments. **Yes, this session** limits the rule to the current session. Without a rule the popup shows just **Yes** and **No**.
3. **No** rejects the command and interrupts the turn unless Codex only offers rejection with continued work.

Press **Enter** to approve once while the matching Codex session is active and its terminal or the page background has focus. Hovering over another button does not select it. If you have started typing or navigating in Codex, the CLI handles Enter. You can also click the command text to focus a popup from another session, then press **Enter**. Use **Tab** to focus a specific button before pressing **Enter** to activate it.

Open **Status → Approve** in a Codex session to set alerts or choose how to handle a request in advance. A pending request shows the same choices as its popup. Under **Next request**, **Yes** approves once if the command is eligible. A blocked command also consumes this choice. **Yes, remember** asks you to review the actual rule in the next popup. Only your explicit confirmation saves it.

**Auto Yes** starts off. Its controls appear below the action buttons on the first request in the queue, even when collapsed. Its sidebar badge appears only while the session is working. Going idle hides the badge and keeps your choice for the next task. Choose **After 3 min** to approve once when the countdown expires or **Immediately** to approve once as soon as the request reaches the front of the queue. The choice applies to the current and future eligible requests from that same Codex session in this visible tab. It never chooses **Yes, remember** or **Yes, this session**. Only one preset can be active. Select it again, use **••• → Turn off Auto Yes**, or reload the page to clear it.

With **Immediately**, eligible requests stay out of the popup and its pending count. The terminal waits up to 1.5 seconds for the browser to respond before showing the native prompt. If the tab disconnects, moves to the background or turns off the setting, Codex shows the pending prompt right away. Waiting alone never grants approval.

**Manual** replaces the sidebar badge when a command needs your decision. While the approval connection stays open, the badge also covers queued requests and remains after **Skip** or timeout until Codex resolves the request. Older session hosts show it only while the popup is open. Your ongoing Auto Yes setting resumes for eligible commands.

The gateway checks the whole command for deletion commands such as `rm`, Git commits and pushes, and curl POST or upload options, including implicit POSTs such as `curl -d`. A match requires manual approval. Quoted text can also trigger a match. **Other commands can run automatically and can change files or send data.** The filter cannot see inside scripts, aliases or local configuration. It applies only to Workbench's automatic choices and does not change the CLI's own permissions.

**Voice Approval** is opt-in. Workbench announces the session and starts the countdown when **Listening** appears. Review the command, say **Yes** and pause. A final transcript containing only “Yes”, even if repeated, approves once. Only activating the second button can save a rule. Anyone nearby or recorded audio could trigger one-time approval, so use voice only in a trusted space.

Clicking elsewhere or switching sessions in Workbench keeps the current request open. Hiding the tab stops the microphone while the countdown continues. Return before the deadline to resume listening if the request is still pending and connected. Unrelated speech can be ignored. Clicking **Skip**, a spoken **No** or an ambiguous “Yes” leaves the command for manual review in Codex. A timeout does the same unless **After 3 min** is active for this request and the tab is visible and connected. Only the first request in the queue starts its three-minute countdown, voice prompt or automatic approval. Handling another row manually leaves that countdown running.

Voice requires HTTPS or localhost, a microphone, a local English speaking voice and on-device English speech recognition. First use may download a browser language pack. Workbench never sends audio to the gateway or falls back to cloud recognition. Both modes support Codex **Auto** sessions connected through the shared daemon. Private **Proxy** and **Direct** launches, file changes, extra permissions, and requests without a reliable command ID stay in the CLI.

</details>

<details>
<summary>Create and rename sessions</summary>

**Connection** and **Board** start collapsed. The connection starts on **Auto** unless you saved a different default for that CLI. Each new session starts in **To do** unless you choose **Doing** or **Done** under **Board**.

**To do** lists recently updated sessions first, with pinned cards at the top. Drag cards to arrange them manually. New activity moves a card up while the remaining cards keep their order. **Doing** and **Done** keep their saved order.

Choose the connection in **New session** or the session menu under **Connection** for Claude Code and **Connection & model** for Codex and OpenCode. **Auto** uses the AW environment and keeps the CLI’s normal server behavior. **Proxy** requires a configured proxy. **Direct** clears proxy environment variables for the CLI. Explicit connection choices use separate Codex and OpenCode processes so an existing shared server cannot override the choice. The project Shell keeps its own environment.

For Codex, open **Connection & model** and select **Reasoning effort**. With the model blank, the menu shows levels shared by models that report their capabilities in the local Codex cache. Choose a model to see all its supported levels. You can enter a model ID and effort manually when suggestions are unavailable. To use Codex defaults, clear the model and leave the effort blank or choose **CLI default**. Creating a session saves both choices for future Codex sessions on the same Workbench, including sessions started from a PR. **Remember connection** saves the network setting separately.

Claude Code always uses its native configuration. OpenCode accepts an optional `provider/model` value and a saved conversation can retain its own model. **Save as default** applies the selected settings to future sessions of that CLI. A native conversation linked to Mix inherits its member settings until you save a separate choice. Editing a running session takes effect on its next launch. Use **Stop** and **Resume** when it is safe to interrupt the current process.

The **New session** folder picker filters folders as you type. Press Enter on a single match or click a folder to browse its children. Listings are cached briefly in the dialog.

To start in a new folder, type its path and click **Create session** or **Create Mix**. Workbench creates missing parent folders on the machine running the gateway. If the name is also the start of an existing folder name, add a trailing slash to use the exact path, such as `~/projects/demo/`. Typing, **Go**, **Next** and **Cancel** leave the filesystem unchanged.

**Favorite folders**, below the path field, saves the validated folder with **Add current**. Click a saved path or its small checkbox to select it, then create a session as usual. Only the current validated folder is checked; unchecking it clears the selection and disables creation until you select a folder again. **×** removes only the shortcut. The list shows up to four rows and scrolls internally for more; long paths stay on one line with their full text on hover. Favorites are shared by the CLIs on this Workbench address and saved only in this browser, surviving dialog reopening and page reloads. They do not scan folders, start agents or modify directory contents. If a saved path is no longer accessible, the picker reports the error and requires a valid folder before creation.

You can edit **Session name** before creating a session, or use **Rename** afterward. On desktop, click a title in **Sessions** to open it or double-click to rename it in place. Press **Enter** or click away to save. **Esc** or an empty edit keeps the current name. To restore the original name, choose **Rename → Use original name** from the session menu. Custom names stay in Workbench's private local store. The CLI's original records keep their native names.

In **New session**, leave **Prompt** at **No prompt**, choose a saved template, or select **Write a prompt…**. The cursor starts on a blank line at the end of a template. You can add context or edit the text without changing the saved copy. **Create and send** submits the draft once to the new session. If Workbench cannot confirm an empty CLI input, check the terminal and use **Insert draft**.

By default, **Create session** opens the new session in the current pane. Choose **Open in new tab** to leave the current tab unchanged. With a session open on desktop, **Open to the right** adds a pane beside the existing ones. Check both to view the same new session in the right pane and a separate browser tab. Both options start unchecked. This browser remembers each checkbox across agents and reloads. Uncheck either option to turn it off. When splitting is unavailable, the saved split preference is preserved for later.

</details>

<details>
<summary>Keyword search · sessions, Skills and Prompts</summary>

The sidebar matches keywords against session names, folders, IDs, initial-message previews and summaries already present in the catalog. It does not open other sessions, scan transcript files, build a history index or search unavailable conversation history. Unmatched sessions are excluded. Sidebar results also filter the Board.

Skill search includes the full already-loaded `SKILL.md`; prompt search includes the full saved prompt. Matching is case-insensitive and supports Chinese and English. Space-separated keywords must all occur somewhere in the entry, including across a title and its available text. Clearing a search restores the full list.

All three searches run in the browser using memoized text and deferred filtering. Typing a keyword sends no search request, starts no CLI process and calls no model API. The search does not retain a second copy of session history or create a disk index. Longer native history files do not add search work.

</details>

<details>
<summary>Personal Skills · Codex CLI, Claude Code and OpenCode</summary>

**Skills** sits immediately to the left of **Prompts**. It manages actual `SKILL.md` files separately from the Workbench prompt library. The editor shows your personal entries. The bundled `aw-capture` Skill is managed separately in **Settings → Capture**. New skills start with a Markdown scaffold containing YAML `name` and `description`, a title and blank sections. Fill in **Title**, **Skill name** (the directory name), description and instructions in any language, preview the generated file, then save. Descriptions are required and limited to 1–1024 characters; the editor shows the count without truncating pasted text. Longer instructions belong in the Markdown body. Hover or focus an entry to read its full `SKILL.md` in the same large-text preview as Prompts, beside the library with scrolling and text selection. **Edit generated SKILL.md** supports custom YAML frontmatter and Markdown. Editing an existing skill changes only `SKILL.md`, preserving its other files.

The quick editor manages personal skills shared across projects for the selected CLI.

| Agent | Default location | Profile override |
| --- | --- | --- |
| Codex CLI | `~/.codex/skills/<name>/SKILL.md` | `CODEX_HOME` |
| Claude Code | `~/.claude/skills/<name>/SKILL.md` | `CLAUDE_CONFIG_DIR` |
| OpenCode | `~/.config/opencode/skills/<name>/SKILL.md` | `OPENCODE_CONFIG_DIR` or the OpenCode directory under `XDG_CONFIG_HOME` |

Project directories and the shared `~/.agents/skills` directory are neither scanned nor listed, and there is no project-scope selector. Existing files in those directories are left intact. The editor displays the exact personal destination before saving. Linked, malformed or oversized entries remain managed outside this quick editor.

Workbench manages the native files. The CLI discovers each skill and can select it when a task matches its description, unless native configuration disables automatic invocation. The Skills library has no Use button and never inserts text into the CLI. Saving, editing, searching and deleting never call a model API. The separate Prompts library retains its explicit insertion behavior.

Pasting a complete `SKILL.md` into Instructions is detected automatically. A **Title** you enter takes precedence over the imported Markdown heading; leaving Title empty preserves the original file exactly. The native YAML header, description and remaining body are preserved, without a second wrapper. **Edit** also offers the Title field and keeps it synchronized with the Markdown heading. The directory name must still match the file's YAML `name`. Plain instructions keep the regular form and generated header.

These files follow the [Agent Skills format](https://agentskills.io/specification). To check which Skills the running [Codex CLI](https://learn.chatgpt.com/docs/build-skills) can see, open `/skills` or type `$`. If an entry is missing, check the destination and active profile before restarting that CLI when convenient. [Claude Code](https://code.claude.com/docs/en/skills#edit-a-skill-during-a-session) can detect local edits. Workbench leaves session restarts to you. Manage plugin packages and supporting scripts through the CLI or filesystem.

Personal files stay outside the checkout. This checkout also ignores `.agents/` and `.claude/` along with other private native state. Saves reject duplicate folders and stale revisions, and never follow linked skill files or directories.

**Del** beside Edit opens a confirmation showing the skill, CLI, scope and exact directory. Confirming deletes that entire skill directory, including supporting and hidden files. Cancel and Escape keep it intact. The gateway verifies the directory and its revision again, rejects linked or unsupported entries and changed contents, and preserves neighboring skills. Project files tracked by Git appear as working-tree deletions. No model or CLI command is used for deletion.

</details>

<details>
<summary>Prompt library and Send with Enter</summary>

Hover over **Prompts** to open the library without moving focus from Agent CLI. The library stays open over its list, full-text preview and temporary-content editor, and collapses after the mouse leaves. Clicking, keyboard activation and touch remain available. Editing a saved prompt keeps the library open until you save, cancel or close it.

Each saved prompt has a small checkbox beside its title with the tooltip **Send with Enter**. It is initially unchecked: clicking the prompt inserts its content at the Agent CLI cursor with an extra newline before and after. Check it to send Enter immediately after insertion. Clicking the checkbox, Copy or Edit never submits anything. The prompt library is available in Agent CLI; the option stays with that prompt while the current workspace is open.

Hover or focus a prompt to read its full text in a themed preview beside the library. It uses the same larger text as question previews, opens on the left when space is available, and supports scrolling and text selection without inserting the prompt.

**Del** sits beside Copy and Edit. Its themed confirmation names the prompt and focuses Cancel by default. Confirming removes only that saved prompt; sessions and files stay intact. Deletion is separate from editing and never inserts text or presses Enter in Agent CLI or Shell.

The small triangle below the checkbox opens **Temporary content** for a changing PR URL or other context. It starts empty. When filled, Insert and Copy both use the temporary text, a blank line, and the saved prompt; empty or whitespace-only text uses the saved prompt alone. Insert still follows the checkbox; Copy never sends Enter or adds insertion padding. Each prompt keeps its own temporary text in the current session view, without changing the saved prompt or writing the extra text to storage. Clear it to return to the original prompt; refreshing or leaving the session discards it.

</details>

<details>
<summary>Side Chat · ask while reading a Codex session</summary>

Click **Side Chat** beside the zoom controls, or select terminal text and click **Ask in Side Chat**. Selection still copies the passage. Check the quote, type your question and press **Enter**. **Shift+Enter** inserts a line break. On a phone, open **Tools** and tap the two speech bubbles.

Drag the title bar or resize from the bottom right. **Esc** minimizes the window while an answer continues. **Stop** cancels just that answer. Closing the window also stops a pending answer. Reopen it to continue, or choose **+ New** to clear the side conversation. The last 30 exchanges stay in memory while the pane is mounted. Reloading or removing the pane clears them.

This requires a running **Codex CLI** session using **Auto**, a shared daemon supporting the experimental `thread/sample` method, and at least one main turn. Each send uses the current thread, the selected passage if any, and up to 12 recent side exchanges within a size limit. Replies can use your configured model quota. Workbench sends no keystrokes to the CLI and creates no additional session. Private **Proxy** and **Direct** launches are unsupported.

</details>

<details>
<summary>Dev · pre-commit checks</summary>

Open **Dev → Checks** in the session toolbar to review the latest pre-commit report. On mobile, tap **Tools → Dev → Checks**. Say “照旧” or “Run pre-commit checks”, or choose **Run checks** to ask the session to use the bundled `aw-check` skill. Skill selection depends on the running CLI. For a direct run in the session shell, use these commands.

```sh
aw check -m 'fix: keep the selected document open'
aw check --verify -m 'fix: keep the selected document open'
```

- When the terminal shows “照旧” or “Run pre-commit checks” on the prompt line, pressing Enter opens the waiting view. If another panel is in use, choose **Show checks**. Opening the view alone never starts a command.
- The list follows the running step. Scroll up to read earlier results. Scroll back down to the current step or click **Follow ↓** to resume. When following, the panel moves to the first failed check or the commit preview. The report includes summaries and timings without saving raw test output.
- The first command inspects paths, credential patterns, active ignore rules, branding and license indicators, and diff whitespace. Review flagged items and binary assets yourself. Pattern matching cannot establish ownership or rule out all private data.
- `--verify` additionally runs available npm lint, type, build, package, test and performance scripts. AW adds targeted gateway, skills, backup, document and commit workflow tests, plus five CLI startup samples. The mobile benchmark measures the login screen in a local browser and the gateway health endpoint. Missing test coverage can be added with local scripts.
- Only run scripts in trusted projects. Tests use a temporary source copy with installed dependencies. They run with your OS permissions and can access resources outside the copy. No installation or automatic publication is requested.
- Staged changes take priority. Otherwise the report covers changed tracked files and non-ignored new files. **Run again** requests a fresh check. **Refresh** rereads the last report. Neither approves anything.
- Before approval, compare **To commit** with **Not included** and review the message, commands and destination. A partially staged file appears in both lists. **Already staged** keeps the existing selection. With an empty index, only the listed files will be staged.
- **Approve & push** confirms the entire sequence once. Workbench rechecks the changes, settings and destination, stages files if necessary, commits and pushes the resulting commit to the displayed branch without forcing. It uses the upstream branch when available, otherwise the current branch on `origin` or the only remote. With no remote, **Approve & commit** is local only. Checks read local tracking information, so a push may include earlier commits. Verify the destination and unpublished history before approving.
- **Copy command** copies the displayed sequence for manual use. Recheck the current branch, index and remote before running it. Git hooks still apply. A failed commit can leave staged files. If the push fails, the local commit stays intact. Check the remote before retrying the push.

Expand **Customize checks** at the bottom of the panel. Use **+ Rule** for paths or text and **+ Script** to choose a project script, label it and optionally set a time budget in milliseconds. **Save changes** applies to future runs in this repository. Choose **Run again** to verify the new settings. Saving does not run scripts.

Git must ignore `.aw-checks.local.json` before the form can save it in the repository root. You can also use **Copy JSON** or edit the file manually. Rules block a case-sensitive substring in selected paths or text files. They also work in projects without npm. Replace the example script names with entries from your own `package.json`. Each entry gets a separate status and duration. A nonzero exit or exceeded time limit blocks approval. Set `"defaults": false` to replace the default test list while keeping the built-in repository checks.

```json
{
  "rules": [{ "name": "Local exports", "target": "path", "contains": "exports/" }],
  "checks": [{ "name": "Source rules", "script": "check:source" }],
  "tests": [{ "name": "Mobile scrolling", "script": "test:mobile" }],
  "performance": [{ "name": "Startup budget", "script": "bench", "maxMs": 3000 }]
}
```

</details>

<details>
<summary>Study · documents, visual lessons and Markdown notes</summary>

Open **Study** beside **Shell** in a Codex, Claude Code or OpenCode session. Hover or click on desktop. On mobile, tap **Tools → Study**.

**Docs** keeps versioned Markdown on the Workbench host. Open the document icon beside the terminal zoom controls on desktop to save the last completed answer, save selected text or append a selection to an existing document. Appending opens an editable draft. Click **Save** to commit the change. The original conversation stays intact.

- **Save last answer** reads the native assistant text. Saving the same reply again opens its existing document. If the CLI has no compatible completed message, use a selection or paste Markdown into **+ New**.
- Keep multiple documents in one session. When creating a document, an exact Markdown match with a current document in that session opens the existing copy, even under a different title. Whitespace and line endings count. If only the title matches, choose **Update existing** to add a version, **Save as new** to get a numbered title such as `Plan (2)`, or **Cancel** to keep editing. Unattended auto-save keeps distinct replies under numbered titles. Documents in other sessions stay separate.
- Browse **This session**, **Project** or **All**. Search matches the title, type and first 400 characters. **Projects** also offers **Docs** on expanded folders, with a link back to the source session. A project groups sessions with the same working directory.
- Use **Contents** to jump to headings, fold a section, zoom, or switch between **Preview**, **Raw** and **Edit**. The browser tab remembers the open document and reading position. Save drafts before reloading. **Edit** also changes the title and type. Choose **Plan** for interactive Markdown task lists such as `- [ ] Compare the alternatives`.
- Each save, task toggle or restore creates a version. The version menu retains the latest 20. Restoring creates a new version and stale edits require reconciliation. **Export .md** downloads the displayed revision. Deleting a document removes its saved history.
- Select a passage and choose **Discuss selection**, or use **Discuss** for the beginning of the document. Review the question before clicking **Send to session**. This sends the excerpt, title, ID and version with your question to the active CLI. The CLI can read more with `aw docs read`. **Copy** is available while the CLI is busy.
- **Auto-save** defaults to **Off** per session. **Ask first** offers to save the latest reply. **Plans and reports** uses local title keywords and Markdown task lists. **All replies** saves each detected completion. These modes depend on the CLI reporting activity and persisting a readable reply. They do not backfill history. Check the library for important replies.

AW syncs its bundled `aw-docs` skill into existing personal CLI profiles and installs it when launching a supported agent for the first time. It preserves custom files. A running CLI may need to reopen to discover the skill. Try “Save your last answer in AW Docs and open it” or “Find the migration plan and explain step two.” The agent decides whether to invoke a skill. Explicit commands work in an AW shell when `aw` is on `PATH`.

```sh
aw docs save-last --open
aw docs list --scope session
aw docs search "migration"
printf '%s\n' '# Migration plan' '' '- [ ] Check compatibility' | aw docs create --kind Plan --open
aw docs read "$id"
aw docs open "$id"
printf '%s\n' '- [ ] Verify the result' | aw docs append "$id" --revision 1
aw docs update "$id" --revision 2 < revised.md
```

If a title matches but the content differs, `create` and `save-last` stop and report the matching ID and version. Retry the same input with `--as-new` or `--update <id> --revision <n>`. For `save-last`, include the reported `--reply-key <key>` to confirm the reply is still current.

Use the ID returned by `create` or `search` and the latest version from `read`. The CLI defaults to project scope for lists and searches. Saving and browsing require no additional model service. Discussion uses the session's existing agent and its normal usage limits. Documents are shared with anyone who can access this Workbench. Each version can hold up to 2 MiB. **Settings → Backup** includes the index, Markdown versions and automatic saving preferences.

**Notes** lists this session’s Markdown files, most recently saved first by default. The first time you open Notes, the top card starts in **Edit**. Click a card to expand or collapse it in place. Collapsed cards show up to two lines. Open several cards to compare notes. **+ New** starts a blank note with a unique name such as `Notes-2`.

Reloading in the same tab restores the expanded cards, even if you left them all collapsed. Each Markdown card remembers its view, scroll position and the caret or selection in **Edit** and **Raw**. The list also keeps its scroll position and any desktop width you set. This view state stays in the browser tab. The files are shared across devices.

Card controls work even when the note is collapsed. Use the pencil to rename a note and the pin to keep it above unpinned notes. Drag the six-dot handle or click it and choose **Move up** or **Move down**. Workbench saves the order for each group on the host. Use the trash button and confirm to permanently delete just that note.

- In **Edit**, select text to apply bold, italic, underline, strikethrough, inline code, text color or highlighting. With no selection, choose a format and type between the markers. Use **Ctrl** or **⌘** with **B**, **I** or **U** for bold, italic or underline. Select the text again and choose **Reset** in either palette to remove that color.
- **Edit** shows the Markdown source. **Preview** displays the formatting. Underline, text color and highlighting use inline `<u>`, `<span>` and `<mark>` tags in the same Markdown file. Other Markdown readers may display these differently.
- Choose **Preview** to read Markdown or **Raw** to read and copy the source. Changes save automatically on the Workbench host. **Updated** shows the last content save time in local time (`YYYY-MM-DD HH:mm`). Renaming leaves that timestamp unchanged. Wait for **Saved on disk** before closing the browser. Hover over that status to see the file path.
- The first file stays at `~/.agent-workbench/notes/<backend>/<session-id>.md`. Additional Markdown files and `index.json` live in the adjacent `<session-id>/` folder. A custom store uses the `notes` folder beside the store file. Settings → Backup includes the files and titles. Each file can hold up to 8 MiB.
- In **Mix → Notes**, the original discussion note retains its **Save** and **Cancel** buttons. Additional cards use the same Markdown editor and autosave as native sessions.
- Open the same session on another device connected to this Workbench to read the saved file. If the file changed while you were editing, copy your draft before reloading from disk.
- To migrate earlier browser notes, open **Study → Notes** for each session in the original browser at the original Workbench address. Workbench migrates the browser note when no file exists yet. If a different file exists, choose **Append browser note** to keep both. The browser copy remains until the save succeeds.

**Learn** opens the visual lesson panel. **Try offline** plays a KV Cache example without sending anything.

1. Leave the topic blank to illustrate the last discussion or type a topic. In a running Codex **Auto** session, **Teach me**, **Ask session** and **Check drawing** use the same isolated thread request as Side Chat. Your main prompt, transcript and reading position stay intact. This shares the CLI’s model quota. Wait for an outstanding Side Chat answer before sending another question.
2. Press **Play**. Use **Expand Learn** in the header for a larger board beside the transcript. The board sketches objects, draws arrows and changes values as the explanation reaches each cue. **Next** starts the next line. **Auto** continues until a prediction question or the end. Tap a line to replay it. **Full text** shows the whole step and drawing. Older lessons use label and action matches to estimate cues.
3. **Voice** uses a local voice and remembers your selection for that language. The default speed is 0.85×, adjustable from 0.5× to 2×. Narration follows speech boundaries where supported. Other voices use estimated timing until the utterance ends. Text works without speech.
4. Drag the paper to pan, use **Fit** to see visited steps and questions, or **Follow** to track the narration. Select a character or arrow to pause and ask about it. Follow-ups appear below their original step. **Resume** returns to the line and word where you stopped.
5. Drag a character, choose a color or use **Pen** to mark the drawing. **Edit drawing** lets you change values, nodes and arrows. **Check drawing** asks for a review. Questions include the selected object, layout and a sample of recent pen strokes. Add text to explain what the marks mean. A multiple-choice question pauses automatic playback until you continue.
6. The library saves lessons, step annotations and progress locally in this browser for this session. **Notes & lesson options** exports the current illustrated lesson and annotations as an offline HTML file or deletes the browser copy. Check for private content before sharing. Deleting the copy leaves the CLI conversation and Study Markdown file intact.

**Depth** is saved per session. **Quick** requests a short overview. **Guided** covers foundations and a worked example in two chapters. **Deep dive** is the default. It adds a chapter on how the mechanism works and a final chapter on limitations and practice. Each chapter requests two illustrated steps. Use **Next chapter** to continue on the same board. Each new chapter uses one CLI request with the original topic and a bounded recap. A follow-up uses the selected depth for a single answer without changing the parent course.

Learn generates one chapter at a time. Playback never requests more chapters. If Codex stops early, you can retry or keep the finished steps. Partial results are saved only when you choose to open them.

Closing Learn cancels an isolated request. An unavailable Codex connection never falls back to typing in the terminal. **Preview** also supports manual import. For Claude Code and OpenCode, **Preview → Send to main CLI** explicitly posts a normal turn in the terminal. Only manual or main CLI imports check the transcript for a matching reply while the panel is open. Verify model explanations against the source before relying on them.

</details>

<details>
<summary>Capture a local preview · screenshots, comparisons and video</summary>

Open **Capture** in the Agent CLI toolbar, or choose **Tools → Capture** on a phone. **Screenshot** and **Record video** insert an editable request for the session's agent. Add the local preview URL and the behavior to verify, then send it. Capture itself makes no model calls. Sending a request uses the current CLI's usual configuration and permissions.

For a direct test, run these commands in the session's **Shell**. Replace the example URL and selectors with your own local development page. The first run downloads the headless browser and recorder if needed. Use `aw capture install` to prepare them in advance.

```sh
aw capture screenshot http://127.0.0.1:5173/
aw capture screenshot http://127.0.0.1:5173/ --selector main --hover 'button' --wait 500
aw capture compare BEFORE_ID AFTER_ID
aw capture record http://127.0.0.1:5173/ --seconds 6 --hover 'button'
aw capture list
aw capture storage
aw capture clean --older-than 30d --dry-run
```

Each run opens a fresh browser with an empty profile. Use a local HTTP or HTTPS page on `localhost`, `127.0.0.1` or `[::1]` with sample data and local assets. The browser cannot see your desktop or reuse a signed-in tab. Use a unique selector for `--hover` or `--click`. Only click controls that are safe to activate. Compare two screenshot IDs from this session to put the earlier image on the left.

Open **Capture** to preview, download originals, pin or delete files. The badge updates when a new file arrives. Media stays beside the private Workbench store under `captures/<backend>/<session>/`. The default store directory is `~/.agent-workbench`. A standalone shell uses `local/manual` unless you supply both `--backend` and `--session` after `aw capture`. A shared Codex process can use its native thread ID.

**Settings → Capture** controls PNG scale (2× by default), WebM quality (1080p at 30 FPS by default), recording length and the 5 GB storage limit. A warning appears at 80%. Automatic cleanup starts off. If enabled, the next capture removes expired, unpinned files across sessions. Review a cleanup before confirming it in the UI or running the same CLI filter with `--yes`. To remove one unpinned file use `aw capture delete ID --yes`.

Starting an updated gateway installs or refreshes the bundled `aw-capture` skill in existing personal Codex, Claude Code and OpenCode profiles. New profiles get the skill on first launch through Workbench. **Repair** restores missing copies. Switching Capture off removes unchanged managed copies. Your own files and customized skills are preserved. Reopen the CLI if it has cached its skill list.

After building the package and preparing the browser, run `npm run smoke:capture` to verify the CLI and gallery with temporary sessions.

</details>

<details>
<summary>CLI shortcuts, terminal links and independent zoom</summary>

Hover over **Status** on desktop or tap it on a phone. Choose **Token Usage** to open the native `/status` view with an empty **Agent CLI** prompt. Available usage details depend on the CLI. The same menu offers **Reconnect**, **Stop** and **Resume** after the CLI exits.

Codex supports **Token Usage** during a running turn, including while you read earlier messages. For other CLIs, wait for the current turn to finish. The **Status** button stays highlighted while the status view is open. Choose **Token Usage** again or press **Esc** to close it. Fullscreen Codex normally keeps your reading position. If a history overlay obscures the prompt, a Find result is active or the terminal has local scrollback, Workbench returns to the live prompt and checks it before sending the command.

Click **Model** to see the choices in the current CLI. **Current** marks the active model when the CLI identifies it. Clicking **Model** again acts like **Esc**. If the CLI displays an unrecognized menu or asks for additional confirmation, continue in the terminal.

For **Codex** and **Claude Code**, hover over **Model** on desktop to preview the list. Move away to dismiss the preview or click **Model** to keep it open. On a phone, tap **Model**. Scroll or swipe to browse more models. Choose a model with a click, a tap, or ↑ and ↓ followed by **Enter**. **Esc** goes back one step.

- **Codex** lets you open **Model** while reading earlier messages once the turn finishes. If the prompt is obscured, click **Model** to return to the live prompt. After you choose a model, the picker stays open even if you move the pointer away. Pick a level or open **More reasoning…** when available. Your choice applies only to this session.
- **Claude Code** shows the current effort when the CLI offers adjustment. Use **−** and **+** or the arrow keys, then **Apply** or **Enter**. Models without an effort control apply directly. Workbench uses the session-only option when offered.
- **OpenCode** uses its preselected variant by default. Check **Choose variant** to pick one when prompted. OpenCode can reuse an existing variant without prompting.

In both Agent CLI and Shell, HTTP(S) addresses and native hyperlinks open a small preview showing the actual destination. Select its link to open a new browser tab. Escape, the close button, or clicking outside dismisses it. Escape and the close button return focus to the source terminal. Previewing does not fetch the destination or interrupt the agent.

Agent CLI and Shell each have their own **− / percentage / +** font controls, from 80% to 200%. Each pane's zoom is saved separately in this browser and restored after a reload or reopening Shell. Adjusting the font resizes that terminal without restarting its process.

On desktop, turn on **Mouse trail** beside zoom to draw a short, fading stroke behind your pointer in Codex, Claude Code or OpenCode. Open the arrow beside it to choose a color and **Pen**, **Glow** or **Dots**. Set **Fade time** from 0.1 to 10 seconds in 0.1-second steps. **Trail length** limits how far the stroke follows the pointer along its path, from 32 to 512 pixels in 8-pixel steps. Slow movements can leave a shorter stroke as older points fade. Each **Reset** button restores its own default (1 second or 176 pixels). Scrolling, selecting text or leaving the terminal clears it immediately. Each pane pauses the trail while its agent works. The trail starts off. Its settings are shared across panes and tabs in the same browser. With reduced motion enabled, only a brief dot appears.

In desktop Codex sessions, click **#** to show line numbers for completed answers. This separate setting also starts off and follows you across panes and tabs in the same browser. Numbering restarts at 1 for each reply and covers its first 30,000 source lines. You can still read and copy the rest of the reply. A wrapped line keeps one number.

The right-aligned column fits five digits and stays out of copied text. Turning it on uses spare space around the terminal and preserves the row count, column count and scroll position. Workbench loads long answers in sections using numeric fingerprints of visible lines. It skips ambiguous matches and some rendered Markdown.

</details>

<details>
<summary>Graph layout and saved node positions</summary>

Graph nodes in the selected Stack can move in every direction, including left and above the original canvas origin. Drag the background to pan into more space, or use **Fit** to bring all connected nodes back into view. Manual positions are saved in the private local store and restored after refresh; **Auto layout** returns the Stack to its automatic arrangement.

</details>

<details>
<summary>Dictation, IME and input diagnostics</summary>

Terminal input includes compatibility handling for dictation and IME commits, including pressing left Option twice or holding right Option for voice input. Workbench reconciles composition and browser text edits through one terminal input path, preserving confirmed voice text before a focus change can clear it. IME candidate keystrokes remain with the input method, and switching input sources does not depend on receiving every OS shortcut key release. Committed textarea content is cleared after pending composition work, and stale completion notifications after a mouse click do not resend it. Intentional repeated phrases remain intact. Option and window-focus restoration can return to the last terminal input after an OS dictation focus change while preserving focus in other text fields, modal dialogs and the Shell pane.

Printable keyboard input reaches the browser before it is sent to the CLI, so an input method can start composing after the first keydown. Accessibility dictation payloads containing a full word or sentence follow the same text path. Returning from a native window or clicking an already focused terminal refreshes the browser's native input context when no edit is pending; active preedit is preserved. A composition interrupted by a native focus change is released when a later non-IME key confirms it has ended. This keeps the running CLI and its draft intact without reloading the page.

For intermittent input issues, append `&inputDebug=1` to an open session URL. This enables an **Input trace** button for a bounded, in-memory report of event types, text lengths and focus state. Reports exclude input text, audio, printable key characters, URLs, tokens and session IDs. They stay in memory. Reproduce the issue, then open **Input trace** and use **Copy trace** to share the report manually. Remove the parameter to disable tracing.

</details>

<details>
<summary>Browser clipboard forwarding</summary>

Codex copies are forwarded to the attached browser over the terminal clipboard protocol, including when the server has its own desktop clipboard. Its PTY receives a remote-terminal hint and does not inherit an enclosing tmux/screen identity; GUI, project and provider settings remain available to user commands. If the browser blocks copying, use the inline Copy retry. Successful copies remain silent in Workbench. Existing processes keep their original environment: this startup change requires a gateway update and a newly started Codex PTY. Use the session's Stop control before reconnecting only when its work can be interrupted.

</details>

<details>
<summary>Session handoffs: Review, Auto and editable instructions</summary>

In Codex CLI and Claude Code Graphs, each source with outgoing connections has a visible **Handoff** button beside its connector. Handoffs stay within the selected CLI. Open the button to see the source → target route and choose **Review** or **Auto**; sources with multiple downstream sessions have a target selector, and every connection keeps its own mode. Review opens an editable dialog with six sections and the exact complete message, including the source and target names/IDs and a report of the source session's work. The sections cover the source goal, work summary, workspace, actions/changes, test results and open items. Saving or closing a draft never sends it. Clicking Auto immediately sends the latest saved draft for that connection, preserving its instructions and report edits; if none exists, it prepares and sends a new handoff. Auto also applies to future transitions of that source into **Done** on the Board. A normal model reply or process exit does not trigger a handoff. Moving a source to Done in Review mode creates a draft for human approval. Longer chains are supported; each link is configured separately.

New handoffs start with **Message instructions**. The default asks the target to read for context, reply exactly `Yes, I understand`, and wait for the user's next instruction without starting work or returning another report. In Review, use **Edit → Save** below the prompt to change or clear it; this saves only the instructions and preserves unsaved report edits. **Regenerate** refreshes the six report sections from the latest locally saved source summary and workspace metadata, replacing manual report edits while preserving the saved instructions. It does not call a model API or use the prompt to rewrite the report. **Save draft** saves your manually edited report. The footer has Close, Save draft and Send handoff; closing never sends, and the Review/Auto choice panel closes after either choice. Instructions stay in the private draft, appear in the exact preview, and are sent exactly as reviewed. Auto reuses a saved draft when available; newly prepared Auto handoffs use the default instructions. Send handoff closes the dialog once the native CLI has queued the message; failures keep the content visible with an explanation.

</details>

<details>
<summary>Handoff history, delivery and model usage</summary>

Starting or refreshing Workbench loads historical drafts without opening a review dialog. Use the connection's **Handoff → Review** to resume its saved draft; the same dialog includes recent handoff history. There is no separate toolbar or floating Handoffs button. The pending draft count appears once inside the history panel as **awaiting review**, not as a total history count. History rows keep their height and scroll inside the panel; long session names show up to two lines, with the full source → target route available on hover. Explicit Review clicks and newly created Done-triggered reviews during the current page visit still open the dialog; background polling and focus do not reopen historical drafts.

Codex delivery uses its installed CLI's native message queue. Claude Code delivery on Linux and macOS uses the selected session's local inbox, reusing an open process or resuming its exact UUID in its original directory. It leaves the target's input draft untouched. Claude's native inbound rules and permission prompts remain authoritative: a socket write is recorded as queued, and receipt/reply is confirmed only from the native transcript. Held or refused messages are never reported as received; a cold restart before confirmation becomes uncertain and is not replayed automatically. Late native confirmation can resolve that state. The Claude inbox adapter is compatibility-tested against Claude Code 2.1.339; missing or incompatible metadata fails with the saved message preserved. See [Claude Code cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging).

Both paths reuse the CLI's existing authentication and model/provider configuration. Workbench does not call a paid model API to prepare, regenerate or transport the report. A target's model response still consumes its configured subscription allowance or provider usage. The handoff history distinguishes queued messages, native receipt and replies; a reply is not an acceptance verdict. Drafts use the saved summary/latest final reply and current workspace metadata, and test results remain explicitly unverified until edited. Records stay in the private local store.

</details>

## Development

```bash
npm run dev
```

The Vite development server proxies HTTP and WebSocket requests to the local gateway. Keep the development servers on loopback. The server script uses a predictable fallback token. See [technology and configuration](docs/tech_stack.md) for ports and environment variables.

<details>
<summary>Validation commands and regression coverage</summary>

Choose checks for the part you changed. The [validation guide](docs/implementation_plan.md) lists browser prerequisites, fixture modes and additional coverage.

```bash
npm run typecheck
npm run build:package
npm run check:package
npm run smoke:cli
npm run smoke:links
npm run smoke:directories
npm run smoke:clipboard
npm run smoke:skills
npm run smoke:activity
node --import tsx scripts/approval-gateway-smoke.mjs
node --import tsx scripts/voice-approval-smoke.mjs
npm run smoke:side-chat
npm run smoke:native
npm run smoke:questions
npm run smoke:shortcuts
npm run smoke:graph
npm run smoke:claude
npm run smoke:opencode
npm run smoke:handoffs
npm run smoke:handoffs:claude
npm run smoke:mix
npm run smoke:backup
npm run smoke:uploads
npm run smoke:docs
node --import tsx scripts/study-notes-smoke.mjs
node --import tsx scripts/pulls-browser-check.mjs
```

The Handoff checks use fictional temporary profiles and cover exact reviewed delivery, duplicate requests, native reply correlation, recovery without replay, provider isolation, and native hold/refuse rules. Run the shared browser suite with `AGENT_WORKBENCH_BROWSER_CHECK=scripts/handoff-browser-check.mjs` for either Handoff smoke command. For an opt-in real Claude CLI check using an already installed local Ollama model, run `AGENT_WORKBENCH_TEST_CLAUDE_MODEL=<local-model> npm run smoke:handoffs:claude:local`. Its sessions, provider settings and data remain in temporary directories and are removed afterward.

The native smoke check uses a temporary mock Codex executable and temporary directories. It checks pagination, persistent board positions, Workbench names/icons/pins without native renames or agent startup, lazy attachment, native IDs and directories, PTY reuse, ANSI screen restoration, terminal query replies, durable new sessions, an independent project shell with resize and reattachment, summaries, and preservation of original directories and history.

On Linux, `npm run smoke:cli` uses OpenSSL and isolated user services to test LAN HTTPS, public certificate export, CA reuse, token enforcement, WebSockets and port conflicts on loopback.

Run `npm run smoke:mobile` after building to exercise mobile CLI setup, authentication prompts, timers, private URL handling and removal with isolated user services. With Go installed, run `go test -tags=ts_omit_logtail,ts_omit_webclient ./...` from `apps/cli/mobile` to check proxy behavior. Set `TEST_AW` to a local AW address such as `127.0.0.1:3030` to include live unauthenticated checks.

Run `AGENT_WORKBENCH_BROWSER_CHECK=scripts/mobile-browser-check.mjs npm run smoke:native` with the browser configuration below to test mobile login, installation metadata, touch navigation, terminal and Shell sharing with a desktop browser, and connection recovery.

After building, run `node --import tsx scripts/projects-browser-check.mjs` with Chromium configured as below. This uses a temporary gateway and fictional agent profiles to check lazy loading, same-name folders, identical session IDs across agents, pinning, creation, mixed splits, activity, retry, mobile layouts and search across 5,000 entries.

For folder picker browser checks, set `AGENT_WORKBENCH_BROWSER_CHECK=scripts/directory-browser-check.mjs` when running `npm run smoke:native`, using the browser configuration below. These checks use fictional temporary directories and cover live matching, cached filtering, exact folder selection, relative paths, hidden folders, Home, IME composition, stale responses and error recovery. Creation requests are intercepted without starting extra agents.

With either native or Claude smoke tests, `AGENT_WORKBENCH_BROWSER_CHECK=scripts/favorite-folders-browser-check.mjs` verifies favorite add/remove and deduplication, 12px checkbox selection/clearing and keyboard controls, four-row scrolling, long and Unicode paths, reopening/reload persistence, cross-tab updates, exact creation directories, stale responses, access errors, short windows and unavailable browser storage. It uses temporary directories, preserves their contents and checks that favorites never start an agent or add directory reads when saved or removed.

`npm run smoke:skills` checks standard YAML, exact user-authored text, description limits, native directories, authenticated endpoints, concurrent and stale edits, supporting files, permissions and path/link isolation. `AGENT_WORKBENCH_BROWSER_CHECK=scripts/skills-browser-check.mjs` with either native or Claude smoke tests checks the separate libraries, the English default scaffold without a language selector, source editing, required description validation and draft preservation, exact native files, no Use button or CLI insertion, unchanged Prompts, no Shell input and old-gateway gating. All skill files and profiles live in temporary directories; no model is called.

`AGENT_WORKBENCH_BROWSER_CHECK=scripts/card-details-browser-check.mjs` with either native or Claude smoke tests checks default collapsed cards, independent bulk and individual controls, context menus, saved browser preferences, cross-tab updates, backend isolation, native timestamps, unchanged Graph dimensions, collapsed drag and session opening, expanded status controls, and unavailable browser storage. The checks use fictional profiles and verify that display toggles never write native data or start agents.

`npm run smoke:activity` checks native working/idle detection and transition-only notifications. With the same browser configuration, `AGENT_WORKBENCH_BROWSER_CHECK=scripts/activity-browser-check.mjs` checks sidebar, Board and Graph indicators, view unmounting, one shared connection, stable geometry, reduced motion, approval/completion/exit, and zero DOM mutations or redundant state frames during 50 terminal repaints. Both native and Claude smoke harnesses use temporary fictional profiles and no model calls.

Use `AGENT_WORKBENCH_BROWSER_CHECK=scripts/question-navigator-browser-check.mjs` with either native or Claude smoke tests to check hover opening, stable selection and full-question previews, scrolling, automatic collapse, keyboard/touch controls and preserved native input/history.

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

`npm run smoke:opencode` uses a fictional native SQLite database and mock executable in temporary directories. It checks read-only metadata discovery, database/WAL cache invalidation, a 5,003-session catalog, authenticated endpoints, lazy shared PTYs, exact native IDs and working directories, new/resumed sessions, private aliases, Board/Graph isolation, personal Skills, and confirmed deletion with descendant and failure handling. With the same browser configuration, `AGENT_WORKBENCH_BROWSER_CHECK=scripts/opencode-browser-check.mjs npm run smoke:opencode` checks the themed picker, keyboard controls, reloads, creation, independent Shell, visible-view activity indicators and deletion. No model is called or personal profile changed. `npm run smoke:cli` also verifies SQLite discovery through the packaged gateway.

For an optional real CLI test, set `AGENT_WORKBENCH_TEST_CLAUDE_MODEL` to an already installed local Ollama model and run `npm run smoke:claude:local`. It creates and removes a separate Claude profile and fictional project; it does not use your saved conversations or provider credentials. Add `AGENT_WORKBENCH_TEST_CLAUDE_FULLSCREEN=1` to exercise fullscreen rendering, and `AGENT_WORKBENCH_BROWSER_CHECK=scripts/claude-real-browser-check.mjs` for real browser input/navigation checks.

Additional legacy backend checks are available through `npm run smoke`.

</details>

## Structure

The [architecture and code map](docs/architecture.md) explains how the React desktop and mobile clients, Fastify gateway, session host and CLI integrations fit together. A managed gateway reload preserves live terminals. After a full shutdown, AW can resume saved conversations through their original CLI.

## Storage and backup

The default AW catalog is `~/.agent-workbench/store.json`. Activity, PRs, Mix, Note Board, Study notes, Docs and Capture have separate files. Native histories live in CLI profiles. Learn lessons and selected preferences live in the browser. See the [storage and recovery map](docs/data_model.md) for paths, custom locations and backup coverage.

In **Settings → Uploaded screenshots**, choose **Scan uploads** to see how many images are stored in `~/.agent-workbench/uploads` and how much space they use. Select a project and an age range, then review the total before confirming deletion. The default selects images older than 30 days. **All ages** includes recent uploads. This covers all images pasted into sessions, including screenshots. Deleted images can no longer be opened from old messages. Session text and Capture files are kept.

<details>
<summary>Download and restore a private backup</summary>

Save pending edits and let active tasks finish for the most consistent snapshot. Click **Settings → Backup → Download backup**. On supported browsers over HTTPS or localhost, choose a file name and folder on the device running the browser. Cancelling the picker leaves the backup unstarted. The suggested name starts with the selected agent and uses the browser’s local time down to the second, for example `codex-2026-12-20-07-14-08.tar.gz`. Each download covers **all supported agents** on this Workbench machine.

- The archive includes Workbench metadata, saved model and reasoning effort settings, recent activity history, read status, muted sessions, prompts, shell commands, boards, graphs, PR tags, cache and session links, Mix, Markdown notes, Study Docs and retained versions, captures, saved Codex and Claude Code transcripts, OpenCode session data and personal `SKILL.md` files.
- Learn lessons and selected preferences, including sidebar visibility, PR filters and mobile zoom, come from this browser at this address. That browser data goes to your Workbench gateway for packaging.
- Dedicated login and configuration files, project folders, running terminals and unsaved drafts are excluded. The archive is **unencrypted**. Messages, images and commands may contain sensitive information. Use a trusted connection and store the file privately.
- If the browser cannot open a system save dialog, as on a plain HTTP LAN address, the same click downloads the finished archive using the browser’s download settings.
- The progress bar shows bytes processed during compression. You can cancel or return to Settings in the same tab. For browser-managed downloads, follow the transfer in your browser’s downloads list.
- Workbench creates the archive in a private temporary directory on demand. Allow space for the compressed file and a database snapshot. The download is single-use. Workbench removes temporary files after the transfer or if the download is left unclaimed for two minutes.
- Extract in a new, private directory. Read **`RESTORE.md`** and check **`manifest.json`** before replacing any files. Restore server files with AW and the affected CLIs stopped. The optional SQL scripts are for matching, freshly initialized CLI databases. **Restore browser data** accepts the extracted `browser.json` file and only adds missing browser entries.

</details>

## Packaging and license

Keep private runtime data outside the checkout or under ignored directories such as `.agent-workbench/` or `data/`. Use sanitized `.env.example` templates for shared configuration. Check custom paths and new screenshots before committing. Ignore rules cannot remove files already tracked by Git.

The npm package uses an explicit list of public documents, preview images and built application files. A `prepack` check rejects unexpected files, including private README or LICENSE variants that npm would otherwise include automatically. Run `npm run check:package` to inspect release contents without publishing. The animated Study preview and full recording are repository media. The npm package includes the still preview.

The project uses the [MIT license](LICENSE). Required dependency licenses and copyright notices are included in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt), regenerated by `npm run build:package`. Coding-agent executables are installed separately and are not bundled with Workbench.

## Documentation

| Topic | Guides |
| --- | --- |
| Using AW | [Product workflows](docs/product.md) · [Interaction design](docs/design.md) · [Session lifecycle](docs/session_native_direction.md) |
| Runtime | [Architecture and code map](docs/architecture.md) · [Agent integrations](docs/adapters.md) · [Technology and configuration](docs/tech_stack.md) |
| Operations | [Data and recovery](docs/data_model.md) · [Security and remote access](docs/security.md) |
| Contributing | [Implementation and validation](docs/implementation_plan.md) · [Status and roadmap](docs/roadmap.md) |
| Background | [Workflow comparison](docs/market_analysis.md) · [Gemini and earlier task workflows](docs/gemini_parity.md) |
