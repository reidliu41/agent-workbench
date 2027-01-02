import { constants, createWriteStream } from "node:fs";
import Database from "better-sqlite3";
import { docFolder } from "./documents.js";
import { SESSION_UUID } from "../security/sessionId.js";
import { lstat, open, readdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import type { BackupProgress } from "@agent-workbench/protocol";
import { openCodeDatabasePath } from "../integrations/opencodeSessions.js";
import { captureRoot } from "./captures.js";
import { snapshotDatabase } from "./backupDatabase.js";
import { restoreGuide } from "./restoreGuide.js";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
async function info(path: string) {
  try { return await lstat(path); }
  catch (error) { if (!missing(error)) throw error; }
}

export async function createBackup(directory: string, store: string, browser: string, signal: AbortSignal,
  progress?: (update: BackupProgress) => void, activity?: string) {
  const { pack } = await import("tar-stream");
  const home = homedir();
  const codex = resolve(process.env.CODEX_HOME || join(home, ".codex"));
  const claude = resolve(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"));
  const opencode = resolve(process.env.OPENCODE_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "opencode"));
  const data = join(process.env.XDG_DATA_HOME || join(home, ".local/share"), "opencode");
  const captures = captureRoot(store);
  const files: { path: string; bytes: number }[] = [];
  const pending: { source: string; name: string; size: number; dev: number; ino: number }[] = [];
  const document = (path: string, content: string) => ({ path, content, size: Buffer.byteLength(content) });
  const documents = [document("browser.json", browser)];
  const activityPath = "workbench/store.json.activity.json";
  if (activity !== undefined) documents.push(document(activityPath, activity));
  let bytes = 0, totalBytes = documents.reduce((sum, doc) => sum + doc.size, 0), totalFiles = 0;
  let lastStage: BackupProgress["stage"] | undefined, nextUpdate = 0;
  // Never send paths or message text as progress. A single multi-GB transcript
  // should update the meter even when no new files have finished.
  function report(stage: BackupProgress["stage"], name = "", current = 0) {
    if (!progress) return;
    const now = Date.now();
    if (lastStage === stage && now < nextUpdate) return;
    lastStage = stage;
    nextUpdate = now + 250;
    const source = name.startsWith("codex/") ? "Codex CLI" : name.startsWith("claude/") ? "Claude Code"
      : name.startsWith("opencode/") ? "OpenCode" : name.startsWith("workbench/captures/") ? "Capture"
      : name.endsWith(".mix.sqlite") ? "Mix" : "Workbench";
    progress({ stage, source, files: files.length, totalFiles: totalFiles || files.length + pending.length,
      bytes: bytes + current, totalBytes });
  }
  const skipped: string[] = [];
  const createdAt = new Date().toISOString();
  const archive = pack();
  const path = join(directory, "backup.tar.gz");
  const finished = pipeline(archive, createGzip({ level: 1 }),
    createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal });
  // Observe output errors immediately, including ENOSPC between input files.
  void finished.catch(() => {});

  function text(name: string, content: string) {
    signal.throwIfAborted();
    return new Promise<void>((done, reject) => {
      archive.entry({ name, mode: 0o600 }, Buffer.from(content), err => err ? reject(err) : done());
    });
  }

  async function file(source: string, name: string, required = false, immediate = false) {
    signal.throwIfAborted();
    const entry = await info(source);
    if (!entry && !required) return;
    if (!entry?.isFile() || entry.nlink !== 1) {
      if (required && (!entry || source === store)) throw new Error("Unavailable backup source");
      skipped.push(name);
      return;
    }
    const { size, dev, ino } = entry;
    totalBytes += size;
    // Snapshot databases one at a time and keep the atomic store read immediate.
    // Retain only metadata for ordinary files, with no extra pass over the tree.
    if (immediate || !progress) await writeFile({ source, name, size, dev, ino });
    else pending.push({ source, name, size, dev, ino });
    if (!immediate) report("scan", name);
  }

  async function writeFile(entry: typeof pending[number]) {
    signal.throwIfAborted();
    const { source, name, size } = entry;
    const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== entry.ino || stat.dev !== entry.dev || stat.size < size) {
        throw new Error("Backup source changed");
      }
      // Pin this file's length even when the CLI keeps appending new messages.
      if (size) {
        const input = handle.createReadStream({ autoClose: false, end: size - 1 });
        const output = archive.entry({ name, size, mtime: stat.mtime, mode: 0o600 });
        if (totalFiles) input.on("data", () => report("compress", name, input.bytesRead));
        await pipeline(input, output, { signal });
      } else await text(name, "");
      files.push({ path: name, bytes: size });
      bytes += size;
    } finally { await handle.close(); }
  }

  async function folder(source: string, name: string) {
    const stat = await info(source);
    if (stat && !stat.isDirectory()) skipped.push(name);
    return stat?.isDirectory();
  }

  // Only visit named data folders. Never follow links or collect a whole
  // agent profile, project, login configuration, or arbitrary requested path.
  async function tree(root: string, prefix: string, allow: RegExp, depth = 8, relative = ""): Promise<void> {
    signal.throwIfAborted();
    if (!relative && !await folder(root, prefix)) return;
    for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
      const child = relative + entry.name;
      const name = prefix + "/" + child;
      if (entry.name.startsWith(".")) continue;
      if (entry.isSymbolicLink() || /[\\:\x00-\x1f]/.test(entry.name)) { skipped.push(name); continue; }
      if (entry.isDirectory()) {
        if (depth > 0) await tree(root, prefix, allow, depth - 1, child + "/");
      } else if (allow.test(child)) await file(join(root, child), name, true);
    }
  }

  // Follow the index snapshot, excluding unpublished or retired versions.
  async function documentFiles(snapshot: string) {
    const db = new Database(snapshot, { readonly: true, fileMustExist: true });
    try {
      db.pragma("trusted_schema = OFF");
      const base = join(dirname(store), "docs/projects");
      const checked = new Set<string>();
      for (const row of db.prepare("SELECT project,file FROM docs JOIN revisions USING(id)").iterate()) {
        const { project, file: id } = row as { project: string; file: string };
        if (!SESSION_UUID.test(id)) throw new Error("Invalid document file");
        const dir = docFolder(project);
        if (!checked.has(dir)) {
          if (!(await info(base))?.isDirectory() || !(await info(join(base, dir)))?.isDirectory()) {
            throw new Error("Document directory unavailable");
          }
          checked.add(dir);
        }
        await file(join(base, dir, id + ".md"), "workbench/docs/projects/" + dir + "/" + id + ".md", true);
      }
    } finally { db.close(); }
  }

  async function database(source: string, name: string, agent?: "codex" | "opencode") {
    signal.throwIfAborted();
    const stat = await info(source);
    if (!stat || stat.size === 0) return;
    if (!stat.isFile() || stat.nlink !== 1) { skipped.push(name); return; }
    report("database", name);
    const snapshot = join(directory, "snapshot.sqlite");
    const sql = await snapshotDatabase(source, snapshot, signal, agent);
    await file(snapshot, name, true, true);
    if (sql) await text(agent + "/restore.sql", sql);
    if (name === "workbench/docs/index.sqlite") await documentFiles(snapshot);
    await unlink(snapshot);
  }

  try {
    report("scan");
    await file(store, "workbench/store.json", true, true);
    // A gateway reload can keep an older session host without a snapshot callback.
    if (activity === undefined) await file(store + ".activity.json", activityPath, false, true);
    await database(store + ".mix.sqlite", "workbench/store.json.mix.sqlite");
    await database(store + ".note-board.sqlite", "workbench/store.json.note-board.sqlite");
    await database(store + ".pr.sqlite", "workbench/store.json.pr.sqlite");
    await tree(join(dirname(store), "notes"), "workbench/notes", /^(codex|claude|opencode|brainstorm-mix)\/[\w-]+(?:\.md|\/(?:index\.json|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.md))$/, 2);
    const docs = join(dirname(store), "docs");
    if ((await info(docs))?.isDirectory() && (await info(join(docs, "index.sqlite")))?.isFile()) {
      await database(join(docs, "index.sqlite"), "workbench/docs/index.sqlite");
    }
    if (await folder(captures, "workbench/captures")) {
      await database(join(captures, "captures.sqlite"), "workbench/captures/captures.sqlite");
      await tree(captures, "workbench/captures", /^(codex|claude|opencode|local)\/[\w-]+\/[\da-f-]+\/((screenshot|comparison|preview)\.png|recording\.webm)$/, 3);
    }
    for (const [key, pattern] of Object.entries({
      uploads: /\/clipboard-[\w-]+\.(png|jpg|jpeg|gif|webp|heic|heif)$/i, patches: /\.patch$/, snapshots: /\.patch$/, reports: /\.md$/,
    })) await tree(join(home, ".agent-workbench", key), "workbench/" + key, pattern);

    for (const [agent, profile] of Object.entries({ codex, claude, opencode })) {
      if (!await folder(profile, agent + "/profile")) continue;
      await tree(join(profile, "skills"), agent + "/skills", /^[^/]+\/SKILL\.md$/, 1);
      if (agent !== "opencode") await file(join(profile, "history.jsonl"), agent + "/history.jsonl");
      if (agent === "codex") {
        await file(join(profile, "session_index.jsonl"), "codex/session_index.jsonl");
        for (const key of ["sessions", "archived_sessions"]) {
          await tree(join(profile, key), "codex/" + key, /(^|\/)rollout-[^/]+\.jsonl$/);
        }
        const state = (await readdir(profile)).filter(key => /^state_\d+\.sqlite$/.test(key))
          .sort((a,b) => b.localeCompare(a, "en", { numeric: true }))[0];
        if (state) await database(join(profile, state), "codex/sessions.sqlite", "codex");
      }
      if (agent === "claude") {
        await tree(join(profile, "projects"), "claude/projects", /(\.jsonl$|\/sessions-index\.json$|\/memory\/[^/]+\.md$)/);
      }
    }
    await database(openCodeDatabasePath(), "opencode/sessions.sqlite", "opencode");
    await tree(join(data, "blobs"), "opencode/blobs", /^[a-f0-9]{64}$/, 0);
    totalFiles = files.length + pending.length + documents.length;
    report("compress", pending[0]?.name);
    for (const entry of pending) await writeFile(entry);
    for (const { path, content, size } of documents) {
      await text(path, content);
      files.push({ path, bytes: size });
      bytes += size;
    }
    report("finalize");
    await text("RESTORE.md", restoreGuide(files.map(file => file.path), skipped.length));
    await text("manifest.json", JSON.stringify({ version: 1, createdAt, files, skipped }, null, 2));
    archive.finalize();
    await finished;
    return { path, count: files.length, skipped: skipped.length };
  } catch (error) {
    archive.destroy();
    await finished.catch(() => {});
    throw error;
  }
}
