# Data storage and recovery

Use this page to find where a setting lives and what a private backup can recover. The gateway and the browser can be on different devices. The directory containing a project is a third location with its own backup needs.

## Host storage

The active store factory creates a `LocalStore`. The default catalog path is `~/.agent-workbench/store.json`. Set `AGENT_WORKBENCH_STORE_PATH` to change the file path. In the table, `S` means that full path and `D` means its parent directory.

| Location | Contents | Settings backup |
| --- | --- | --- |
| `S` | Projects, project pins, task bindings, session preferences, Board, Graph, handoffs, prompts and saved Shell commands | `workbench/store.json` |
| `S.bak` | Previous catalog copy for local recovery | Excluded |
| `S.activity.json` | Up to 100 finished or failed activity records, read state and muted session keys | `workbench/store.json.activity.json` |
| `S.mix.sqlite` | Rooms, members, member defaults, tasks, conversation history and queue state | `workbench/store.json.mix.sqlite` |
| `S.pr.sqlite` | Repositories, cached PRs, saved labels, tags and session links | `workbench/store.json.pr.sqlite` |
| `S.note-board.sqlite` | Personal notes, custom columns, checklists, updates and session references | `workbench/store.json.note-board.sqlite` |
| `D/notes/<backend>/<session-id>.md` | First Markdown note for a native session | `workbench/notes/` |
| `D/notes/<backend>/<session-id>/` | Additional Markdown files and the `index.json` list of IDs, titles, pins and manual positions | `workbench/notes/` |
| `D/docs/index.sqlite` and `D/docs/projects/<folder-hash>/<uuid>.md` | Study Docs metadata, version history, automatic saving modes and Markdown | `workbench/docs/` |
| `D/captures/` or `AGENT_WORKBENCH_CAPTURE_DIR` | Capture settings, index, pins, previews, images and recordings | `workbench/captures/` |
| `~/.agent-workbench/{uploads,patches,snapshots,reports}/` | Clipboard images and artifacts from earlier workflows | Matching image, patch and Markdown files only |
| `~/.agent-workbench/gateway-service.env` | Managed service configuration, including private connection data | Excluded |

For example, setting the store path to `/data/aw/catalog.json` places PR data at `/data/aw/catalog.json.pr.sqlite` and notes in `/data/aw/notes/`. Archive paths still use `store.json`. Follow the custom path instructions in the archive when restoring.

**Settings → Uploaded screenshots** scans `~/.agent-workbench/uploads/<project>/<task-id>/` on demand. Project choices correspond to upload folder names, which can be shared by projects with the same name. The age filter uses the file modification time at the scan. The gateway keeps up to three previews in memory for five minutes each. Confirmation applies only to unchanged clipboard images from that preview. Cleanup skips links and leaves folders, messages and Capture files in place. Download a backup first if you want to keep a copy of the images.

### Catalog relationships

