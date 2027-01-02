# Working with Agent Workbench

Agent Workbench (AW) is a browser workspace for conversations running on a machine you control. Use the installed Codex CLI, Claude Code or OpenCode in the original project directory. Choose Mix for a group discussion. The [README](../README.md) covers installation, controls and examples.

## Choose a starting point

| I want to… | Start here | What happens |
| --- | --- | --- |
| Resume a conversation | **Sessions** → choose an agent → search | Open the CLI by its original ID and working directory. |
| Find work across agents | **Projects** → **All agents** | Group catalog entries by full directory. Expand a folder to see matching sessions. |
| See which tasks need attention | **Activity** bell | View pending input, working turns, finished results and failures. |
| Organize agent sessions | **Board** | Move session cards between **To do**, **Doing** and **Done**. |
| Track personal tasks | **Note Board** | Customize columns, set priorities and due dates, and record updates. Link sessions when useful. |
| Coordinate dependent sessions | **Graph** | Arrange Stacks and dependencies. Configure a handoff on an eligible connection. |
| Investigate a public pull request | **PR** → **+ Repo** or **Find PR** | Read the PR and link a session that works in a local folder. |
| Ask several agents to discuss a problem | **Mix** → **+** | Choose a folder, name members and send a topic or mention. |
| Learn from a long answer | **Side Chat** or **Study** | Ask about selected text, build a lesson or save a Markdown note. |
| Export personal data | **Settings → Backup** | Download an archive with a manifest and recovery guide. |

## Start work in the right directory

1. Choose an agent and select **+**. A folder's **+** in Projects prefills its path.
2. Check the directory on the **Workbench host**. Creating a session can create a missing directory. The folder need not be a Git repository.
3. Expand **Connection** or **Connection & model** if needed. The default is Auto unless you saved another choice. Codex remembers model and reasoning effort independently of the network default.
4. Choose a Board column or keep **To do**. On desktop, **Open in new tab** and **Open to the right** can both be enabled. The browser remembers each choice.
5. Start the session. Drag another card into the workspace to compare conversations. A pane's **×** closes the view. Use **Stop** to end the managed CLI.

Two sessions in one checkout can edit the same files. When independent edits need isolation, prepare separate directories or Git worktrees first and select the appropriate folder for each session. Linking a PR does not check out its branch.

## Review a PR alongside a session

**PR** opens a list of public GitHub pull requests. A fresh browser starts with the newest open PRs. Use **Find PR** for a number or URL outside the current page. The search box filters locally saved numbers and titles. GitHub labels filter repository results. **Own Tags** organizes local records across your cached PRs.

Open a row to see the overview. Load changed files, comments, commits and CI separately. On desktop, **Link existing** associates a conversation. Open the linked session or create one in the right pane to keep the list and detail visible. Confirm the directory and any initial prompt before sending.

Review badges show GitHub’s review status when available. Use **Own Tags** to track your own progress. Applying a tag or linking a session leaves the PR unchanged on GitHub.

## Coordinate work

**Board** records your planning state. **Activity** reflects what agents are doing. A finished turn can still need another human review. Marking activity as read leaves the task and pending approvals alone.

A **Graph handoff** passes a report to another existing Codex or Claude conversation within the same agent. Review lets you edit and send the draft. Selecting Auto can send immediately and again on future moves to Done. A model finishing its answer does not move the card.

**Mix** has its own group history. Members use separate native conversations and answer in order. Type a topic, target a member with an @mention or assign a discussion task. Pause after the current reply, continue the queue or stop the current round. The group's messages are shared among members. The selected CLIs and providers determine usage.

## Read, test and preserve results

- **Side Chat** lets you ask about a passage without moving the main reading position. It requires an eligible running Codex Auto session. Copy important answers to Notes before leaving the pane.
- **Study → Learn** pairs drawings with text and optional narration. Choose the depth, pause for a question or correct a drawing. The lesson library belongs to this browser.
- **Study → Docs** keeps versioned plans and answers on the host. Use **Save last answer** or enable automatic saving for the current session. Select a paragraph to discuss it with the same CLI. Browse across sessions in **Projects → Docs**.
- **Study → Notes** saves Markdown on the host. Wait for **Saved on disk** before closing.
- **Select commands** opens an editable Shell preview after rectangle selection. Check both the command and the destination. Another viewer may be using that shell.
- **Capture** records a local preview in a fresh browser. Review the result in the session gallery. Use sample data for evidence you plan to share.

[Interaction design](design.md) · [CLI support](adapters.md) · [Backup scope](data_model.md) · [Current limits](roadmap.md)
