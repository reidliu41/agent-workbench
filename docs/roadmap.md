# Project status and roadmap

This page describes the current source tree. A published package or a running session host can be older. Check `aw --version` for the installed CLI and [restart behavior](architecture.md#restart-boundaries) for the running service.

## Available now

| Area | Current support | Important boundary |
| --- | --- | --- |
| Sessions | Codex CLI, Claude Code and OpenCode discovery, creation, resume, launch settings, search and desktop splits | Directories are shared unless you choose separate checkouts. A new session does not automatically create a Git branch. |
| Coordination | Projects across agents, Activity, Board, Graph, Stacks and handoffs | Handoff delivery currently connects sessions of the same agent in Codex or Claude Code. |
| Mix | Named Codex and Claude members, mentions, queued replies and assignments | A discussion room has its own history and member conversations. |
| PR review | Public GitHub lists, filters, personal tags, review metadata, diffs, CI and linked sessions | Remote reads are anonymous. Cache freshness depends on requests and GitHub limits. Personal tags and session links stay local. |
| Terminal tools | Shell panes and tabs, command transfer, Prompts, Skills, Questions, Status and Model controls | Native capabilities and terminal menus vary by installed CLI version. |
| Learning and evidence | Side Chat, Study, Markdown notes and Capture | Side Chat needs a compatible shared Codex daemon. Browser lessons and host notes have different lifetimes. |
| Access and continuity | Mobile layout, optional LAN HTTPS and private mobile gateway, managed reloads and downloadable backups | Managed services require Linux with a systemd user manager. A full shutdown ends interactive processes. |

## Areas to verify as the project evolves

These are maintenance questions, with no assigned release number or delivery date.

1. **CLI compatibility.** When native protocols or storage layouts change, can AW still discover the correct IDs, resume in the original folder and defer unsupported actions to the CLI?
2. **Large catalogs.** How many catalog reads, transcript reads and GitHub requests occur for a single interaction? Can changes keep initial views responsive and idle work bounded?
3. **Continuity.** Can a new router work with a retained session host? Can an archive restore newly introduced settings into a clean installation?
4. **Interaction parity.** Can users reach the same essential decisions by keyboard, pointer and touch without losing terminal input or selecting the wrong Shell?

[Implementation and regression checks](implementation_plan.md) lists the tests that cover these areas.

## Earlier plans

The earlier branch-per-task roadmap and Gemini-first workflow describe the original project/task implementation. Some code remains for compatibility. See [earlier workflows](gemini_parity.md) before relying on those paths. OpenCode, PR review, LAN HTTPS and mobile access are already implemented.

Multi-user accounts, per-user quotas, hosted team workspaces and a packaged desktop client are outside the current product. The repository makes no release commitment for them.
