import Database from "better-sqlite3";
import { existsSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Turn = { seq: number; thread_id: string; turn_id: string; status: string; started_at: number };
const file = "thread_history_1.sqlite";
const fields = "rowid AS seq, thread_id, turn_id, status, started_at";

/** Optional local Codex index. One directory watch handles WAL rotation and
 * database creation. No transcript, item, command, error or model data is read. */
export class CodexTurnActivity {
  private watcher?: FSWatcher;
  private timer?: NodeJS.Timeout;
  private readonly live = new Map<string, string>();
  private cursor?: number;
  private since = 0;
  private refresh = false;

  constructor(
    private readonly known: (id: string) => boolean,
    private readonly change: (id: string, state: "working" | "finished" | "failed" | "idle") => void,
    private readonly home = process.env.CODEX_HOME || join(homedir(), ".codex"),
  ) {}

  start(added = false) {
    if (this.watcher) {
      // A new SSH thread can reach the index before the next normal catalog refresh.
      if (added) { this.refresh = true; this.schedule(); }
      return;
    }
    try {
      this.since = Math.floor(Date.now() / 1000);
      this.cursor = existsSync(join(this.home, file)) ? undefined : 0;
      this.watcher = watch(this.home, { persistent: false }, (_, name) => {
        if (name === file || name === file + "-wal" || name === file + "-journal") this.schedule();
      });
      this.watcher.on("error", () => this.close());
      if (this.cursor === undefined) this.schedule();
    } catch { /* Older or uninstalled Codex: the regular terminal signals still work. */ }
  }

  private schedule(retry = true) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      let db: Database.Database | undefined;
      try {
        db = new Database(join(this.home, file), { readonly: true, fileMustExist: true, timeout: 0 });
        this.read(db);
      } catch (error) {
        // A checkpoint can briefly lock the database. Never wait on the gateway thread.
        if (retry && (error as { code?: string }).code === "SQLITE_BUSY") this.schedule(false);
      } finally { db?.close(); }
    }, 250);
    this.timer.unref();
  }

  private read(db: Database.Database) {
    // Only a bounded tail at startup, then new rows and exact primary-key
    // lookups for outstanding turns, even if other sessions overtake them.
    const snapshot = this.cursor === undefined || this.refresh;
    const rows = db.prepare(`SELECT ${fields} FROM thread_turns WHERE rowid > ? ORDER BY rowid ${snapshot ? "DESC" : "ASC"} LIMIT 64`)
      .all(snapshot ? 0 : this.cursor) as Turn[];
    if (snapshot) rows.reverse();
    else if (rows.length === 64) this.schedule();
    if (this.live.size) {
      const lookup = db.prepare(`SELECT ${fields} FROM thread_turns WHERE thread_id = ? AND turn_id = ?`);
      for (const [id, turn] of this.live) {
        const row = lookup.get(id, turn) as Turn | undefined;
        if (row?.status === "inProgress") continue;
        this.live.delete(id);
        this.change(id, outcome(row?.status));
      }
    }
    const previous = this.cursor;
    this.cursor = rows.at(-1)?.seq ?? previous ?? 0;
    this.refresh = false;
    const latest = new Map(rows.map(row => [row.thread_id, row.turn_id]));
    for (const row of rows) {
      const id = row.thread_id;
      const fresh = previous !== undefined && row.seq > previous;
      if (!fresh && row.status !== "inProgress") continue;
      if (!this.known(id)) continue;
      if (row.status === "inProgress") {
        // A long-running turn may predate this gateway by hours. Trust its
        // native state unless a newer turn has superseded it.
        if (latest.get(id) !== row.turn_id || this.live.get(id) === row.turn_id) continue;
        this.live.set(id, row.turn_id);
        this.change(id, "working");
      } else if (row.started_at >= this.since) {
        // A short reply may start and finish inside one batch of writes.
        this.change(id, outcome(row.status));
      }
    }
  }

  forget(id: string) { this.live.delete(id); }

  close() {
    this.watcher?.close();
    this.watcher = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.refresh = false;
    for (const id of this.live.keys()) this.change(id, "idle");
    this.live.clear();
  }
}

function outcome(status?: string) {
  return status === "completed" ? "finished" : status === "failed" ? "failed" : "idle";
}
