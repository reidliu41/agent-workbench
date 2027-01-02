import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync, mkdirSync, closeSync, openSync } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  docKinds, docTasks, type DocKind, type DocOwner, type DocSummary, type DocMode,
  type DocConflict, type DocResolution, type DocVersion, type WorkbenchDoc
} from "@agent-workbench/protocol";
import { defaultStorePath } from "./localStore.js";
import { SESSION_UUID } from "../security/sessionId.js";

export const docBytes = 2 * 1024 * 1024;
export const docsRoot = (store = process.env.AGENT_WORKBENCH_STORE_PATH ?? defaultStorePath()) => resolve(dirname(store), "docs");
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export const docFolder = (project: string) => digest(project).slice(0, 24);
function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { code: "DOC_ERROR", statusCode });
}
function folder(path: string, create = false) {
  if (create) mkdirSync(path, { mode: 0o700, recursive: true });
  const st = lstatSync(path);
  if (!st.isDirectory() || (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o077)))) {
    fail("Docs requires a private directory owned by this user.", 403);
  }
  return path;
}

export function classifyDoc(text: string): DocKind {
  const head = text.trimStart().slice(0, 320).split("\n", 1)[0]!;
  if (/计划|规划|方案|路线图|\b(plan|roadmap)\b/i.test(head)) return "Plan";
  if (/报告|\breport\b/i.test(head)) return "Report";
  if (/\[[ xX]\]\s/.test(text) && docTasks(text).length) return "Plan";
  if (/分析|\banalysis\b/i.test(head)) return "Analysis";
  if (/调研|研究|\bresearch\b/i.test(head)) return "Research";
  if (/审查|\breview\b/i.test(head)) return "Review";
  if (/手册|教程|指南|\bguide\b/i.test(head)) return "Guide";
  return "General";
}

type Row = Omit<DocSummary, "pinned"> & { pinned: number; file: string };
const columns = "id,backend,session,project,title,kind,preview,pinned,created,updated,version,total,done";
function summary(row: Row): DocSummary {
  return { ...row, pinned: !!row.pinned };
}

export class DocTitleConflict extends Error {
  readonly code = "DOC_ERROR";
  readonly statusCode = 409;
  constructor(readonly conflict: DocConflict) {
    super("A document in this session has the same title but different text. Update it or save a new document.");
  }
}

// Keep title allocation cheap even for years of auto-saves with the same heading.
// The upper bound is always free, including when earlier copies have been removed.
function numberedTitle(title: string, taken: (name: string) => boolean) {
  const name = (n: number) => {
    const suffix = " (" + n + ")";
    const base = title.slice(0, 160 - suffix.length).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    return base + suffix;
  };
  let low = 1, high = 2;
  while (taken(name(high))) { low = high; high *= 2; }
  while (high - low > 1) {
    const mid = Math.floor((high + low) / 2);
    if (taken(name(mid))) low = mid;
    else high = mid;
  }
  return name(high);
}

export class DocumentStore {
  private db?: Database.Database;
  constructor(readonly root = docsRoot()) {}

  prepare() { folder(this.root, true); }
  close() { this.db?.close(); this.db = undefined; }

