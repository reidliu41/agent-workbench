# Where Agent Workbench fits

This comparison focuses on one practical question. When a developer returns to work, which environment still has the right conversation, files and running process? The examples describe documented workflows. They provide no evidence about market share or relative adoption.

## Common starting points

| Starting point | Documented workflow | What to check when choosing |
| --- | --- | --- |
| Native terminal | [Claude Code's CLI reference](https://code.claude.com/docs/en/cli-reference) describes starting, continuing, resuming and forking sessions. | Is one CLI's own conversation picker sufficient? |
| Editor or agent window | [VS Code's agent overview](https://code.visualstudio.com/docs/agents/overview) covers editor interactions, parallel tasks and switching among sessions across repositories. | Do you need the editor's language tools and code navigation in the same window? |
| Repository on the web | [GitHub's web and mobile guide](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github) describes repository questions, planning changes and reviewing pull requests. | Does the work belong in a hosted repository workflow with team review? |
| Browser connected to a development host | [AW's native session workflow](session_native_direction.md) combines local CLI catalogs, live terminals and project folders. | Do you need the processes, dependencies or files already on that machine? |

## What AW adds to a local CLI setup

Consider a developer reviewing a public PR while a long-running test uses a separate checkout.

1. **Projects** shows conversations from multiple agents by directory. The developer can distinguish checkouts with the same folder name.
2. **PR** keeps the list and diff visible beside a linked session. A personal tag can mark the PR for follow-up without changing the remote repository.
3. **Shell** runs a command in a chosen terminal. **Activity** surfaces a pending decision in another session.
4. **Study** keeps a Markdown note on the host. A phone can reopen the same session while the host remains available.

The tradeoffs follow from the architecture. The operator maintains the host, CLI profiles and network access. Sessions in one directory can affect one another. Anyone with full AW access can operate the host's tools. Public PR metadata and local review markers serve a different purpose from submitting a team review.

## Questions for future evaluation

- How long does it take to find the correct session across many similarly named projects?
- Can someone tell which terminal will receive a command before sending it?
- Can someone distinguish a live process from a resumable conversation after a restart?
- Can a reviewer reopen a cached PR and tell which revision they reviewed?

These are evaluation questions, not measured results. See [roadmap](roadmap.md) and [validation](implementation_plan.md).
