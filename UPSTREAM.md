# Upstream sync ledger

## Snapshot

- Upstream: `reidliu41/agent-workbench`
- Branch: `main`
- Synced commit: `6ed4395832fd5c7b6e49b7c00f458781cb1118c7`
- Reviewed range: `6c32a11..6ed4395`
- Madronis integration baseline: `2977898`

The port retains the Madronis `mad-core-ux` React 19 and Tailwind v4 purple theme, the native Mad Hermes adapter, sessions, profiles, skills and UI, and the existing gateway authentication and path hardening. Activity Center tracks managed and external Codex, Claude Code, OpenCode, and profile-scoped Mad Hermes sessions, and follows the local Brainstorm Mix session runner. Upstream `MixRooms` P2P rooms and their lifecycle hooks are intentionally omitted with `fa333ad`. The managed gateway preserves the session host across live restarts and requires an explicit cold restart for legacy services. All additions use TypeScript or React and existing dependencies.

## Commit-by-commit disposition

| Commit | Upstream change | Madronis integration |
| --- | --- | --- |
| `2da5ca4` | v0.3.3 native CLI libraries and session workflow improvements | Previously ported in `d551cd8`. Native search, activity, favorite folders, skills and shell controls are retained. |
| `30b1366` | v0.3.4 OpenCode integration and unified agent controls | Previously ported in `ffb662a`. OpenCode support and current Madronis controls are retained. |
| `fa333ad` | v0.3.5 Go mobile proxy, self-signed HTTPS access and Mix P2P rooms | Intentionally omitted. Preserves the single-runtime TypeScript architecture and strict loopback/Bearer-auth security posture. No extra listener or exposure path is added. |
| `b524b1f` | Upstream logo asset update | Intentionally omitted to preserve Madronis `mad-core-ux` branding. |
| `6348ff2` | v0.3.6 Codex reliability and session captures | Ported. Keeps the Codex history bridge and sanitized process environments; coordinates deletion with active terminals. Adds bounded private capture storage, Bearer-authenticated REST routes, strict task/capture IDs, authenticated blob media URLs, and capture UI for Claude, Codex, OpenCode and Mad Hermes. Hermes profiles have distinct scopes. |
| `2c85786` | v0.3.7 side-by-side session workspaces | Ported with `SessionPane`, a chooser, independent terminal state and a workspace split toggle. Closing a pane does not stop its session. |
| `e725fc0` | Auto-approval bypass, voice approvals and Side Chat subshell spawning | Intentionally omitted pending a dedicated security policy design. No silent prompt auto-approval, voice authorization or background side-channel execution is introduced. |
| `aad86c1` | Learn whiteboard lessons and guided subshell activity | Intentionally omitted with `e725fc0` pending a dedicated security policy design. Study notes are ported separately without the whiteboard runtime. |
| `d3514bb` | Upstream branding GIF update | Intentionally omitted to preserve Madronis branding and avoid unrelated binary assets. |
| `5343290` | Persistent Study Markdown notes and terminal history scrollbar | Notes ported: bounded Markdown files, revision conflicts, Bearer authentication and backend-derived confinement. Includes Mad Hermes profiles. Preview uses a lightweight React renderer without remote resource loading or a new Markdown package. Existing terminal history behavior is retained. |
| `be35b3a` | Local backups and new-session board options | Ported. To-do placement follows newer activity while preserving deliberate ordering; new sessions can select a lane. Backup export is bounded JSON with recursive credential redaction, private file permissions and no cookie/token download flow. The upstream archive dependency and out-of-scope browser/Learn/P2P payloads are not introduced. |
| `65eed8c` | Create missing directories during new-session launch | Ported with fail-closed validation: absolute paths only, no null/control bytes, no `..`, bounded total and missing depth, one-directory-at-a-time creation, and rejection of symbolic-link or non-directory components. Browsing a missing path never creates it. |
| `843c3f5` | Projects view, cross-agent grouping and split-pane refinements | Ported. Normalized `cwd` grouping spans Claude, Codex, OpenCode and Mad Hermes, including profile-aware session identity, with `mad-core-ux` styling and split comparison actions. |
| `6c32a11` | Global Activity Center and session-preserving gateway reload | Ported. Adds Bearer-authenticated read/mute updates, a bounded private activity journal, managed PTY and external Codex turn tracking, and profile-scoped Hermes entries. Activity Center tracks Codex (managed and external), Claude Code, OpenCode, and Mad Hermes (profile-scoped), plus the local Brainstorm Mix session runner. Upstream `MixRooms` P2P lifecycle hooks are intentionally omitted alongside `fa333ad`; no P2P listener, proxy, or exposure path is added. Codex turn metadata is read from the local SQLite index without transcripts or commands. The managed gateway stages a replacement router, preserves existing PTYs and WebSockets, closes every previous listener when the address changes, and rolls back on failed binding. Restart requests use a private owner-only rendezvous with no network route or executable input. |
| `6ed4395` | Sidebar board shortcuts and remembered new-session preferences | Ported. Adds a scrollable sidebar session menu with **Move on Board** lanes for To do, Doing and Done, including Mad Hermes profile sessions, and synchronizes Board and Graph in place without extra polling or terminal restarts. New-session split and lane preferences are stored in private browser storage and accepted only when they exactly match strict allowlists, so tampered values cannot select an unknown backend or board lane. Upstream browser-check scripts are not copied; equivalent regression coverage lives in `apps/web/src/testing/board-graph-dialogs.test.tsx`. |

