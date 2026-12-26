# Agent integrations

The picker exposes **Codex CLI**, **Claude Code**, **OpenCode** and **Mix**. The first three open native interactive terminals. Mix coordinates separate Codex and Claude Code conversations in a group. The installed CLIs supply authentication, provider settings and model access.

## Four integration paths

| Choice | Catalog and identity | When a terminal or turn starts |
| --- | --- | --- |
| Codex CLI | `codex app-server --listen stdio://` provides thread metadata and creation. The thread ID is the conversation key. | AW resumes the thread with its directory, using a shared daemon when available in Auto mode. |
| Claude Code | The project JSONL index supplies the native UUID and directory. AW allocates a UUID for a new session. | First launch uses `claude --session-id <id>`. Later opens use `claude --resume <id>`. |
| OpenCode | Read-only SQLite metadata identifies top-level sessions. AW allocates a `ses_…` ID for a new session. | `opencode -s <id>` opens the selected ID in its directory. OpenCode owns its background service. |
| Mix | `brainstorm-mix` is the stable AW backend ID. The AW task identifies a room. Each member can have its own CLI conversation. | A queued turn starts a child process in the group directory. Opening the group reads its state. |

### Codex CLI

- `CODEX_CLI_COMMAND` selects the executable. `CODEX_HOME` selects its profile.
- `packages/core/src/integrations/codexRpc.ts` pages through `thread/list` in batches of 100 and caches catalog requests for five seconds. Known AW bindings missing from the list get an archive check and, where needed, a metadata lookup. Opening a thread uses `thread/read` with turns omitted.
- New sessions use `thread/start`, assign a temporary native name and unsubscribe so the interactive client can resume the saved thread. Custom display names stay in AW.
- `apps/server/src/codexTerminal.ts` builds the resume command. Auto checks the shared socket, can request daemon startup and falls back to regular resume when unavailable. Explicit Proxy or Direct uses `--no-daemon`. A model and reasoning effort can be passed on launch. Suggestions come from the local model cache.
- The shared connection enables eligible command approvals and experimental Side Chat. Side Chat checks the latest main turn and calls `thread/sample`. Using it requires a compatible daemon and an existing turn. It consumes model usage without adding a main turn. Learn can use this same path.
- Confirmed deletion calls the installed CLI after the active-task and writer checks. Closing a view never requests deletion.

### Claude Code

- `CLAUDE_CODE_COMMAND` selects the executable. `CLAUDE_CONFIG_DIR` defaults to `~/.claude`. `claudeSessions.ts` indexes project transcripts and updates cached metadata as files change.
- AW manages the network choice. Claude Code supplies provider and model configuration. Its own slash commands, tools and permission flow remain available.
- Graph handoffs use the selected conversation's native inbox on supported systems. A successful socket write means queued. Receipt and reply require matching transcript evidence. An uncertain delivery is kept for review.
- Confirmed deletion removes the selected transcript and its associated subagent history. It leaves the working directory intact.

### OpenCode

- `OPENCODE_CLI_COMMAND` selects the executable. `OPENCODE_DB` overrides the default `$XDG_DATA_HOME/opencode/opencode.db`, normally `~/.local/share/opencode/opencode.db`. Changes to the database and its write-ahead log invalidate the catalog cache.
- The v2 integration also recognizes older `session` metadata. Richer features depend on the available tables. Discovery does not start the interactive application.
- A network override or `provider/model` selection requests `--standalone`. AW merges a selected model into the child process's `OPENCODE_CONFIG_CONTENT`. Existing conversations may retain their native selection.
- Confirmed deletion uses `opencode session delete <id>` and checks the result. Stopping a managed terminal leaves the independent native service under OpenCode's control.

## Connections and personal Skills

`sessionLaunch.ts` validates native launch options. `mixNetwork.ts` builds an environment for the child. Auto uses available proxy settings. Proxy requires a configured proxy. Direct removes standard proxy variables for that child. These choices affect new processes. An existing CLI or provider may have its own configuration.

The Skills editor manages personal definitions at `skills/<name>/SKILL.md` under the Codex or Claude profile, or the OpenCode configuration directory (`OPENCODE_CONFIG_DIR`, otherwise the XDG config path). Deleting a Skill removes its directory after confirmation. The gateway can install or update the bundled `aw-capture` definition when Capture is enabled. Customized copies are preserved.

## Mix and handoffs

Mix runs one speaker at a time per room. The queue uses ordered discussion, direct mentions, quoted replies and assignments. A configured follow-up limit bounds automatic replies. The member prompt includes relevant recent messages and its assignment.

- Codex uses `exec` with JSON output and a read-only sandbox request. Later turns can resume the member thread and reuse a selected model.
- Claude uses print mode, streaming JSON, plan permissions and the Read, Glob and Grep tools. It starts with a dedicated UUID and resumes it on later turns.
- Each member has independent connection settings. `AGENT_WORKBENCH_MIX_TIMEOUT_MS` sets the per-turn timeout, normally 180,000 ms. `AGENT_WORKBENCH_BRAINSTORM_TIMEOUT_MS` is the older fallback.
- `/status` and `/model` in Mix use member status and configuration. A member reply invokes its CLI. Provider usage depends on that CLI.

Graph handoffs connect existing sessions within **one** supported backend. Codex uses its message queue and Claude uses its inbox. Review prepares a draft. Selecting Auto can send immediately and on later moves to Done. A target's reply may consume model usage. OpenCode and Mix do not provide this Graph delivery path.

## Extending the integration

Start with `packages/protocol/src`, `packages/core/src/integrations` and `WorkbenchOrchestrator`. Check the picker, Settings, project aggregation, terminal launch, questions, activity, deletion, Notes, Skills, Capture and Backup separately. Registering a class in `packages/adapters` alone cannot supply these behaviors.

[Earlier adapters](gemini_parity.md) · [Session lifecycle](session_native_direction.md) · [Test matrix](implementation_plan.md)
