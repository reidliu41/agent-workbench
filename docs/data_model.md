# Data Model

## Storage

Default storage is a local JSON store:

```text
~/.agent-workbench/store.json
```

The shared catalog keeps task metadata and organization settings. Mix stores its message history separately.

## Core Entities

### Project

A registered local git repository.

Fields:

- id,
- name,
- path,
- defaultBranch,
- createdAt,
- updatedAt.

### Task / Session

A durable agent session.

Fields include:

- id,
- projectId,
- backendId,
- title,
- status,
- agentSessionId,
- agentSessionKind,
- agentSessionOrigin,
- baseBranch,
- modeId,
- worktreePath,
- worktreeBranch,
- branches,
- legacy discussion configuration when present,
- timestamps.

Mix groups reference a project directory without creating an implementation worktree.

### Event

Append-only record of session activity:

- messages,
- actions,
- approvals,
- terminal state,
- diff updates,
- legacy discussion rounds and participant responses,
- apply patch/snapshot/delivery actions,
- errors.

### Mix history

The backend ID `brainstorm-mix` remains stable for existing links, names, boards and graphs. On first open, Mix imports prior user messages, participant responses and round summaries from saved events. It leaves existing transcript files in place.

The private database defaults to `~/.agent-workbench/store.json.mix.sqlite` and follows the configured store path. The rooms table holds the folder, roster, CLI session IDs, context cursors, queue, automatic reply budget, tasks and edit revision. The messages table is indexed by group and sequence. Message inserts and queue updates share a transaction. The catalog reads timestamps and counts without loading message bodies.

The selected group receives a snapshot and live updates through its own authenticated WebSocket. Earlier messages load on demand. Only finished replies advance a member's native session cursor. Interrupted turns stay paused until the user continues or stops them. Deleting a group clears its Workbench records and leaves native CLI histories in place.

### Diff Snapshot

Stored view of changed files and patch text for a session.

### Session Snapshot

Named restore point with:

- label,
- optional description,
- timestamp,
- patch path/content metadata.

### Delivery Entry

Derived from session action events:

- add,
- commit,
- push,
- draft PR,
- compare URL fallback,
- branch,
- commit sha,
- remote,
- status.

## Branch Semantics

Each implementation session owns one real branch checked out in one isolated Workbench worktree.

Delivery operates on the session worktree branch. Apply Patch is an advanced fallback for moving reviewed changes into another branch.

## File Uploads

Clipboard images are saved under Workbench-controlled upload storage and inserted into prompts as file references.

## Reliability

Storage should preserve enough state to recover after restart:

- projects,
- sessions,
- events,
- diffs,
- snapshots,
- delivery history.

Queued active process state is runtime state and should not unexpectedly continue after a deliberate stop/remove.
