---
name: aw-capture
description: Capture screenshots, short videos or before/after comparisons of a local web UI for the current Agent Workbench session. Use when asked for visual verification, a screenshot, a recording, 截图, 录屏 or 前后对比.
---

# Capture a local web preview

Use this skill only for visual evidence the user requested. Follow the user's task and language. Finish and test the change before taking final evidence. For a comparison take the first screenshot before editing.

## Choose the target

- Confirm the intended local development URL from the project or user. Ask if ambiguous. Use a safe fixture and sample data. Never capture a real private session, login screen, credentials, tokens, unrelated tabs or a desktop.
- The viewer uses a fresh browser. Use a local preview on localhost, 127.0.0.1 or [::1]. Do not expose a public port, bypass authentication, change security settings or restart the user's service.
- Run in the current AW terminal environment. Keep the inherited session identity and profile. If the CLI cannot access the browser or storage, explain the error. Do not silently fall back to a different tool or upload results.

## Produce evidence

Run only the requested action. Replace the example address with the actual preview URL. Quote URLs and selectors as shell arguments. Click only a safe, authorized control.

- Screenshot: `aw capture screenshot 'http://127.0.0.1:5173/'`
- Region: `aw capture screenshot 'http://127.0.0.1:5173/' --selector 'main' --wait 500`
- Motion: `aw capture record 'http://127.0.0.1:5173/' --seconds 6 --hover '.example'`
- Comparison: `aw capture compare BEFORE_ID AFTER_ID` using two screenshot IDs returned in this session, in chronological order.

## Verify

Check the command exit status and returned ID, dimensions and file size. Inspect the artifact if possible. Confirm what is visible and mention anything you could not verify. The Capture menu shows the result automatically. Report the ID to the user. Do not pin, delete, commit, publish or transmit captures unless explicitly requested.
