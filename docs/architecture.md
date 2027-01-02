# Architecture

Agent Workbench (AW) runs on the machine that owns the projects and the CLI profiles. A browser on that machine or another device controls the same session host. The desktop page and the mobile page share the gateway, native sessions and Workbench catalog.

**Start here** · [Product workflows](product.md) · [Session lifecycle](session_native_direction.md) · [Storage and recovery](data_model.md) · [Security](security.md)

## Runtime

```mermaid
flowchart TB
    Web["Browser (desktop or mobile)"] -->|HTTP and WebSocket| Gateway
    Web -->|optional HTTPS| Relay["LAN proxy or private mobile gateway"]
    Relay --> Gateway
    subgraph Host["Workbench machine"]
      Gateway["Fastify routes and WebSocket handlers"] --> HostState["Session host"]
      Gateway --> PR["Public PR reader and local cache"]
      Gateway --> Files["Notes, Docs, Skills, Capture and Backup"]
      HostState --> Core["Orchestrator and catalog"]
      HostState --> Term["TerminalManager and Shell layouts"]
      HostState --> Activity["Activity center"]
      Core --> Catalog["Native CLI catalogs"]
      Core --> Mix["Mix queue and member processes"]
      Term --> PTY["Agent CLI and Shell PTYs"]
      PTY --> CWD["Selected working directories"]
    end
    PR -->|anonymous GET| GitHub["GitHub REST API"]
    PR -->|optional confirmed review| GitHub
```

The boxes show ownership. In the managed service the router and session host live in **one Node.js process**. The CLI programs, shells and optional network gateways run separately. Browser access to the gateway carries the privileges of the account running AW. See [access boundaries](security.md) before enabling remote access.

## What happens when you open a session

1. **List.** The browser requests `GET /api/native-sessions` for one backend. `WorkbenchOrchestrator.listNativeSessions` combines native metadata with AW names, pins, launch settings and task associations. Projects can combine several catalogs by working directory. Listing sessions leaves interactive terminals unopened.
2. **Open.** `POST /api/native-sessions/open` resolves a saved session or creates one. The orchestrator finds or creates the directory's project record and a task binding. For a native session, `workspaceKind` is `native` and `worktreePath` holds the actual directory. Two sessions in that directory share filesystem changes. No branch is created.
3. **Attach.** The web terminal sends `terminal.open` with the AW task ID over `/ws`. `TerminalManager` reuses a live handle or resolves launch arguments, working directory and environment, then starts the selected executable with `node-pty`.
4. **Interact.** The browser renders xterm.js and sends input and size changes. The host maintains a headless terminal so a returning viewer can receive a screen snapshot and then live output. A Shell pane has its own PTY. Views of the same terminal share input, output and one grid. Background desktop tabs request `preserveSize` on attach. A focused desktop marks its own open and resize requests with `fitViewport` and checks the first size response for layout changes during startup. While that viewer is connected, the host ignores unmarked resize requests from older tabs. Another focused pane can take over sizing. On a managed upgrade, existing connections use the updated resize handlers without restarting the PTYs.
5. **Observe.** Working and waiting transitions feed the activity channel. Badge subscribers receive counts and the activity and session IDs of unmuted Codex approvals. A tab without the live request can use these IDs to open the session. Only the original approval connection can respond to its ticket. Opening the activity panel requests entries. Closing a pane detaches that view. Stopping the process, deleting a native conversation and closing a view have [different effects](session_native_direction.md).

Mix takes a separate path after folder selection. A room owns a speaker queue, message history and member CLI session IDs. The browser subscribes to the room and each speaking turn runs a CLI command. See [agent integrations](adapters.md).

## Interfaces

The table lists representative routes implemented in `apps/server/src`. The shared message definitions live in `packages/protocol/src`.

