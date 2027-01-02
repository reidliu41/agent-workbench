import { OPENCODE_SESSION_ID } from "../security/sessionId.js";
import { childEnvironment } from "../security/process.js";
import Database from "better-sqlite3";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { SessionQuestion } from "@agent-workbench/protocol";
import { cleanQuestionText } from "@agent-workbench/protocol";

export { OPENCODE_SESSION_ID } from "../security/sessionId.js";
export interface OpenCodeSession {
  id: string; cwd: string; displayName: string; startTime: string; lastUpdated: string;
  firstUserMessage: string; messageCount: number;
}
const catalogs = new Map<string, { signature: string; sessions: OpenCodeSession[] }>();

export function openCodeDatabasePath(): string {
  const directory = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode");
  return resolve(directory, process.env.OPENCODE_DB || "opencode.db");
}

function validateId(id: string): void {
  if (!OPENCODE_SESSION_ID.test(id)) throw new Error("Invalid OpenCode session ID.");
}

function read<T>(fallback: T, action: (db: Database.Database, table: string, columns: Set<string>) => T): T {
  let db: Database.Database;
  try { db = new Database(openCodeDatabasePath(), { readonly: true, fileMustExist: true, timeout: 100 }); }
  catch (error) {
    if (["SQLITE_CANTOPEN", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "") && !existsSync(openCodeDatabasePath())) return fallback;
    throw new Error("Could not read the OpenCode session database.");
  }
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('session_v2','session') ORDER BY name DESC LIMIT 1").get() as { name: string } | undefined;
    if (!table) return fallback;
    const columns = new Set((db.prepare(`PRAGMA table_info(${table.name})`).all() as { name: string }[]).map((column) => column.name));
    if (!["id", "directory", "title", "time_created", "time_updated"].every((column) => columns.has(column))) throw new Error("Unsupported OpenCode session database schema.");
    return action(db, table.name, columns);
  } finally { db.close(); }
}

function session(row: Record<string, unknown>): OpenCodeSession | undefined {
  if (typeof row.id !== "string" || !OPENCODE_SESSION_ID.test(row.id) || typeof row.directory !== "string" || !isAbsolute(row.directory)) return;
  const created = Number(row.time_created), updated = Number(row.time_updated);
  if (!Number.isFinite(created) || !Number.isFinite(updated) || Math.abs(created) > 8.64e15 || Math.abs(updated) > 8.64e15) return;
  return { id: row.id, cwd: row.directory, displayName: typeof row.title === "string" && row.title.trim() ? row.title.trim() : `OpenCode session ${row.id.slice(4, 12)}`,
    firstUserMessage: "", messageCount: 0, startTime: new Date(created).toISOString(), lastUpdated: new Date(updated).toISOString() };
}

/** Only the native metadata index is read. Never launch a CLI, scan transcripts,
 * migrate the native database, or retain credentials/tool/provider payloads. */
