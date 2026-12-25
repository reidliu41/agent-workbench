import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, parse, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  CAPTURE_FILE_LIMIT,
  captureDefaults,
  captureKinds,
  captureOptions,
  type Capture,
  type CaptureCleanup,
  type CaptureFilter,
  type CaptureKind,
  type CapturePage,
  type CaptureScope,
  type CaptureSettings,
  type CaptureSummary,
} from "@agent-workbench/protocol";
import { defaultStorePath } from "./localStore.js";

const nativeSession = /^[a-zA-Z0-9_-]{1,128}$/;
const captureId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function captureRoot(store = process.env.AGENT_WORKBENCH_STORE_PATH ?? defaultStorePath()) {
  return resolve(process.env.AGENT_WORKBENCH_CAPTURE_DIR || join(dirname(store), "captures"));
}

function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { code: "CAPTURE_ERROR", statusCode });
}

export function captureScope(backend: string, session: string): CaptureScope {
  const supported = ["codex", "claude", "opencode", "hermes", "local"].includes(backend);
  const valid = backend === "hermes"
    ? /^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}:)?[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(session)
    : nativeSession.test(session);
  if (!supported || !valid) fail("Invalid capture session.");
  return { backend: backend as CaptureScope["backend"], session };
}

export function captureTaskScope(task: {
  backendId: string;
  id: string;
  agentSessionId?: string;
  agentSessionProfile?: string;
}): CaptureScope {
  const id = task.agentSessionId || task.id;
  const session = task.backendId === "hermes" ? `${task.agentSessionProfile ?? "default"}:${id}` : id;
  return captureScope(task.backendId, session);
}

function sessionFolder(session: string): string {
  const encoded = encodeURIComponent(session);
  if (encoded.length > 384 || /[\\/]/.test(encoded)) fail("Invalid capture session.");
  return encoded;
}

function directory(path: string, create = false): string {
  const target = resolve(path);
  const { root } = parse(target);
  const parts = target.slice(root.length).split(/[\\/]+/).filter(Boolean);
  if (parts.length > 64) fail("Capture storage path is too deep.", 403);
  let current = root;
  for (const part of [undefined, ...parts]) {
    if (part) current = join(current, part);
    let info = lstatSync(current, { throwIfNoEntry: false });
    if (!info && create) {
      try {
        mkdirSync(current, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      info = lstatSync(current, { throwIfNoEntry: false });
    }
    if (!info?.isDirectory() || info.isSymbolicLink()) {
      fail("Capture storage requires unlinked directories.", 403);
    }
  }
  const info = lstatSync(target);
  if (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077))) {
    fail("Capture storage must be private and owned by this user.", 403);
  }
  return target;
}

function fileName(kind: CaptureKind): string {
  if (!captureKinds.includes(kind)) fail("Invalid capture type.");
  return kind === "recording" ? "recording.webm" : `${kind}.png`;
}

function fileInfo(path: string) {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > CAPTURE_FILE_LIMIT) {
    fail("Capture files must be bounded, regular, unlinked files.", 403);
  }
  return info;
}

function readSettings(value: unknown): CaptureSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Invalid capture preferences.");
  const next = { ...captureDefaults };
  for (const [name, choice] of Object.entries(value)) {
    if (name === "enabled" && typeof choice === "boolean") {
      next.enabled = choice;
      continue;
    }
    const key = name as keyof typeof captureOptions;
    if (!Object.hasOwn(captureOptions, key) || !(captureOptions[key] as readonly number[]).includes(choice as number)) {
      fail("Invalid capture preference.");
    }
    Object.assign(next, { [key]: choice });
  }
  return next;
}

function where(scope?: CaptureScope, filter: CaptureFilter = {}) {
  const args: (number | string)[] = [];
  let sql = " WHERE 1";
  if (scope) {
    captureScope(scope.backend, scope.session);
    sql += " AND backend=? AND session=?";
    args.push(scope.backend, scope.session);
  }
  if (filter.kind) {
    fileName(filter.kind);
    sql += " AND kind=?";
    args.push(filter.kind);
  }
  if (filter.before !== undefined) {
    if (!Number.isSafeInteger(filter.before) || filter.before <= 0) fail("Invalid capture date.");
    sql += " AND created<?";
    args.push(filter.before);
  }
  return { sql, args };
}

function normalize(item: Capture): Capture {
  captureScope(item.backend, item.session);
  if (!captureId.test(item.id) || !Number.isSafeInteger(item.created) || item.created <= 0 ||
      !Number.isSafeInteger(item.bytes) || item.bytes <= 0 || item.bytes > CAPTURE_FILE_LIMIT * 2 ||
      !Number.isInteger(item.width) || !Number.isInteger(item.height) ||
      item.width <= 0 || item.height <= 0 || item.width > 7680 || item.height > 8192) {
    fail("Invalid capture metadata.", 403);
  }
  fileName(item.kind);
  return { ...item, pinned: Boolean(item.pinned) };
}

