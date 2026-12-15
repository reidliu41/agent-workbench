import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { captureDefaults, captureKinds, captureOptions, type Capture, type CaptureCleanup, type CaptureFilter, type CaptureKind,
  type CapturePage, type CaptureScope, type CaptureSettings, type CaptureSummary } from "@agent-workbench/protocol";
import { defaultStorePath } from "./localStore.js";

export function captureRoot(store = process.env.AGENT_WORKBENCH_STORE_PATH ?? defaultStorePath()) {
  return resolve(process.env.AGENT_WORKBENCH_CAPTURE_DIR || join(dirname(store), "captures"));
}

function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { code: "CAPTURE_ERROR", statusCode });
}
export function captureScope(backend: string, session: string): CaptureScope {
  if (!["codex","claude","opencode","local"].includes(backend) || !/^[a-zA-Z0-9_-]{1,128}$/.test(session)) fail("Invalid capture session.");
  return { backend: backend as CaptureScope["backend"], session };
}

function directory(path: string, create = false) {
  if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
    fail("Capture storage requires a private, unlinked directory owned by this user.", 403);
  }
  return path;
}
function fileName(kind: CaptureKind) {
  if (!captureKinds.includes(kind)) fail("Invalid capture type.");
  return kind === "recording" ? "recording.webm" : kind + ".png";
}
function fileInfo(path: string) {
  const info = lstatSync(path);
  if (!info.isFile() || info.nlink !== 1) fail("Linked capture files are not supported.", 403);
  return info;
}
function readSettings(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Invalid capture preferences.");
  const next = { ...captureDefaults };
  for (const [name, choice] of Object.entries(value)) {
    if (name === "enabled" && typeof choice === "boolean") { next.enabled = choice; continue; }
    const key = name as keyof typeof captureOptions;
    if (!Object.hasOwn(captureOptions, key) || !(captureOptions[key] as readonly number[]).includes(choice)) fail("Invalid capture preference.");
    Object.assign(next, { [key]: choice });
  }
  return next;
}
function where(scope?: CaptureScope, filter: CaptureFilter = {}) {
  const args: (number | string)[] = [];
  let sql = " WHERE 1";
  if (scope) { sql += " AND backend=? AND session=?"; args.push(scope.backend, scope.session); }
  if (filter.kind) { fileName(filter.kind); sql += " AND kind=?"; args.push(filter.kind); }
  if (filter.before !== undefined) {
    if (!Number.isSafeInteger(filter.before) || filter.before <= 0) fail("Invalid capture date.");
    sql += " AND created<?"; args.push(filter.before);
  }
  return { sql, args };
}
const normalize = (item: Capture) => ({ ...item, pinned: Boolean(item.pinned) });

// Metadata only. No blob scanning, browser process, or database on normal session activity.
export class CaptureStore {
  private connection?: Database.Database;
  constructor(readonly root = captureRoot()) {}
  prepare() { directory(this.root, true); }
  close() { this.connection?.close(); this.connection = undefined; }

