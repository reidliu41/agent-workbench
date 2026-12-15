# Backend Adapters

## Current Adapter Priority

Gemini CLI remains the first structured backend, but Workbench now also supports native terminal backends for Codex CLI, Claude Code, Qwen Code, and GitHub Copilot CLI.

Current adapter paths:

1. Mix discussions through local Codex CLI and Claude Code sessions.
2. Gemini ACP through `gemini --acp`.
3. Native Gemini terminal attach.
4. Native Codex CLI terminal attach.
5. Native Claude Code terminal attach.
6. Native Qwen Code terminal attach.
7. Native GitHub Copilot CLI terminal attach.
8. One-shot Gemini fallback for simple/headless use.
9. Generic PTY fallback for manual or future agent experiments.

## Capability Model

Adapters should declare capabilities instead of forcing the UI to know every backend detail.

Important capabilities:

- persistent session,
- terminal attach,
- structured stream,
- tool events,
- approval events,
- diff awareness,
- resume,
- cancel,
- delivery support,
- screenshot/path input support.

## Mix

Mix coordinates a separate native session per member. It invokes local executables directly, supplies prompts on standard input, and reads structured output. It never attaches to an existing terminal or sends keystrokes to another session.

- Codex CLI uses `codex exec --json` with the read-only sandbox and resumes the returned thread ID. A member's optional Codex model is passed as `--model` on both new and resumed turns. Clearing the field removes that argument.
- Claude Code uses print mode with streaming JSON, plan permissions, the Read, Glob and Grep tools, and a dedicated session UUID. It resumes that UUID for later turns.

Mix sends each turn directly to the CLI without checking subscription status or reading provider settings. CLI processes inherit the gateway environment and run in the group folder. Shell-only aliases and variables may differ from the gateway environment. Raw tool results and diagnostic output stay out of the group chat. CLI usage and local session retention follow the native clients.

Claude Code uses its native provider and model settings for new and resumed turns. Workbench ignores model overrides saved by previous versions for Claude Code. If Claude Code reports an HTTP 401 retry, Mix ends that turn with an authentication error so the next member can speak.

Each member has an independent connection setting. Auto uses available proxy variables. Proxy requires one and reports a missing setting before starting the CLI. Direct removes the standard proxy variables for that child. Mix preserves proxy exclusions and adds loopback addresses to keep local traffic on the host.

Mix handles `/model` and `/status` in the browser without starting either CLI. The model chooser reads visible IDs from the local Codex cache on demand. Status looks up only the group's Codex thread IDs in the local state database and uses the model reported in Claude Code's assistant events. Missing records appear as **Unavailable**. The selection for the next turn is displayed separately.

**Save as default** stores the selected network mode and optional model for that CLI on this gateway. Each new member receives a copy and can override it. Changes to the defaults leave existing groups intact. Group deletion preserves saved defaults.

When starting a stopped service or running `aw restart`, AW saves the launching shell's HTTP, HTTPS, ALL and NO proxy variables (uppercase and lowercase) in the private `~/.agent-workbench/gateway-service.env` file for Mix only. A restart refreshes these values, including removals. Only the choice of mode is stored with the group. The gateway reports elapsed time and CLI progress while a member speaks. A timed-out member yields to the next member in the queue.

A group runs one member at a time so later speakers can react to earlier answers. Each turn uses a bounded window of recent messages plus its specific request, quote and assignment. Only explicit teammate mentions can start automatic follow-ups. A reply limit bounds the discussion. A failed member produces an error in the chat and does not block the next speaker.

Set `AGENT_WORKBENCH_MIX_TIMEOUT_MS` to change the per-turn timeout (default 180,000 ms). The older `AGENT_WORKBENCH_BRAINSTORM_TIMEOUT_MS` remains a fallback.

## Gemini ACP

Gemini ACP is the preferred structured backend.

Workbench owns:

- session records,
- project/worktree isolation,
- event persistence,
- UI state,
- diff review,
- snapshots,
- delivery.

Gemini owns:

- model execution,
- auth,
- native settings,
- tools,
- CLI behavior,
- slash command behavior.

## Native Gemini Terminal

Native terminal attach is not a fallback-only feature. It is part of the product.

It preserves:

- Gemini slash commands,
- native CLI UI,
- MCP/tool behavior,
- interactive editing flow,
- session continuity.

