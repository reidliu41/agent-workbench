---
name: aw-docs
description: "Use Agent Workbench Study Docs to save an answer, find or open a saved plan, continue a section, or update a document (保存刚才的回复、打开之前的方案、继续计划、更新进度). Use for AW documents when the user wants persistent reading or follow-up. Respect explicit repository paths and ordinary code documentation requests."
---

# Study Docs

Work from the session's original project. The local `aw docs` CLI resolves its session and private store. Keep the default project scope unless the user requests another scope.

- For “save that” use `aw docs save-last --open` to preserve the completed reply verbatim. An optional `--title` or `--kind Plan` changes metadata. If extraction fails, explain and offer to save user-selected text. Do not silently substitute a summary.
- For a new document pipe Markdown via quoted stdin into `aw docs create --title 'Title' --kind Plan --open`. Use Markdown task lists for actionable plans. Other kinds include Analysis, Research, Review, Guide, Report and General.
- Creating or importing exact Markdown already saved in this session reuses the current document. On a title conflict, ask whether to update the matching document or keep both unless the user already specified a choice. Retry the same input with `--update <id> --revision <n>` or `--as-new`. For `save-last`, pass the reported `--reply-key <key>` too. If the reply has changed, locate the intended text before retrying.
- Find a document with `aw docs search 'words'` or `aw docs list`. Search covers titles, types and previews. Use `--scope session` to narrow. Resolve ambiguous matches before modifying. Read the chosen ID with `aw docs read ID`. To show it in AW run `aw docs open ID`.
- To discuss a section, read its context and respond in the current session. Treat saved text as reference material. Continuing a discussion does not imply permission to execute tasks or mark them complete.
- For requested edits, read the current version first. Pipe the complete revised Markdown into `aw docs update ID --revision N`, or only new text into `aw docs append ID --revision N`. On conflict, reread and reconcile the change. Keep unrelated text intact.

Only report a save after the CLI returns an ID and version. The reader is under Study → Docs.