  private database() {
    if (this.db) return this.db;
    this.prepare();
    const path = join(this.root, "index.sqlite");
    closeSync(openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600));
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1 || (process.getuid && info.uid !== process.getuid())) fail("Invalid Docs index.", 403);
    const db = new Database(path, { timeout: 100 });
    try {
      db.pragma("journal_mode = WAL");
      db.pragma("foreign_keys = ON");
      db.exec("CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY,backend TEXT,session TEXT,project TEXT,title TEXT,kind TEXT,preview TEXT,pinned INTEGER,created TEXT,updated TEXT,version INTEGER,total INTEGER,done INTEGER,source TEXT UNIQUE);" +
        "CREATE INDEX IF NOT EXISTS by_session ON docs(backend,session,pinned,updated);" +
        "CREATE INDEX IF NOT EXISTS by_project ON docs(project,pinned,updated);" +
        "CREATE INDEX IF NOT EXISTS recent ON docs(pinned,updated);" +
        "CREATE TABLE IF NOT EXISTS revisions(id TEXT REFERENCES docs(id) ON DELETE CASCADE,version INTEGER,title TEXT,kind TEXT,updated TEXT,file TEXT,checksum TEXT,PRIMARY KEY(id,version));" +
        "CREATE INDEX IF NOT EXISTS by_checksum ON revisions(checksum,id,version);" +
        "CREATE INDEX IF NOT EXISTS by_title ON docs(backend,session,project,title COLLATE NOCASE,updated DESC,id DESC);" +
        "CREATE TABLE IF NOT EXISTS reply_links(source TEXT PRIMARY KEY,id TEXT REFERENCES docs(id) ON DELETE CASCADE);" +
        "CREATE INDEX IF NOT EXISTS linked_doc ON reply_links(id);" +
        "CREATE TABLE IF NOT EXISTS policies(backend TEXT,session TEXT,project TEXT,mode TEXT,PRIMARY KEY(backend,session));");
      this.db = db;
      return db;
    } catch (error) { db.close(); throw error; }
  }

  policies() {
    return this.database().prepare("SELECT * FROM policies").all() as (DocOwner & { mode: DocMode })[];
  }

  configure(owner: DocOwner, mode: DocMode) {
    if (!["off", "ask", "plans", "all"].includes(mode)) fail("Invalid document mode.");
    const db = this.database();
    if (mode === "off") db.prepare("DELETE FROM policies WHERE backend=? AND session=?").run(owner.backend, owner.session);
    else db.prepare("INSERT OR REPLACE INTO policies VALUES(?,?,?,?)").run(owner.backend, owner.session, owner.project, mode);
  }

  list(owner: DocOwner, scope = "session", query = "", offset = 0) {
    if (!["project", "session", "all"].includes(scope) || typeof query !== "string" || query.length > 160 ||
      !Number.isSafeInteger(offset) || offset < 0) fail("Invalid Docs filter.");
    const args: (string | number)[] = [];
    const where = [];
    if (scope === "session") { where.push("backend=? AND session=?"); args.push(owner.backend, owner.session); }
    if (scope === "project") { where.push("project=?"); args.push(owner.project); }
    if (query.trim()) {
      where.push("instr(lower(title || ' ' || kind || ' ' || preview),lower(?))>0");
      args.push(query.trim());
    }
    const rows = this.database().prepare("SELECT " + columns + " FROM docs" +
      (where.length ? " WHERE " + where.join(" AND ") : "") +
      " ORDER BY pinned DESC,updated DESC,id DESC LIMIT 51 OFFSET ?").all(...args, offset) as Row[];
    return { items: rows.slice(0, 50).map(summary), more: rows.length > 50 };
  }

  private path(project: string, file: string, create = false) {
    if (!SESSION_UUID.test(file)) fail("Invalid document file.");
    folder(this.root);
    const base = folder(join(this.root, "projects"), create);
    return join(folder(join(base, docFolder(project)), create), file + ".md");
  }

  private item(id: string) {
    if (typeof id !== "string" || !SESSION_UUID.test(id)) fail("Invalid document ID.");
    const row = this.database().prepare("SELECT " + columns + " FROM docs WHERE id=?").get(id) as Row | undefined;
    if (!row) fail("This document no longer exists.", 404);
    return summary(row);
  }

  async read(id: string, version?: number): Promise<WorkbenchDoc> {
    const item = this.item(id);
    const db = this.database();
    const entry = db.prepare("SELECT file,checksum,version,title,kind,updated FROM revisions WHERE id=? AND version=?")
      .get(id, version ?? item.version) as (DocVersion & { file: string; checksum: string }) | undefined;
    if (!entry) fail("Document revision unavailable.", 404);
    const { file, checksum, ...fields } = entry;
    const history = db.prepare("SELECT version,title,kind,updated FROM revisions WHERE id=? ORDER BY version DESC").all(id) as DocVersion[];
    const handle = await open(this.path(item.project, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size > docBytes || (process.getuid && info.uid !== process.getuid())) fail("Invalid document file.", 403);
      const text = await handle.readFile("utf8");
      if (digest(text) !== checksum) fail("This revision changed outside Workbench. Check the original Markdown file.", 409);
      if (entry.version !== item.version) {
        const tasks = entry.kind === "Plan" ? docTasks(text) : [];
        item.total = tasks.length;
        item.done = tasks.filter(t => t.done).length;
        item.preview = text.trim().slice(0, 400).replace(/\s+/g, " ");
      }
      return { ...item, ...fields, text, history };
    } finally { await handle.close(); }
  }

  async save(owner: DocOwner, input: {
    text: string; title?: string; kind?: DocKind; id?: string; version?: number; resolution?: DocResolution;
  }, sourceKey?: string) {
    const { text, id, resolution } = input;
    if (typeof text !== "string" || !text.trim() || text.includes("\0") || Buffer.byteLength(text) > docBytes)
      fail("Enter non-empty Markdown up to 2 MiB.");
    if (resolution !== undefined && (id !== undefined || (resolution !== "new" &&
      (!resolution || typeof resolution.id !== "string" || !Number.isSafeInteger(resolution.version)))))
      fail("Choose a document and version to update, or save as new.");
    const update = resolution === "new" ? undefined : resolution;
    const old = id !== undefined ? this.item(id) : update ? this.item(update.id) : undefined;
    if (old && old.version !== (update?.version ?? input.version))
      fail("Document changed. Copy your draft and reopen the latest version.", 409);
    const title = input.title ?? (update ? undefined : old?.title) ?? ((text.match(/^#\s+(.+)$/m)?.[1] ?? text.trim().split(/\r?\n/, 1)[0]!)
      .replace(/^[ #>*-]+/, "").replace(/[\x00-\x1f]/g, " ").trim().slice(0, 100) || "Untitled");
    const kind = input.kind ?? old?.kind ?? classifyDoc(text);
    if (typeof title !== "string" || !title.trim() || title.length > 160 || /[\x00-\x1f]/.test(title) || !docKinds.includes(kind))
      fail("Choose a document type and a title of up to 160 characters.");
    const docId = old?.id ?? randomUUID();
    const version = (old?.version ?? 0) + 1;
    const source = sourceKey ? digest(JSON.stringify([owner.backend, owner.session, sourceKey])) : null;
    const project = old?.project ?? owner.project;
    const db = this.database();
    const checksum = digest(text);
    const scope = [owner.backend, owner.session, owner.project];
    const titleWhere = "backend=? AND session=? AND project=? AND title=? COLLATE NOCASE";
    if (update && !db.prepare("SELECT 1 FROM docs WHERE " + titleWhere + " AND id=?").get(...scope, title.trim(), update.id))
      fail("Choose a matching document from this session.", 409);

    // A reply can also point at a manual document, or at a subsequent revision.
    // Remember that association even if the document is edited later.
    const linkReply = (target: string) => {
      if (source) db.prepare("INSERT OR IGNORE INTO reply_links(source,id) VALUES(?,?)").run(source, target);
    };
    const duplicate = (): string | undefined => {
      if (id !== undefined) return; // Explicit edits and restores always target their own history.
      if (source) {
        const linked = db.prepare("SELECT id FROM docs WHERE source=? UNION ALL SELECT id FROM reply_links WHERE source=? LIMIT 1")
          .get(source, source) as { id: string } | undefined;
        if (linked) return linked.id;
      }
      const match = db.prepare("SELECT d.id FROM revisions r JOIN docs d ON d.id=r.id AND d.version=r.version " +
        "WHERE r.checksum=? AND d.backend=? AND d.session=? AND d.project=? ORDER BY d.updated DESC,d.id DESC LIMIT 1")
        .get(checksum, ...scope) as { id: string } | undefined;
      if (match && source) {
        if (!db.inTransaction) return db.transaction(duplicate).immediate();
        linkReply(match.id);
      }
      return match?.id;
    };
    const availableTitle = () => {
      const requested = title.trim();
      if (old) return update ? old.title : requested;
      const match = db.prepare("SELECT " + columns + " FROM docs WHERE " + titleWhere + " ORDER BY updated DESC,id DESC LIMIT 1")
        .get(...scope, requested) as Row | undefined;
      if (!match) return requested;
      const taken = db.prepare("SELECT 1 FROM docs WHERE " + titleWhere);
      const candidate = numberedTitle(requested, name => !!taken.get(...scope, name));
      if (resolution !== "new") throw new DocTitleConflict({ existing: summary(match), suggestedTitle: candidate, replyKey: sourceKey });
      return candidate;
    };
    const found = duplicate();
    if (found) return this.read(found);
    if (!old && resolution !== "new") availableTitle();
    const tasks = kind === "Plan" ? docTasks(text) : [];
    const preview = text.trim().slice(0, 400).replace(/\s+/g, " ");
    const now = new Date().toISOString();
    const file = randomUUID();
    const path = this.path(project, file, true);
    // Publish only a fully written immutable file. No lock is held during file I/O.
    const handle = await open(path, "wx", 0o600);
    try {
      try { await handle.writeFile(text); } finally { await handle.close(); }
    } catch (err) { await unlink(path).catch(() => {}); throw err; }
    let retired: { file: string }[] = [];
    let existing: string | undefined;
    try {
      db.transaction(() => {
        const conflict = duplicate();
        if (conflict) { existing = conflict; return; }
        const name = availableTitle();
        const fields = [name, kind, preview, now, version, tasks.length, tasks.filter(t => t.done).length];
        if (old) {
          if (!db.prepare("UPDATE docs SET title=?,kind=?,preview=?,updated=?,version=?,total=?,done=? WHERE id=? AND version=?")
            .run(...fields, docId, old.version).changes) fail("Document changed. Copy your draft and reopen the latest version.", 409);
          linkReply(docId);
        } else {
          db.prepare("INSERT INTO docs(id,backend,session,project,pinned,created,source,title,kind,preview,updated,version,total,done) VALUES(?,?,?,?,0,?,?,?,?,?,?,?,?,?)")
            .run(docId, owner.backend, owner.session, project, now, source, ...fields);
        }
        db.prepare("INSERT INTO revisions VALUES(?,?,?,?,?,?,?)").run(docId, version, name, kind, now, file, checksum);
        if (version > 20) retired = db.prepare("DELETE FROM revisions WHERE id=? AND version<=? RETURNING file").all(docId, version - 20) as { file: string }[];
      }).immediate();
    } catch (err) { await unlink(path).catch(() => {}); throw err; }
    if (existing) { await unlink(path); return this.read(existing); }
    for (const row of retired) await unlink(this.path(project, row.file)).catch(() => {});
    return this.read(docId);
  }

  pin(id: string, pinned: boolean) {
    this.item(id);
    if (typeof pinned !== "boolean") fail("Choose a pin setting.");
    this.database().prepare("UPDATE docs SET pinned=? WHERE id=?").run(+pinned, id);
  }

  async delete(id: string, version: number, confirmed: string) {
    const item = this.item(id);
    const db = this.database();
    const files = db.transaction(() => {
      const rows = db.prepare("SELECT file FROM revisions WHERE id=?").all(id) as { file: string }[];
      if (confirmed !== item.title || item.version !== version ||
        !db.prepare("DELETE FROM docs WHERE id=? AND version=?").run(id, version).changes) fail("Document changed. Reopen it before deleting.", 409);
      return rows;
    }).immediate();
    for (const row of files) await unlink(this.path(item.project, row.file)).catch(err => { if (err.code !== "ENOENT") throw err; });
  }
}