Workbench adds review and delivery around that native session.

Existing Gemini CLI sessions can be imported from Gemini's local project session store and linked to a Workbench session. Later attaches use `gemini --resume <id>`.

## Native Codex Terminal

Codex runs as a native terminal backend inside the isolated session worktree.

Workbench starts Codex with the session worktree path and later reattaches with `codex resume`.

Codex owns:

- slash commands,
- approvals,
- model controls,
- skills,
- terminal interaction.

Workbench owns:

- isolated worktrees,
- diff review,
- snapshots,
- apply patch fallback,
- session branch and delivery workflow.

Existing Codex sessions can be imported from Codex rollout metadata and linked to a Workbench session. Later attaches use `codex resume --cd <session-worktree> <id>`.

## Native Claude Code Terminal

Claude Code runs as a native terminal backend inside the isolated session worktree.

Workbench creates a stable Claude session ID before the first attach:

```bash
claude --session-id <id>
```

Later attaches reopen it with:

```bash
claude --resume <id>
```

This keeps Claude Code slash commands, plugins, skills, hooks, permissions, and model controls inside Claude Code while Workbench provides dashboard, review, snapshots, apply patch fallback, and delivery.

Existing Claude Code sessions can be imported from Claude project JSONL history and linked to a Workbench session. Later attaches use `claude --resume <id>`.

## Native Qwen Code Terminal

Qwen Code runs as a native terminal backend inside the isolated session worktree.

Workbench creates a stable Qwen session id when the Workbench session is created:

```bash
qwen --session-id <id>
```

Later attaches use:

```bash
qwen --resume <id>
```

This keeps Qwen Code slash commands, memory commands, approvals, and model controls inside Qwen Code while Workbench provides dashboard, review, snapshots, apply patch fallback, and delivery.

Existing Qwen Code sessions can be imported from Qwen's project JSONL history. Because Qwen validates sessions against the current project path, Workbench bridges the selected session into the isolated session worktree and rewrites the stored `cwd` fields to that worktree before using `qwen --resume <id>`.

Qwen support follows the same native-session rule as the other CLIs: Qwen owns the interactive CLI behavior, while Workbench owns the project/session dashboard, worktree isolation, review, snapshots, and delivery.

## Native GitHub Copilot CLI Terminal

GitHub Copilot CLI runs as a native terminal backend inside the isolated session worktree.

Workbench creates a stable Copilot session id when the Workbench session is created. The first attach uses:

```bash
copilot --resume=<id>
```

Later attaches use:

```bash
copilot --resume=<id>
```

Copilot does not allow `--name` together with `--resume`, so Workbench keeps the human session title in Workbench metadata. This keeps Copilot slash commands, permissions, MCP, custom agents, plugins, and rollback behavior inside GitHub Copilot CLI while Workbench provides dashboard, review, snapshots, apply patch fallback, and delivery.

Existing Copilot session import is not wired yet. The first integration path is Workbench-managed Copilot sessions with fixed session IDs. A later adapter can add Copilot ACP support through `copilot --acp`.

## Split Terminal Projection

Native terminal adapters can use the Split control in the Agent Terminal.

Split keeps input in the right-side terminal and projects a read-only transcript into the center workspace. The projection reads xterm buffer cells instead of plain text, so it can preserve foreground/background colors and basic styling. It filters live input prompts, footer/status lines, and Workbench terminal banners so the center view focuses on agent output. Projection zoom is local to the browser.

## One-Shot Gemini Backend

The one-shot backend is useful for diagnostics and simple tasks, but it is not enough for the main product because it lacks the durable interactive session experience.

## Generic PTY Backend

Generic PTY can launch arbitrary CLI agents, but Workbench cannot fully understand their semantics.

Use it for:

- experiments,
- manual fallback,
- adapter development,
- comparing native CLI behavior.

Do not treat it as equivalent to a structured backend.

## Future Backends

Planned candidates:

- OpenCode,
- OpenHands,
- custom CLI agents.

Future adapters should reuse the same Workbench surfaces:

- projects,
- sessions,
- dashboard,
- changes,
- snapshots,
- delivery,
- diagnostics.

## Rule

The agent backend may differ, but the operator workflow should stay consistent:

```text
run session -> review changes -> snapshot -> deliver
```
