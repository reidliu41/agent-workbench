# Gemini and earlier task workflows

**Compatibility note.** This page keeps the original documentation address for maintainers of existing installations. The current Sessions picker exposes Codex CLI, Claude Code, OpenCode and Mix. See [agent integrations](adapters.md) for the supported paths in that interface.

## What remains in the repository

| Component | Role |
| --- | --- |
| `packages/adapters/src/gemini/geminiAcpBackend.ts` | Structured task execution via the Gemini Agent Client Protocol integration. |
| `packages/adapters/src/gemini/geminiBackend.ts` | The earlier command-based Gemini runner. |
| `packages/core/src/integrations/geminiSessions.ts` | Profile and project session handling for the earlier integration. |
| `apps/server/src/index.ts` | Backend registration, diagnostics, project session import and earlier task routes. |
| `packages/core/src/orchestrator/workbenchOrchestrator.ts` | Project/task execution, worktree management, events, diffs, snapshots and delivery. |

Gemini, Qwen and GitHub Copilot checks can appear in `aw doctor` because the command probes registered integrations. Settings filters the visible agent list. A successful executable check does not add an entry to the picker or verify a logged-in conversation.

## Reading older instructions

- Older guides start from a registered repository and a task branch. Current **New session** uses a chosen directory. The native workflow also works outside Git repositories.
- A historical `worktreePath` can point to a managed checkout. For current native sessions it stores the actual working directory. Check `workspaceKind` before making assumptions about a task.
- The old Changes, Snapshots and Delivery surfaces described a branch-based review flow. The current **PR** workspace reads public GitHub data and stores personal tags and session links locally. It cannot publish the branch.
- Earlier split documentation described a read-only projection. Today's desktop session splits open interactive conversations. Shell has a separate layout and processes.

Keep legacy profiles, repositories and working trees when migrating. The current Settings backup covers the [documented agent files](data_model.md#native-profiles) and selected AW artifacts. Preserve other CLI profiles and project contents separately.

Use `npm run smoke` for earlier backend and queue checks. Validate modern native behavior with the [feature-specific tests](implementation_plan.md).
