# Native session lifecycle

A saved conversation, a running process and a pane can have different lifetimes. For example, two browser tabs can display one running Codex process. Closing both tabs can leave that process running. After a full host shutdown, the CLI can still resume a saved conversation, but its previous terminal screen and unfinished input are gone.

## Which ID should I use?

| Identifier | Example use |
| --- | --- |
| Backend ID plus native session ID | Find the original conversation, its customization, Board card, Graph position, PR links and note. |
| Workbench project ID | Find the local directory registered for a task. Separate subdirectories can have separate project records. |
| Workbench task ID | Open a terminal, ask for its questions or address a session route such as `/api/sessions/:id/study-note`. |
| Shell pane ID within the task | Choose the actual shell process for a selected command. |
| Mix task ID | Address the room. Each member can also have a distinct native CLI session ID. |

A catalog entry can exist without an AW task ID. The first open binds it to a task. The same visible title can belong to several conversations. Always match by ID and backend.

## Opening and attaching

```mermaid
sequenceDiagram
    participant UI as Browser
    participant GW as Gateway
    participant AW as Orchestrator
    participant CLI as Native CLI or catalog
    UI->>GW: GET /api/native-sessions
    GW->>AW: List and decorate metadata
    AW->>CLI: Read session index
    GW-->>UI: Sessions with optional task IDs
    UI->>GW: POST /api/native-sessions/open
    GW->>AW: Resolve backend, session and directory
    AW->>CLI: Resolve existing ID or prepare a new session
    AW-->>GW: Save or reuse AW task binding
    GW-->>UI: Task with working directory
    UI->>GW: terminal.open with task ID
    alt Live Agent CLI
        GW-->>UI: Attach to existing screen
    else No live process
        GW->>CLI: Launch in the resolved directory
        GW-->>UI: Attach to new terminal
    end
```

The diagram shows the common path. New Claude Code and OpenCode IDs can be allocated before the CLI saves a conversation. Codex creates its thread through the app-server first. Catalog lookup does not require a running interactive terminal.

- Creating a folder is an explicit part of final session creation. Browsing and cancelling leave missing directories alone.
- Resuming uses the directory recorded for the conversation. A custom AW name changes the label. It does not move the folder or rename the native history.
- Existing-session opens in flight are coalesced. The terminal manager checks for a live process again after asynchronous launch preparation, so concurrent viewers can share it.
- **Auto**, **Proxy** and **Direct** affect the next process launch. Saving a new model or connection preference cannot alter the environment of an existing process. See [launch behavior](adapters.md).

## What does closing something do?

| Action | Result |
| --- | --- |
| Close a session pane, change PRs, navigate away or lose the connection | Detaches the view. A managed CLI can keep running. |
| Reopen a live session in a second tab | Both viewers control the same process. Input from one can affect the other. |
| Collapse Shell | Hides the Shell workspace and retains its processes. |
| Close a Shell terminal with **×** | Ends that Shell for all viewers of the session. |
| Stop Agent CLI | Stops the managed CLI. Saved native history remains available for resume. |
| Unlink a PR | Removes that local association and keeps the conversation. |
| Confirm **Delete** on a native session | Requests permanent deletion of native conversation data, including applicable child history. |
| Delete a Mix room | Removes its AW discussion and tasks. The individual native member conversations remain. |

A native deletion needs the exact ID. Codex checks for active work and releases an eligible idle writer before calling the CLI. If another process holds the conversation open, inspect it there before retrying. Successful deletion also cleans up associated AW task records, activity entries and PR links. Manage separately stored files and browser data independently.

## Finding the right failure boundary

- **Missing from the list** — Check the selected agent, filters, executable and profile used by the gateway. Refresh the catalog. A different user or profile can expose a different set of sessions.
- **Listed but cannot open** — Check the original directory and the native ID. An AW label alone cannot reconstruct missing native history.
- **Opens with the previous launch settings** — Check whether a live process is being reused. Save work before stopping it.
- **Feature missing after an update** — Refresh the page and review the [restart boundaries](architecture.md#restart-boundaries). A managed reload keeps the old host objects.
- **Different preferences on another device** — Check the [storage map](data_model.md). Clients connected to the same gateway share its catalog. Each browser profile keeps separate preferences for each origin.

[Architecture](architecture.md) · [Agent integrations](adapters.md) · [User workflows](product.md)
