# Implementation and validation guide

Start with the feature's owner in the [architecture map](architecture.md#code-map). Use this guide to plan a change and select focused tests. Run commands from the repository root.

## Before editing

1. Trace one user action from its web component through the gateway to the process, CLI or file that owns the result.
2. Identify the key used at each step. Backend and native ID, AW task ID, PR number and Shell pane ID have different scopes.
3. Decide whether new state belongs to a browser, an active session host, the AW store or a native CLI. Check the [data map](data_model.md) and the effect of deleting or reopening a session.
4. For a gateway change, account for clients with an older bundle and for a new router attached to an older host. Feature availability can differ after a managed reload.

## Baseline checks

The [development setup](tech_stack.md#local-development) lists dependencies and build outputs. Build before running browser or packaged CLI checks.

```sh
npm run typecheck
npm run build:package
npm run check:package
git diff --check
```

The package check compares the dry-run file list against the public allowlist. Inspect the actual changes separately for private paths, credentials, screenshots and local artifacts.

## Pick tests by surface

| Change | Commands |
| --- | --- |
| Gateway login, child environments, redaction and session files | `npm run smoke:auth`, `npm run smoke:security` |
| Native catalogs, resume and deletion | `npm run smoke:native`, `npm run smoke:claude`, `npm run smoke:opencode` |
| Projects, launch folders and search | `node --import tsx scripts/projects-browser-check.mjs`, `npm run smoke:directories` |
| Activity and approvals | `npm run smoke:activity`, `node --import tsx scripts/approval-gateway-smoke.mjs`, `node --import tsx scripts/voice-approval-smoke.mjs` |
| Questions, shortcuts, selection and clipboard | `npm run smoke:questions`, `npm run smoke:shortcuts`, `npm run smoke:selection`, `npm run smoke:links`, `npm run smoke:clipboard` |
| Prompt, Skill and saved command libraries | `npm run smoke:prompts`, `npm run smoke:skills`, `npm run smoke:shell-commands` |
| Graph and handoffs | `npm run smoke:graph`, `npm run smoke:handoffs`, `npm run smoke:handoffs:claude` |
| Mix | `npm run smoke:mix` |
| Public PR browser and session links | `node --import tsx scripts/pulls-browser-check.mjs` |
| Side Chat, lessons and notes | `npm run smoke:side-chat`, `npm run smoke:learn`, `node --import tsx scripts/study-notes-smoke.mjs` |
| Study Docs, CLI commands, saved replies, plan progress and versions | `npm run smoke:docs` uses temporary profiles, a local CLI fixture, a real PTY and desktop and mobile Chromium views. Run `npm run smoke:backup` for snapshot and restore coverage. |
| Capture and backup | `npm run smoke:capture`, `npm run smoke:backup` |
| Packaged CLI, managed restarts, HTTPS and mobile services | `npm run smoke:cli`, `npm run smoke:mobile` |
| Earlier task execution and queue | `npm run smoke` |

The PR browser script uses fixtures by default. Setting `AW_PR_LIVE=1` makes real public GitHub requests. The optional `smoke:claude:local` and `smoke:handoffs:claude:local` commands use installed tools. Check their prerequisites before running them. A fixture test cannot verify an account's provider configuration.

### Browser checks

Playwright checks use a compatible Chromium installation or `AGENT_WORKBENCH_CHROME_PATH`. Some older browser checks import `puppeteer-core` separately and use `AGENT_WORKBENCH_PUPPETEER_MODULE` for an alternate module location. Check the imports in the selected script. Capture recordings also require the recorder prepared by `aw capture install`.

These checks run as part of the native test harness, which supplies the temporary gateway and fixture sessions.

```sh
AGENT_WORKBENCH_BROWSER_CHECK=scripts/session-split-browser-check.mjs npm run smoke:native
AGENT_WORKBENCH_BROWSER_CHECK=scripts/shell-split-browser-check.mjs npm run smoke:native
AGENT_WORKBENCH_BROWSER_CHECK=scripts/mobile-browser-check.mjs npm run smoke:native
```

Test real device keyboards, speech recognition and OS file pickers separately when changing those interactions. A headless browser can check the application flow but cannot confirm every platform's permissions or input behavior.

## When a change adds persistent data

- Exercise old data with the field absent. Test concurrent edits, stale revisions and deletion where applicable.
- Decide whether the data should be exported. For a new file, check `backup.ts`, `backupDatabase.ts`, `browserBackup.ts`, `restoreGuide.ts` and `.gitignore`. Document explicit exclusions.
- Export temporary data, extract it into a clean directory and check both the manifest and the restored values. Test a second browser import with an existing preference.
- If a public document or asset moves, update links and the root `package.json` file list together. Keep tokens, raw user recordings and private fixtures out of public files.

## Release and upgrade checks

For a router change, test an authenticated request after reloading with a retained host. For host changes, test the new implementation in an isolated process. Reserve a cold restart of a real service for a planned interruption. Check the user-visible steps in the [README](../README.md) and update the relevant [status notes](roadmap.md).
