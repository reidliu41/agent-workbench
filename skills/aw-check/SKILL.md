---
name: aw-check
description: Use for 照旧, 提交前检查, run pre-commit checks, or a request to prepare and review changes before a commit in Agent Workbench. Show live checks and wait for explicit human approval.
---

# Prepare changes for approval

1. Inspect Git status and the actual diff. If anything is staged, review only that staged snapshot and mention other changes separately. Otherwise include tracked changes and inspect non-ignored new files. Stop if the intended scope is ambiguous.
2. Review privacy, ignore rules, third-party code, assets, licenses and relevant regressions. Do not print private values. Review the project's test scripts and any personal check configuration before running them. Do not execute untrusted, destructive, publishing or externally connected scripts.
3. Write an accurate conventional commit subject and short body describing the change and its purpose. Omit model names, tool branding, generative attribution, signatures and co-author trailers everywhere in the message.
4. In this session run `aw check --verify --message 'subject and body'` with the real, safely quoted message. Use a quoted here-document with `--message-file -` for multiline text. Use only the checks requested, when the user restricts tests. Never call the approval endpoint. Repeat checks on request or after fixes.
5. Summarize the actual results including skips, warnings and performance scope. Leave the report in Dev → Checks (Tools → Dev → Checks on mobile) for the user to review the included and excluded files, then copy the commands or explicitly approve. Mention the displayed push destination and any earlier commits when applicable. Do not stage, commit, push, publish or restart services.
