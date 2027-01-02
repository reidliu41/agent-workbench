// Keep the recovery instructions with the export, even on an offline machine.
export function restoreGuide(paths: string[], skipped: number) {
  const has = (path: string) => paths.some(entry => entry.startsWith(path));
  const sections = [
    "# Agent Workbench backup and restore",
    "**Keep this unencrypted archive private.** Sessions, notes, commands and images may contain credentials or personal information. Store the archive securely, keep it out of version control and only restore archives you trust.",
    "## 1. Download and check the archive",
    "Save your notes and let tasks finish before you export. Click **Settings → Backup → Download backup**. In **Save As**, choose a folder and file name on the device running the browser, then click **Save**. Workbench writes the archive to that file automatically. If the browser cannot open a file picker, it downloads the archive using its usual settings.",
    "The file name starts with the selected agent. The backup covers all supported agents on the Workbench host. Workbench snapshots files and databases separately, so recent messages from active sessions may be missing. Running processes and unsent terminal input cannot be restored.",
    "On macOS or Linux, open a terminal in the download folder. Replace `backup.tar.gz` with the actual file name. Review the file list before extracting into a new private directory.",
    "~~~sh\numask 077\ntar -tzf backup.tar.gz\nmkdir aw-restore && tar -xzf backup.tar.gz -C aw-restore && cd aw-restore\n~~~",
    "Check `createdAt` (UTC), `files` and `skipped` in `manifest.json`. Workbench saved **" + paths.length + "** data files and skipped **" + skipped + "** paths. Restore only the files listed in the archive.",
    "## 2. Prepare the destination",
    "Restore the server files on the machine that runs Workbench. If you downloaded the archive on another device, transfer it privately to the destination. Run the commands below from the extracted directory on that machine.",
    "Back up the destination first. Use a clean test account if possible. Match the original Workbench and CLI versions, username, home directory and absolute project paths. Restore project folders, environment settings, keys and CLI logins separately.",
    "Wait for tasks to finish, run `aw stop` and exit the affected CLIs and background services. Move existing data directories aside intact before restoring. Keep each original SQLite database with its own `-wal` and `-shm` files. Never mix those files with a restored database.",
    "## 3. Restore Workbench and CLI files",
    "For the default layout, copy the contents of `workbench/` into a new `~/.agent-workbench/` directory. This command stops if the destination already exists.",
    "~~~sh\nmkdir -m 700 ~/.agent-workbench && cp -R workbench/. ~/.agent-workbench/\n~~~",
    "If you use `AGENT_WORKBENCH_STORE_PATH`, place `workbench/store.json` at that file path instead. It includes saved model and reasoning effort preferences. Keep the original IDs so that session links, prompts, commands, tags, boards, graphs and tasks still match.",
  ];
  if (has("workbench/notes/")) sections.push("**Notes** — Place `workbench/notes/` beside the store file. Keep the agent and session folders, Markdown files and each `index.json` together to restore notes, names, pins and card order.");
  if (has("workbench/store.json.note-board.sqlite")) sections.push("**Note Board** — Copy `workbench/store.json.note-board.sqlite` to the store file path with `.note-board.sqlite` appended. This restores personal notes, columns, priorities, dates, checklists, updates and session links.");
  if (has("workbench/store.json.mix.sqlite")) sections.push("**Mix** — Copy `workbench/store.json.mix.sqlite` to the store file path with `.mix.sqlite` appended.");
  if (has("workbench/store.json.activity.json")) sections.push("**Activity center** — Copy `workbench/store.json.activity.json` to the store file path with `.activity.json` appended. This restores recent completed and failed activity, read status and muted sessions. Live tasks and pending approvals are excluded.");
  if (has("workbench/store.json.pr.sqlite")) sections.push("**Pull requests** — Copy `workbench/store.json.pr.sqlite` to the store file path with `.pr.sqlite` appended to restore the cache, history, custom tags, icons, session links, local review drafts and their revision history.");
  if (has("workbench/docs/")) sections.push("**Study Docs** — Restore `workbench/docs/` beside the store as `docs/` with private directory permissions (0700). Keep the SQLite index and all Markdown versions together. Review session auto-save choices after restoring.");
  if (has("workbench/captures/")) sections.push("**Capture** — Restore the database and media in `workbench/captures/` together. Use `captures/` beside the store file or the directory set by `AGENT_WORKBENCH_CAPTURE_DIR`.");
  if (has("codex/")) sections.push("**Codex** — Copy any available `sessions/`, `archived_sessions/`, `session_index.jsonl`, `history.jsonl` and `skills/` from `codex/` into `~/.codex/` or `CODEX_HOME`.");
  if (has("claude/")) sections.push("**Claude Code** — Copy any available `projects/`, `history.jsonl` and `skills/` from `claude/` into `~/.claude/` or `CLAUDE_CONFIG_DIR`. Keep the subdirectory names in `projects/` because they correspond to project paths.");
  if (has("opencode/skills/")) sections.push("**OpenCode skills** — Copy `opencode/skills/` into the OpenCode configuration directory. Use `OPENCODE_CONFIG_DIR` if set, otherwise `$XDG_CONFIG_HOME/opencode/` or `~/.config/opencode/`.");
  if (has("opencode/blobs/")) sections.push("**OpenCode attachments** — Copy `opencode/blobs/` into the OpenCode data directory at `$XDG_DATA_HOME/opencode/` or `~/.local/share/opencode/`.");
  for (const agent of ["codex", "opencode"]) {
    if (!has(agent + "/sessions.sqlite")) continue;
    const target = agent === "codex"
      ? "`state_<number>.sqlite` under `CODEX_HOME` (default `~/.codex/`)"
      : "the database set by `OPENCODE_DB` (default `opencode.db` in the OpenCode data directory)";
    sections.push("### " + (agent === "codex" ? "Codex" : "OpenCode") + " session tables",
      "Skip this import if the CLI already shows the complete history. The exported `" + agent + "/sessions.sqlite` contains only session tables. Never use it to replace the CLI database directly.",
      "Use the same CLI version to initialize an empty database in a clean profile, then exit the CLI. Locate " + target + " and make a working copy. Install the `sqlite3` command-line tool and review `" + agent + "/restore.sql`. From the root of the extracted archive, replace the example path in both commands with the path to the existing empty copy.",
      "~~~sh\nsqlite3 -bail /path/to/initialized-copy.sqlite < " + agent + "/restore.sql\nsqlite3 /path/to/initialized-copy.sqlite 'PRAGMA integrity_check; PRAGMA foreign_key_check;'\n~~~",
      "Install the copy only if the import succeeds, the integrity check returns `ok` and the foreign key check returns no rows. If the schema differs or a key conflicts, stop and keep the original database.");
  }
  sections.push("## 4. Restore browser data and verify",
    "Run `aw start` and open the private link from `aw url` in your browser. Choose **Settings → Backup → Restore browser data**, select the extracted `browser.json` on that device and refresh the page. Workbench adds missing lessons, progress and preferences. It preserves existing entries and excludes login tokens.",
    "Browser preferences such as sidebar visibility, PR filters and mobile zoom come only from the browser and site address used for the export.",
    "Open saved sessions in Workbench and each CLI. Check recent messages, archived sessions, Activity, PR tags and links, Study → Notes, Learn, Mix, Prompts, Skills and Capture.",
    "If anything is missing, stop Workbench and the affected CLIs, move the restored copies aside and put the original directories back. Keep the originals until verification is complete. Then securely remove any extracted copies you no longer need.");
  return sections.join("\n\n") + "\n";
}