export class CaptureStore {
  private connection?: Database.Database;

  constructor(readonly root = captureRoot()) {}

  prepare(): void {
    directory(this.root, true);
  }

  close(): void {
    this.connection?.close();
    this.connection = undefined;
  }

  private get db(): Database.Database {
    if (this.connection) return this.connection;
    this.prepare();
    const path = join(this.root, "captures.sqlite");
    closeSync(openSync(path, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0), 0o600));
    fileInfo(path);
    const db = new Database(path, { timeout: 500 });
    db.pragma("journal_mode = DELETE");
    db.pragma("trusted_schema = OFF");
    db.exec("CREATE TABLE IF NOT EXISTS preferences (id INTEGER PRIMARY KEY, value TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, backend TEXT, session TEXT, kind TEXT, created INTEGER, bytes INTEGER, width INTEGER, height INTEGER, pinned INTEGER DEFAULT 0);" +
      "CREATE INDEX IF NOT EXISTS by_session ON media(backend,session,created DESC);" +
      "CREATE INDEX IF NOT EXISTS by_date ON media(created DESC)");
    this.connection = db;
    return db;
  }

  get settings(): CaptureSettings {
    if (!this.connection && !existsSync(join(this.root, "captures.sqlite"))) return { ...captureDefaults };
    const json = this.db.prepare("SELECT value FROM preferences WHERE id=1").pluck().get() as string | undefined;
    return json ? readSettings(JSON.parse(json)) : { ...captureDefaults };
  }

  configure(input: Partial<CaptureSettings>): CaptureSettings {
    readSettings(input);
    return this.db.transaction(() => {
      const value = readSettings({ ...this.settings, ...input });
      this.db.prepare("INSERT OR REPLACE INTO preferences VALUES(1,?)").run(JSON.stringify(value));
      return value;
    }).immediate();
  }

  summary(): CaptureSummary {
    const totals = this.db.prepare("SELECT kind,count(*) count,sum(bytes) bytes FROM media GROUP BY kind").all() as CaptureSummary["totals"];
    return {
      totals,
      used: totals.reduce((sum, item) => sum + item.bytes, 0),
      count: totals.reduce((sum, item) => sum + item.count, 0),
      limit: this.settings.limitGB * 1024 ** 3,
    };
  }

  list(scope?: CaptureScope, filter: CaptureFilter = {}, offset = 0): CapturePage {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) fail("Invalid capture page.");
    const { sql, args } = where(scope, filter);
    const order = filter.sort === "size" ? "bytes DESC," : "";
    const items = this.db.prepare("SELECT * FROM media" + sql +
      " ORDER BY pinned DESC," + order + "created DESC,id LIMIT 24 OFFSET ?").all(...args, offset) as Capture[];
    const total = this.db.prepare("SELECT count(*) FROM media" + sql).pluck().get(...args) as number;
    return { items: items.map(normalize), total, storage: this.summary(), settings: this.settings };
  }

  get(id: string, scope?: CaptureScope): Capture {
    if (!captureId.test(id)) fail("Invalid capture ID.");
    const { sql, args } = where(scope);
    const item = this.db.prepare("SELECT * FROM media" + sql + " AND id=?").get(...args, id) as Capture | undefined;
    if (!item) fail("Capture not found.", 404);
    return normalize(item);
  }

  pin(id: string, pinned: boolean, scope?: CaptureScope): void {
    if (typeof pinned !== "boolean") fail("Invalid pin choice.");
    this.get(id, scope);
    this.db.prepare("UPDATE media SET pinned=? WHERE id=?").run(Number(pinned), id);
  }

  private folder(scope: CaptureScope, id: string, create = false): string {
    captureScope(scope.backend, scope.session);
    if (!captureId.test(id)) fail("Invalid capture ID.");
    const parent = directory(join(directory(this.root), scope.backend), create);
    const owner = directory(join(parent, sessionFolder(scope.session)), create);
    return join(owner, id);
  }

  open(item: Capture, preview = false): { fd: number; size: number; type: string } {
    const folder = directory(this.folder(item, item.id));
    const path = join(folder, preview ? "preview.png" : fileName(item.kind));
    fileInfo(path);
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > CAPTURE_FILE_LIMIT) {
      closeSync(fd);
      fail("Invalid capture file.", 403);
    }
    return { fd, size: info.size, type: !preview && item.kind === "recording" ? "video/webm" : "image/png" };
  }

  async create(
    scope: CaptureScope,
    kind: CaptureKind,
    render: (output: string, preview: string) => Promise<{ width: number; height: number }>,
  ): Promise<Capture & { path: string }> {
    const days = this.settings.retentionDays;
    if (days) this.expire(days);
    this.checkCapacity(1);
    const id = randomUUID();
    const destination = this.folder(scope, id, true);
    const staged = `${destination}.tmp`;
    mkdirSync(staged, { mode: 0o700 });
    const media = fileName(kind);
    const names = [media, "preview.png"];
    try {
      const { width, height } = await render(join(staged, media), join(staged, "preview.png"));
      if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width > 7680 || height > 8192) {
        fail("Capture produced invalid dimensions.");
      }
      const sizes = names.map((name) => fileInfo(join(directory(staged), name)).size);
      if (sizes.some((size) => !size)) fail("Capture produced an empty file.");
      const bytes = sizes.reduce((sum, size) => sum + size, 0);
      if (bytes > CAPTURE_FILE_LIMIT) fail("Capture exceeds the per-file storage limit.", 413);
      const item: Capture = { ...scope, id, kind, created: Date.now(), bytes, width, height, pinned: false };
      this.db.transaction(() => {
        this.checkCapacity(bytes);
        this.db.prepare("INSERT INTO media VALUES(@id,@backend,@session,@kind,@created,@bytes,@width,@height,0)").run(item);
        if (existsSync(destination)) fail("Capture destination already exists.", 409);
        renameSync(staged, destination);
      }).immediate();
      const signal = join(this.root, `.ready-${id}`);
      try {
        writeFileSync(signal, "", { flag: "wx", mode: 0o600 });
        unlinkSync(signal);
      } catch {
        // The gallery also refreshes on demand.
      }
      return { ...item, path: join(destination, media) };
    } catch (error) {
      this.removeFiles(existsSync(destination) ? destination : staged, names);
      throw error;
    }
  }

  private checkCapacity(bytes: number): void {
    const { used, limit } = this.summary();
    if (!Number.isSafeInteger(bytes) || bytes < 0 || used + bytes > limit) {
      fail("Capture storage limit reached. Clean up or raise the limit in Settings.", 409);
    }
  }

  private removeFiles(folder: string, names: string[]): void {
    const info = lstatSync(folder, { throwIfNoEntry: false });
    if (!info) return;
    if (!info.isDirectory() || info.isSymbolicLink()) fail("Invalid capture directory.", 403);
    for (const name of names) {
      const target = join(folder, name);
      try {
        fileInfo(target);
        unlinkSync(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    try {
      rmdirSync(folder);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
    }
  }

  private remove(item: Capture): void {
    const parent = dirname(this.folder(item, item.id));
    this.removeFiles(this.folder(item, item.id), [fileName(item.kind), "preview.png"]);
    try {
      rmdirSync(parent);
    } catch {
      // Keep session folders that still contain other captures.
    }
    this.db.prepare("DELETE FROM media WHERE id=?").run(item.id);
  }

  delete(id: string, scope?: CaptureScope): void {
    this.db.transaction(() => {
      const item = this.get(id, scope);
      if (item.pinned) fail("Unpin this capture before deleting it.", 409);
      this.remove(item);
    }).immediate();
  }

  private candidates(scope?: CaptureScope, filter?: CaptureFilter): Capture[] {
    const { sql, args } = where(scope, filter);
    return (this.db.prepare("SELECT * FROM media" + sql + " AND pinned=0 ORDER BY id").all(...args) as Capture[]).map(normalize);
  }

  private expire(days: number): void {
    const before = Date.now() - days * 86_400_000;
    for (const item of this.candidates(undefined, { before })) {
      this.db.transaction(() => {
        if (this.settings.retentionDays === days && this.db.prepare("SELECT 1 FROM media WHERE id=? AND pinned=0").get(item.id)) {
          this.remove(item);
        }
      }).immediate();
    }
  }

  async cleanup(scope?: CaptureScope, filter?: CaptureFilter, confirmed?: string): Promise<CaptureCleanup> {
    const items = this.candidates(scope, filter);
    const revision = createHash("sha256").update(JSON.stringify(items.map((item) => item.id))).digest("hex");
    if (confirmed !== undefined) {
      if (confirmed !== revision) fail("The capture list changed. Review it again.", 409);
      for (const item of items) {
        this.delete(item.id, scope);
        await setImmediate();
      }
    }
    return { revision, count: items.length, bytes: items.reduce((sum, item) => sum + item.bytes, 0) };
  }
}