export async function listOpenCodeSessions(refresh = false): Promise<OpenCodeSession[]> {
  const file = openCodeDatabasePath();
  const metadata = await Promise.all([file, file + "-wal"].map(async (path) => {
    try { const info = await stat(path); return `${info.ino}:${info.size}:${info.mtimeMs}`; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing"; throw error; }
  }));
  if (metadata[0] === "missing") { catalogs.delete(file); return []; }
  const signature = metadata.join("|");
  const cached = catalogs.get(file);
  if (!refresh && cached?.signature === signature) return cached.sessions.map((item) => ({ ...item }));
  const sessions = read<OpenCodeSession[]>([], (db, table, columns) => {
    const filters = [columns.has("parent_id") ? "parent_id IS NULL" : "1", columns.has("time_archived") ? "(time_archived IS NULL OR time_archived = 0)" : "1"];
    return (db.prepare(`SELECT id, directory, title, time_created, time_updated FROM ${table} WHERE ${filters.join(" AND ")} ORDER BY time_updated DESC, id`).all() as Record<string, unknown>[])
      .flatMap((row) => { const value = session(row); return value ? [value] : []; });
  });
  catalogs.delete(file); catalogs.set(file, { signature, sessions });
  while (catalogs.size > 4) catalogs.delete(catalogs.keys().next().value!);
  return sessions.map((item) => ({ ...item }));
}

export function findOpenCodeSession(id: string): OpenCodeSession | undefined {
  validateId(id);
  return read<OpenCodeSession | undefined>(undefined, (db, table) => {
    const row = db.prepare(`SELECT id, directory, title, time_created, time_updated FROM ${table} WHERE id=?`).get(id) as Record<string, unknown> | undefined;
    return row ? session(row) : undefined;
  });
}

export function listOpenCodeSessionQuestions(id: string): SessionQuestion[] {
  validateId(id);
  return read<SessionQuestion[]>([], (db, table) => {
    if (table !== "session_v2") return [];
    return (db.prepare("SELECT id, time_created, CASE WHEN json_valid(data) THEN json_extract(data, '$.text') END AS text FROM session_message WHERE session_id=? AND type='user' ORDER BY seq").all(id) as { id: string; time_created: number; text: unknown }[])
      .flatMap((row) => {
        if (typeof row.text !== "string") return [];
        const text = cleanQuestionText(row.text);
        const time = Number(row.time_created);
        return text ? [{ id: row.id, text, createdAt: Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? new Date(time).toISOString() : undefined }] : [];
      });
  });
}

/** Only recent assistant text. Do not join reasoning, user input or tool results. */
export function openCodeAssistantText(id: string): string[] {
  validateId(id);
  return read<string[]>([], (db, table) => {
    if (table !== "session_v2") return [];
    const rows = db.prepare(`SELECT CASE WHEN json_valid(p.data) THEN substr(json_extract(p.data,'$.text'),1,65537) END AS text
      FROM (SELECT id,seq FROM session_message WHERE session_id=? AND type='assistant' ORDER BY seq DESC LIMIT 6) m
      JOIN session_part p ON p.message_id=m.id AND p.session_id=? AND p.type='text'
      ORDER BY m.seq DESC,p.ordinal DESC LIMIT 8`).all(id, id) as { text: unknown }[];
    return rows.flatMap(row => typeof row.text === "string" ? [row.text] : []);
  });
}

// Docs only imports public text parts from one assistant message. Do not
// truncate an answer, join adjacent turns or use the provider message body.
export function openCodeDocument(id: string, working = false, until?: number) {
  validateId(id);
  return read<{ text: string; key: string; at: number } | undefined>(undefined, (db, table) => {
    if (table !== "session_v2" || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_part'").get()) return;
    // A skill invoked by an active turn should see the previous reply.
    const before = working ? " AND seq < (SELECT max(seq) FROM session_message WHERE session_id=? AND type='user')" : "";
    const args: (string | number)[] = working ? [id, id] : [id];
    if (until !== undefined) args.push(until);
    const message = db.prepare("SELECT id,time_created FROM session_message WHERE session_id=? AND type='assistant'" + before +
      (until === undefined ? "" : " AND time_created<=?") + " ORDER BY seq DESC LIMIT 1")
      .get(...args) as { id: string; time_created: number } | undefined;
    if (!message) return;
    const parts = db.prepare(`SELECT CASE WHEN json_valid(data) THEN substr(json_extract(data,'$.text'),1,2097153) END AS body
      FROM session_part WHERE session_id=? AND message_id=? AND type='text' ORDER BY ordinal`).iterate(id, message.id);
    const values: string[] = [];
    let size = 0;
    for (const part of parts) {
      const text = (part as { body: unknown }).body;
      if (typeof text !== "string" || (size += Buffer.byteLength(text)) > 2097152) return;
      values.push(text);
    }
    if (size) return { text: values.join("\n"), key: message.id, at: message.time_created };
  });
}

export function openCodeSessionWorking(id: string): boolean {
  if (!OPENCODE_SESSION_ID.test(id)) return false;
  try {
    return read(false, (db, table, columns) => {
      if (!columns.has("time_busy") || !columns.has("time_idle")) return false;
      const row = db.prepare(`SELECT time_busy, time_idle FROM ${table} WHERE id=?`).get(id) as { time_busy?: number; time_idle?: number } | undefined;
      return Boolean(row?.time_busy && row.time_busy > (row.time_idle ?? 0));
    });
  } catch { return false; }
}

export async function deleteOpenCodeSession(id: string): Promise<string[]> {
  validateId(id);
  const ids = read<string[]>([], (db, table, columns) => columns.has("parent_id")
    ? (db.prepare(`WITH RECURSIVE descendants(id) AS (SELECT id FROM ${table} WHERE id=? UNION SELECT child.id FROM ${table} child JOIN descendants parent ON child.parent_id=parent.id) SELECT id FROM descendants`).all(id) as { id: string }[]).map((row) => row.id)
    : findOpenCodeSession(id) ? [id] : []);
  if (!ids.length) throw new Error("OpenCode session not found. Refresh the session list.");
  try { await promisify(execFile)(process.env.OPENCODE_CLI_COMMAND ?? "opencode", ["session", "delete", id], { env: childEnvironment(), timeout: 15000, maxBuffer: 131072 }); }
  catch { throw new Error("OpenCode could not delete this session. Check the native CLI and try again."); }
  if (ids.some((value) => findOpenCodeSession(value))) throw new Error("OpenCode did not confirm deletion. Refresh the session list.");
  catalogs.delete(openCodeDatabasePath());
  return ids;
}