- A project records a directory. A task references its project and backend. For a native session, `agentSessionId` links to the original CLI conversation, and `worktreePath` records its working directory. See [session identities](session_native_direction.md#which-id-should-i-use).
- `sessionCustomizations` is keyed by backend and session. It holds display and launch preferences. `launchDefaults` holds per-agent choices for new sessions, including the remembered Codex model and reasoning effort.
- `sessionBoards` and `sessionGraphs` separate agents. Graphs hold Stacks, positions, dependencies and tags. Handoff records track draft revisions and delivery state. Project pins use the folder path.
- `prompts` and `shellCommands` are separate libraries. A personal Skill is a file in the corresponding CLI profile.
- Older project tasks may also have events, approvals, diffs and snapshot records. These records cannot reproduce a live PTY or replace a native transcript.

Writes to the catalog are queued in the process. AW writes a temporary file and renames it into place. The reader can recover a valid JSON prefix with trailing data or use a readable backup copy. `GET /api/storage/status` reports file statistics and the last recovery. The backup copy covers only the catalog.

### Additional files

**Activity.** The activity center stores identifiers, titles, timestamps, outcomes, read flags and mute preferences. It coalesces writes. An export can take the current saved-state representation from memory before the next write. A retained older session host falls back to the file. Working states and outstanding approval requests stay in memory.

**Mix.** `rooms` holds state and catalog metadata. `messages` is indexed by room and sequence. `member_defaults` stores connection and model choices. A room update can append messages and advance the queue in one transaction. The catalog can show counts without reading every message. Existing discussion events can populate a room on first open.

**PR.** `repos` holds folder and label selections. `pulls` holds list metadata, GitHub review status and viewing history. `cache` holds response data, validators and timestamps. `links` pairs a repository and PR number with a backend and session ID. `pr_tags` defines names and icons. `pr_tag_links` assigns them to PRs. `review_drafts` indexes local cards by repository and PR number. Each card records its file, diff side, line or range, revisions, stage, pin and optional originating session. Original text saved without a location uses an empty path and line zero until edited. Original links to an older commit retain that commit for revision checks. `review_versions` retains the latest 20 saved texts and locations per card. A revision counter guards concurrent edits. Deleting the database also loses personal tags, links and review drafts. GitHub authorization stays out of this file.

**Note Board** uses one database per Workbench store, created on first use. The `columns` and `notes` tables preserve display order. Each note stores its Markdown, priority, due date, checklist, pin and optional session references. The `comments` table stores dated updates. New notes and edits move to the front of the column below pinned cards. When an older database first gains pin support, each column is ordered once by the most recent update. The browser stores the layout in `agent-workbench.note-board-layout`. Deleting a note removes its updates and links. Session history and Study notes have independent lifetimes.

**Study notes.** The gateway derives each path from the task. An absent index implies the original note with ID `main`. An empty array records the deletion of all cards. Mix keeps its original note on the task. Extra notes use server-generated UUIDs as filenames. Renaming, pinning and ordering change only the index. Pinned cards appear first. Each group uses manual positions when set and falls back to the last save time. The card list reads up to 768 bytes from each Markdown file. Expanding a card loads its full content. Saves include the previous content revision. A conflicting write returns HTTP 409 so the user can preserve a draft. The limit is 8 MiB per file. Open an old browser note at its original address to migrate it.

**Study Docs.** Documents retain the original agent, native session ID and resolved working directory. Session and project filters select from a shared host library. The CLI and gateway write a new Markdown file before publishing its checksum and metadata in a SQLite transaction. Edits check the current version. The last 20 revisions are retained. The backup uses its database snapshot to identify the files to include. Restore the tree together with private permissions on every directory. Use the editor or `aw docs update` to change a document so its checksum stays current.

On creation, SQLite matches the current revision's exact Markdown checksum within the same agent, session and working directory. Source fingerprints and additional `reply_links` preserve the association after edits. Title matching trims outer spaces and ignores ASCII case. A title conflict requires an explicit update with the current version or a separate numbered document. Unattended saving uses the numbered option. The transaction repeats these checks to handle simultaneous saves from different clients.

## Native profiles

| Agent | Default source | Files eligible for export |
| --- | --- | --- |
| Codex CLI | `CODEX_HOME` or `~/.codex` | Active and archived rollout JSONL, history, session index, selected tables from the newest numbered state database and personal Skill definitions |
| Claude Code | `CLAUDE_CONFIG_DIR` or `~/.claude` | Project transcripts including subagents, session indexes, matching project memory Markdown, history and personal Skill definitions |
| OpenCode | `OPENCODE_DB` or the OpenCode database under the XDG data directory | Selected session tables, matching attachment blobs and personal Skill definitions from the configuration directory |

An exported Skill includes its top-level `SKILL.md`. Back up any supporting scripts, templates and assets separately. The database table allowlists are in `packages/core/src/storage/backupDatabase.ts`. AW snapshots its own dedicated databases and copies only selected data from native databases. The archive's native SQLite files are partial exports. Use the supplied SQL with a matching initialized copy as described in `RESTORE.md`.

## Browser and process state

| State | Lifetime and recovery |
| --- | --- |
| Learn lessons, annotations and progress | IndexedDB `aw-learn-v1`, stores `lessons` and `rooms`. Included in `browser.json` for the exporting browser and origin. |
| Favorites, session opening options, card expansion, sidebar visibility, PR filters and order, desktop and mobile zoom, approval preferences | Selected localStorage keys in `apps/web/src/browserBackup.ts`. Browser restore adds missing entries and preserves existing values. |
| Login tokens, pending prompt transfers, Shell focus and unsent input | Excluded from browser export. A different device or address may need a new connection. |
| Study Docs selection and reading position, Study Notes card expansion, view modes, reading positions, text selections and panel width, plus the open desktop Questions list | Tab-scoped sessionStorage. Contains IDs and view state only. Excluded from browser export. Markdown files remain on the Workbench host. |
| Side Chat exchanges and temporary Auto Yes choices | Held by the current UI. Reloading clears them. |
| Terminal screens, Shell layouts and names, running jobs and pending decisions | Live host state. A managed router reload can retain it. A full shutdown ends processes. Mix can recover saved discussion state. |

## Making and checking a backup

1. Save changes, wait for active work to settle and open **Settings → Backup → Download backup**. Choose a file on the browser device if prompted. The filename uses the selected agent and local time. The archive covers all supported agents.
2. AW sends selected browser data to the gateway, assembles a private temporary `.tar.gz` file and reports progress. The download is single-use. An unclaimed archive expires two minutes after it becomes ready.
3. Extract into a new private directory. Check `manifest.json` for the creation time, file sizes and skipped paths. Follow the included English `RESTORE.md` for the exact files present. Preserve the destination before replacing data.
4. Restore the host files with AW and relevant CLI services stopped. Keep original IDs and paths where possible. After restarting, import `browser.json` through **Restore browser data** at the destination address and refresh.
5. Verify a conversation, a note, a PR link, a tag and a lesson. Check the original CLI if a conversation is missing.

**The archive is unencrypted.** Dedicated credentials, project directories and running processes are excluded. Prompts, transcripts, commands, notes, cached responses and captures may still contain private information. See [security](security.md) and [backup tests](implementation_plan.md).