## Security boundaries

- The existing `/api/*` Bearer middleware covers activity, captures, notes and backups. Activity actions accept only strict UUIDs and reject unknown fields. Public health output does not disclose storage paths.
- Activity entries project only title, backend, profile, native session ID, timestamp, state and read/mute flags. Commands, prompts, paths and terminal output are never stored. Persisted state is capped at 100 history rows and 1 MiB, opened with `O_NOFOLLOW`, validated on load and written with `0600`.
- Codex external activity reads only bounded turn status columns from `thread_history_1.sqlite` in read-only mode. It refuses symlinked directories, index files, and companion files, never reads transcript text, never launches a CLI and ignores unknown session IDs.
- Capture artifacts are indexed by opaque UUID, scoped by validated backend and native session identity, kept below the configured capture root, and limited per artifact and by aggregate quota. Symlinked or hard-linked media and directories are rejected.
- Notes use backend-derived IDs and a private notes root. Clients cannot supply filesystem paths, raw note content is bounded to 8 MiB, and saves are revision checked.
- Backups read only the configured Workbench state file, apply recursive credential redaction, reject linked inputs and destinations, and write private output through an exclusive descriptor. No arbitrary source path is accepted from the browser.
- New-session and navigation preferences are treated as untrusted browser input. Stored lanes must match `SESSION_BOARD_COLUMNS`, stored backends must match the known agent allowlist, and the split checkbox accepts only the literal `true`, so tampered `localStorage` values fail closed to To do, the default agent or unchecked.
- New-session creation creates directories only on an explicit new-session request. Existing-session opens and missing-directory browsing do not gain write privileges.
- Live restart uses an argv-free local file rendezvous under a `0700` owner-only directory. The managed process validates the requesting PID, preserves the saved token, stages and authenticates the replacement before switching, and restores the environment file if the new listener fails. No shell interpolation or token logging is introduced.
- No package manifest or lockfile dependency was added.

## Verification gates

Verified against full workspace typecheck, Biome lint, vendored package integrity check, Vitest unit suite, packaged CLI artifact check, `smoke:activity`, `smoke:security`, `smoke:hermes`, `smoke:cli`, and `smoke:shell-commands`. The added backend coverage lives in `scripts/activity-smoke.mjs`, with authentication, schema strictness, and rollback checks in `scripts/security-hardening-smoke.mjs` and `scripts/cli-smoke.mjs`.