| Surface | Transport | Responsibility |
| --- | --- | --- |
| Browser and capabilities | `/`, `/mobile/`, `/api/health`, `/api/runtime/config` | Serve the web build and report feature availability and configuration. |
| Sessions and organization | `/api/native-sessions`, `/api/session-board`, `/api/session-graph`, `/api/handoffs` | Discover sessions, apply metadata changes and track handoff delivery. |
| Note Board | `/api/note-board`, `/api/note-board/:id` | Return summaries on entry, fetch session references with `?linksOnly=1` or load details on expansion. SQLite stores notes and pins. Selecting a session opens the shared session pane. |
| Agent CLI and Shell | `/ws`, `/api/sessions/:id/shell/layout`, `/api/sessions/:id/shell/selection` | Stream terminal data, manage the layout and check a command's destination. |
| Activity and approvals | `/ws?activity=1`, `/api/activity`, `/ws/voice` | Send activity metadata, update read and mute state, and handle eligible Codex decisions. |
| Mix | `/api/mix/:id`, `/ws/mix/:id` | Read and update rooms, then follow replies. |
| Study Docs | `/api/docs`, `/api/docs/mode`, `/api/docs/:id`, `aw docs` | Save completed text, manage revisions and read scoped previews. The CLI and gateway share a local SQLite index and immutable Markdown files. |
| Side Chat and Study | `/ws/side-chat/:id`, `/api/sessions/:id/learn/:requestId`, `/api/sessions/:id/study-note`, `/api/sessions/:id/study-notes` | Sample a Codex thread, match a lesson reply or manage session notes. The original single-note route stays available. The collection serves short previews and loads extra files by ID. |
| Pull requests | `/api/pr/list`, `/api/pr/detail`, `/api/pr/review-status`, `/api/pr/tags`, `/api/pr/link` | Read public PR data and maintain local tags and links. |
| Media and export | `/api/captures`, `/api/backups/:agent` | Manage the gallery and build private archives on demand. |

## Saving a session answer

The web app loads the Docs reader on demand. With automatic saving off, the gateway has no Docs activity subscription. Enabling a session uses existing activity transitions. A working session followed by a completion can trigger an offer or a bounded read of the native transcript. The reader examines at most the last 4 MiB of Codex or Claude Code JSONL, starting with 64 KiB. OpenCode uses public text parts in its local v2 database. Saving does not inject commands into the terminal.

The local `aw docs` commands share the same storage implementation. A short-lived filename notifies the gateway of CLI writes or an explicit open request. The gateway forwards the document ID to matching connected sessions using `docs.notice`. No document contents travel in the notification. Readers can refresh the list if a notification is missed. Explicit discussion uses the existing checked prompt path.

## Reviewing changes before commit and push

`aw check` selects the index when nonempty, otherwise the working changes. It hashes the repository, branch, parent, sorted paths, modes and contents. The CLI writes a single private report per session beneath the document root. Reports contain paths, the suggested message, step results and timings. Raw test output and diffs stay out of them. These transient reports are excluded from document backups.

The existing document watcher forwards a change notice to the matching terminal. The lazily loaded **Dev → Checks** panel reads the latest report on demand. Expanding **Customize checks** loads the repository settings and npm script names. Saving validates the configuration and its revision, then writes the ignored project file without executing scripts. No check runner, background scan or periodic request runs on session open. The optional verification step executes trusted npm scripts from the CLI in a temporary export. The gateway never accepts test commands.

Before approval, the panel shows the selected files and excluded changes separately. The CLI resolves one destination from local tracking configuration and records a digest of the destination without storing the push URL. Approval uses an authenticated request scoped to the task, report ID, snapshot and displayed push target. The gateway independently resolves the repository, configuration revision and destination. It serializes approvals for a repository, uses literal paths when staging is necessary and verifies the staged bytes. With a remote, it verifies the resulting tree, parent and branch before pushing the exact commit to the displayed branch. With no remote, approval creates a local commit only. A failed push leaves the commit intact. Manual copies rely on the user to check the current index and destination.

## Loading a pull request

1. **Find a PR.** `GET /api/pr/list` returns rows for the current page. A number or URL uses `GET /api/pr/lookup` to find a row without marking it viewed. Title search, personal tags and viewing history use local SQLite data.
2. **Fill in review decisions.** The browser can show titles before requesting `GET /api/pr/review-status` for up to 100 numbers. The gateway checks three review filters against GitHub when the request budget allows. Missing, conflicting or stale matches leave the decision unknown.
3. **Open the overview.** `GET /api/pr/detail` with `live=1` checks the overview and records the visit. Opening Files, Comments, Commits or CI requests just the sections for that tab. If the revision changed, refresh the overview before loading those sections.
4. **Link a session.** `POST /api/pr/link` associates a repository and PR number with a backend and native session ID in AW. This operation leaves the checkout and the remote PR unchanged.