  private get db() {
    if (this.connection) return this.connection;
    this.prepare();
    const path = join(this.root, "captures.sqlite");
    closeSync(openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600));
    fileInfo(path);
    const db = new Database(path, { timeout: 500 });
    db.exec("CREATE TABLE IF NOT EXISTS preferences (id INTEGER PRIMARY KEY, value TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, backend TEXT, session TEXT, kind TEXT, created INTEGER, bytes INTEGER, width INTEGER, height INTEGER, pinned INTEGER DEFAULT 0);" +
      "CREATE INDEX IF NOT EXISTS by_session ON media(backend,session,created DESC);" +
      "CREATE INDEX IF NOT EXISTS by_date ON media(created DESC)");
    return this.connection = db;
  }
  get settings(): CaptureSettings {
    if (!this.connection && !existsSync(join(this.root, "captures.sqlite"))) return { ...captureDefaults };
    const json = this.db.prepare("SELECT value FROM preferences WHERE id=1").pluck().get() as string | undefined;
    return json ? readSettings(JSON.parse(json)) : { ...captureDefaults };
  }
  configure(input: Partial<CaptureSettings>) {
    readSettings(input);
    return this.db.transaction(() => {
      const value = readSettings({ ...this.settings, ...input });
      this.db.prepare("INSERT OR REPLACE INTO preferences VALUES(1,?)").run(JSON.stringify(value));
      return value;
    }).immediate();
  }
  summary(): CaptureSummary {
    const totals = this.db.prepare("SELECT kind,count(*) count,sum(bytes) bytes FROM media GROUP BY kind").all() as CaptureSummary["totals"];
    return { totals, used: totals.reduce((n, x) => n + x.bytes, 0), count: totals.reduce((n, x) => n + x.count, 0), limit: this.settings.limitGB * 1024 ** 3 };
  }
  list(scope?: CaptureScope, filter: CaptureFilter = {}, offset = 0): CapturePage {
    if (!Number.isSafeInteger(offset) || offset < 0) fail("Invalid capture page.");
    const { sql, args } = where(scope, filter);
    const order = filter.sort === "size" ? "bytes DESC," : "";
    const items = this.db.prepare("SELECT * FROM media" + sql + " ORDER BY pinned DESC," + order + "created DESC,id LIMIT 24 OFFSET ?").all(...args, offset) as Capture[];
    const total = this.db.prepare("SELECT count(*) FROM media" + sql).pluck().get(...args) as number;
    return { items: items.map(normalize), total, storage: this.summary(), settings: this.settings };
  }
  get(id: string, scope?: CaptureScope) {
    const { sql, args } = where(scope);
    const item = this.db.prepare("SELECT * FROM media" + sql + " AND id=?").get(...args, id) as Capture | undefined;
    if (!item) fail("Capture not found.", 404);
    return normalize(item);
  }
  pin(id: string, pinned: boolean, scope?: CaptureScope) {
    if (typeof pinned !== "boolean") fail("Invalid pin choice.");
    this.get(id, scope);
    this.db.prepare("UPDATE media SET pinned=? WHERE id=?").run(Number(pinned), id);
  }

  private folder(scope: CaptureScope, id: string, create = false) {
    captureScope(scope.backend, scope.session);
    if (!/^[a-f0-9-]{36}$/.test(id)) fail("Invalid capture ID.");
    const parent = directory(join(directory(this.root), scope.backend), create);
    return join(directory(join(parent, scope.session), create), id);
  }
  open(item: Capture, preview = false) {
    const folder = directory(this.folder(item, item.id));
    const path = join(folder, preview ? "preview.png" : fileName(item.kind));
    fileInfo(path);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) { closeSync(fd); fail("Invalid capture file."); }
    return { fd, size: info.size, type: !preview && item.kind === "recording" ? "video/webm" : "image/png" };
  }

  async create(scope: CaptureScope, kind: CaptureKind, render: (output: string, preview: string) => Promise<{ width: number; height: number }>) {
    const days = this.settings.retentionDays;
    if (days) this.expire(days);
    this.checkCapacity(1);
    const id = randomUUID();
    const destination = this.folder(scope, id, true);
    const staged = destination + ".tmp";
    mkdirSync(staged, { mode: 0o700 });
    const media = fileName(kind), names = [media, "preview.png"];
    let moved = false;
    try {
      const { width, height } = await render(join(staged, media), join(staged, "preview.png"));
      const sizes = names.map(name => fileInfo(join(directory(staged), name)).size);
      if (sizes.some(size => !size)) fail("Capture produced an empty file.");
      const bytes = sizes.reduce((a, b) => a + b);
      const item: Capture = { ...scope, id, kind, created: Date.now(), bytes, width, height, pinned: false };
      // Serialize the final quota check across simultaneous CLI processes.
      this.db.transaction(() => {
        this.checkCapacity(bytes);
        this.db.prepare("INSERT INTO media VALUES(@id,@backend,@session,@kind,@created,@bytes,@width,@height,0)").run(item);
        renameSync(staged, destination);
        moved = true;
      }).immediate();
      // A one-shot event wakes the gateway without polling or sharing its login token.
      const signal = join(this.root, ".ready-" + id);
      try { writeFileSync(signal, "", { flag: "wx", mode: 0o600 }); unlinkSync(signal); } catch { /* Gallery still works on refresh. */ }
      return { ...item, path: join(destination, media) };
    } catch (error) {
      this.removeFiles(moved ? destination : staged, names);
      throw error;
    }
  }
  private checkCapacity(bytes: number) {
    const { used, limit } = this.summary();
    if (used + bytes > limit) fail("Capture storage limit reached. Clean up or raise the limit in Settings.", 409);
  }
  private removeFiles(folder: string, names: string[]) {
    try { directory(folder); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    for (const name of names) {
      const target = join(folder, name);
      try { fileInfo(target); unlinkSync(target); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    // Leave unrelated content alone, even when removing a capture.
    try { rmdirSync(folder); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error; }
  }
  private remove(item: Capture) {
    this.removeFiles(this.folder(item, item.id), [fileName(item.kind), "preview.png"]);
    this.db.prepare("DELETE FROM media WHERE id=?").run(item.id);
  }
  delete(id: string, scope?: CaptureScope) {
    this.db.transaction(() => {
      const item = this.get(id, scope);
      if (item.pinned) fail("Unpin this capture before deleting it.", 409);
      this.remove(item);
    }).immediate();
  }
  private candidates(scope?: CaptureScope, filter?: CaptureFilter) {
    const { sql, args } = where(scope, filter);
    return this.db.prepare("SELECT * FROM media" + sql + " AND pinned=0 ORDER BY id").all(...args) as Capture[];
  }
  private expire(days: number) {
    const before = Date.now() - days * 86_400_000;
    for (const item of this.candidates(undefined, { before })) {
      this.db.transaction(() => {
        if (this.settings.retentionDays === days && this.db.prepare("SELECT 1 FROM media WHERE id=? AND pinned=0").get(item.id)) this.remove(item);
      }).immediate();
    }
  }
  async cleanup(scope?: CaptureScope, filter?: CaptureFilter, confirmed?: string): Promise<CaptureCleanup> {
    const items = this.candidates(scope, filter);
    const revision = createHash("sha256").update(JSON.stringify(items.map(x => x.id))).digest("hex");
    if (confirmed !== undefined) {
      if (confirmed !== revision) fail("The capture list changed. Review it again.", 409);
      // Yield between files so terminal traffic can continue during a large cleanup.
      for (const item of items) {
        this.delete(item.id, scope);
        await setImmediate();
      }
    }
    return { revision, count: items.length, bytes: items.reduce((sum, x) => sum + x.bytes, 0) };
  }
}