`apps/server/src/pullRequests.ts` shares concurrent reads for the same cache key and reuses saved responses when GitHub returns HTTP 304. CI can change even when the head commit stays the same, so its results have their own cache entry. The [PR database](data_model.md#additional-files) also holds personal tags and links.

The lazy Review panel is available from a session, a terminal selection or the PR diff. It shares the PR database, revision cache and file requests. The CLI resolves the reviewed revision using the same overview cache as the gateway. Saving an explicit PR writes the draft and session link in one transaction. The existing Docs watcher sends updated links with the draft notice so the open session can select the new card without polling. The gateway checks the head and base revisions and validates the requested diff lines before a jump or submission. Optional direct submission uses a short-lived in-memory connection and sends one confirmed batch to the selected public PR. A pending review marks cards Added and a published review marks them Submitted.

**Save original** reads completed assistant replies on demand, using the same bounded transcript reader as Docs. It looks back up to six replies within the last 4 MiB for file-backed sessions and uses the latest available answer for OpenCode. Only explicitly labelled comments are returned. A key identifies the text and location for CLI saves. **Save as is** takes the selection directly. Neither path calls the model or starts background polling. Drafts with an old or missing location cannot pass the submission check.

## Restart boundaries

The browser exchanges its saved credential for a short-lived ticket when connecting or reconnecting a WebSocket. Each gateway keeps up to 256 unused tickets in memory and consumes each ticket once. This adds one HTTP round trip at connection time. Terminal input, output and scrolling use the existing connection. When upgrading from an earlier build, reload the managed gateway with `aw restart` before refreshing the browser so the new ticket endpoint is available.

`apps/cli/src/managedGateway.ts` creates the session host once. A managed restart prepares a candidate router against that host, checks it with an authenticated configuration request and switches new traffic only after the check succeeds. Existing WebSockets keep their handlers. Retired routers finish outstanding HTTP responses.

| Operation | What changes | What survives |
| --- | --- | --- |
| Reload a browser tab | Frontend code and connections | Running PTYs, saved browser preferences and host data. Unsaved UI state can disappear. |
| `aw restart` | Managed HTTP routes and handlers for new sockets | Existing connections, terminal processes and buffers, Shell layouts, activity state and Mix workers. |
| `aw restart --cold` | Replaces the managed session host and router | Saved AW and native data. Live terminals and in-memory layouts end. |
| Stop a foreground `aw serve` | Ends that independent process | Saved data. Managed service commands target a different instance. |

Changes inside the host, including terminal process management, need a new host to take full effect. A new router must tolerate a retained host from an earlier build. For example, Backup reads saved activity from disk when the host lacks the in-memory snapshot callback. A running pre-reload service needs one planned cold restart to adopt the managed host.

## Code map

| Location | Start here |
| --- | --- |
| `apps/cli/src` | `index.ts` dispatches commands. `service.ts` controls the systemd user service. `managedGateway.ts` implements reloads. |
| `apps/server/src` | `index.ts` defines `createSessionHost`, `prepareGateway` and `TerminalManager`. Feature modules register routes or integrate with the host. |
| `apps/web/src` | `main.tsx` coordinates catalogs and views. `NativeTerminalWorkspace.tsx` owns the interactive session pane. Large views load on demand. |
| `packages/core/src` | `orchestrator/` binds tasks to sessions. `integrations/` reads native state. `mix/` owns discussions. `storage/` owns the catalog, captures and exports. |
| `packages/protocol/src` | Shared types and update rules for boards, graphs, handoffs, terminals, approvals and feature data. |
| `packages/adapters/src` | Backend registrations and earlier structured task runners. Native terminal launch is handled in the server. |
| `apps/cli/mobile` | Optional Go gateway for private remote access. |

The separate project/task routes still contain the earlier worktree, diff, snapshot and delivery workflows. The current Projects view groups native sessions. The PR view reads public pull requests and links them to sessions. Neither view automatically stages or publishes changes.

[UI behavior](design.md) · [Technology and configuration](tech_stack.md) · [Development and checks](implementation_plan.md)
