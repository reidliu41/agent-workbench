import Database from "better-sqlite3";
import { execFile } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { sanitizedChildEnv } from "../security/token.js";

export const HERMES_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const HERMES_PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const SESSION_LIMIT = 500;
const PROFILE_LIMIT = 64;

export interface HermesSession {
  id: string;
  cwd: string;
  displayName: string;
  startTime: string;
  lastUpdated: string;
  firstUserMessage: string;
  messageCount: number;
  profile?: string;
}

interface SessionRow extends Record<string, unknown> {
  id?: unknown;
  cwd?: unknown;
  displayName?: unknown;
  startTime?: unknown;
  lastUpdated?: unknown;
  firstUserMessage?: unknown;
  messageCount?: unknown;
}

type Profile = string | undefined;

const columnAliases = {
  id: ["id", "session_id"],
  cwd: ["cwd", "directory", "working_directory", "working_dir", "worktree_path", "workspace_path", "project_path", "project_dir"],
  displayName: ["display_name", "title", "name", "summary"],
  startTime: ["created_at", "created", "started_at", "start_time", "time_created"],
  lastUpdated: ["updated_at", "last_updated", "last_activity", "last_active_at", "time_updated"],
  firstUserMessage: ["first_user_message", "first_message", "preview", "user_message"],
  messageCount: ["message_count", "messages_count", "turn_count"],
} as const;

export function validateHermesSessionId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !HERMES_SESSION_ID.test(id)) {
    throw Object.assign(new Error("Invalid Mad Hermes session ID."), {
      statusCode: 400,
      code: "INVALID_HERMES_SESSION_ID",
    });
  }
}

export function validateHermesProfile(profile: unknown): asserts profile is Profile {
  if (profile === undefined) return;
  if (typeof profile !== "string" || !HERMES_PROFILE_NAME.test(profile) || profile.includes("..")) {
    throw Object.assign(new Error("Invalid Mad Hermes profile name."), {
      statusCode: 400,
      code: "INVALID_HERMES_PROFILE",
    });
  }
}

export function hermesHome(): string {
  return resolve(process.env.HERMES_HOME ?? join(homedir(), ".hermes"));
}

function rejectLink(path: string, directory: boolean): boolean {
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile())) {
      throw Object.assign(new Error("Mad Hermes session paths must not use symbolic links or special files."), {
        statusCode: 400,
        code: "INVALID_HERMES_PROFILE",
      });
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function databasePath(profile: Profile): string {
  validateHermesProfile(profile);
  const home = hermesHome();
  if (profile === undefined) return join(home, "state.db");
  const profiles = resolve(home, "profiles");
  rejectLink(profiles, true);
  const directory = resolve(profiles, profile);
  const contained = relative(profiles, directory);
  if (!contained || contained === ".." || contained.startsWith(`..${sep}`) || isAbsolute(contained)) {
    throw Object.assign(new Error("Invalid Mad Hermes profile path."), {
      statusCode: 400,
      code: "INVALID_HERMES_PROFILE",
    });
  }
  rejectLink(directory, true);
  return join(directory, "state.db");
}

function availableProfiles(): Profile[] {
  const home = hermesHome();
  const root = join(home, "profiles");
  try {
    if (!rejectLink(root, true)) return [undefined];
    return [
      undefined,
      ...readdirSync(root, { withFileTypes: true })
        .filter((entry) => HERMES_PROFILE_NAME.test(entry.name) && !entry.name.includes(".."))
        .sort((left, right) => left.name.localeCompare(right.name))
        .slice(0, PROFILE_LIMIT)
        .flatMap((entry) => {
          const directory = join(root, entry.name);
          try {
            if (!rejectLink(directory, true)) return [];
            const file = join(directory, "state.db");
            return rejectLink(file, false) ? [entry.name] : [];
          } catch {
            return [];
          }
        }),
    ];
  } catch {
    return [undefined];
  }
}

function selectedColumns(columns: Set<string>): string[] {
  const fields = Object.entries(columnAliases) as Array<[keyof typeof columnAliases, readonly string[]]>;
  return fields.flatMap(([field, aliases]) => {
    const column = aliases.find((candidate) => columns.has(candidate));
    return column ? [`"${column}" AS "${field}"`] : [];
  });
}

function timestamp(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && value.trim() !== "") return timestamp(numeric);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const absolute = Math.abs(value);
  const milliseconds = absolute < 1e11 ? value * 1000 : absolute < 1e14 ? value : absolute < 1e17 ? value / 1000 : value / 1e6;
  if (!Number.isFinite(milliseconds) || Math.abs(milliseconds) > 8.64e15) return undefined;
  const date = new Date(milliseconds);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function plainText(value: unknown, limit: number, singleLine = false): string {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trim();
  return (singleLine ? cleaned.replace(/\s+/g, " ") : cleaned).slice(0, limit);
}

function sessionFromRow(row: SessionRow, profile: Profile): HermesSession | undefined {
  if (typeof row.id !== "string" || !HERMES_SESSION_ID.test(row.id)) return undefined;
  if (typeof row.cwd !== "string" || !isAbsolute(row.cwd) || /[\x00-\x1f\x7f]/.test(row.cwd)) return undefined;
  const startTime = timestamp(row.startTime) ?? timestamp(row.lastUpdated) ?? new Date(0).toISOString();
  const lastUpdated = timestamp(row.lastUpdated) ?? startTime;
  const rawCount = Number(row.messageCount);
  return {
    id: row.id,
    cwd: row.cwd,
    displayName: plainText(row.displayName, 180, true) || plainText(row.firstUserMessage, 180, true) || `Mad Hermes session ${row.id.slice(0, 8)}`,
    startTime,
    lastUpdated,
    firstUserMessage: plainText(row.firstUserMessage, 500),
    messageCount: Number.isSafeInteger(rawCount) && rawCount >= 0 ? rawCount : 0,
    profile,
  };
}

function readDatabase<T>(profile: Profile, fallback: T, query: (db: Database.Database, columns: Set<string>) => T): T {
  validateHermesProfile(profile);
  const file = databasePath(profile);
  let db: Database.Database | undefined;
  try {
    if (!rejectLink(file, false)) return fallback;
    db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions' LIMIT 1").get();
    if (!table) return fallback;
    const columns = new Set((db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).map((column) => column.name));
    if (!columnAliases.id.some((column) => columns.has(column)) || !columnAliases.cwd.some((column) => columns.has(column))) return fallback;
    return query(db, columns);
  } catch (error) {
    if ((error as { statusCode?: unknown }).statusCode === 400) throw error;
    return fallback;
  } finally {
    db?.close();
  }
}

function sessionQuery(columns: Set<string>, where = ""): string {
  return `SELECT ${selectedColumns(columns).join(", ")} FROM sessions ${where}`;
}

function orderedSessions(rows: SessionRow[], profile: Profile): HermesSession[] {
  return rows.flatMap((row) => {
    const session = sessionFromRow(row, profile);
    return session ? [session] : [];
  });
}

/** Read only native metadata. Never inspect transcripts, provider settings or credential payloads. */
export async function listHermesSessions(): Promise<HermesSession[]> {
  const profiles = availableProfiles();
  const sessions = profiles.flatMap((profile) => readDatabase<HermesSession[]>(profile, [], (db, columns) => {
    const order = columnAliases.lastUpdated.find((column) => columns.has(column)) ?? columnAliases.id.find((column) => columns.has(column))!;
    const rows = db.prepare(`${sessionQuery(columns)} ORDER BY "${order}" DESC, "id" LIMIT ${SESSION_LIMIT}`).all() as SessionRow[];
    return orderedSessions(rows, profile);
  }));
  const seen = new Set<string>();
  return sessions
    .filter((session) => {
      if (seen.has(session.id)) return false;
      seen.add(session.id);
      return true;
    })
    .sort((left, right) => Date.parse(right.lastUpdated) - Date.parse(left.lastUpdated) || left.id.localeCompare(right.id) || (left.profile ?? "").localeCompare(right.profile ?? ""))
    .slice(0, SESSION_LIMIT);
}

export function findHermesSession(id: string, profile?: string): HermesSession | undefined {
  validateHermesSessionId(id);
  validateHermesProfile(profile);
  const profiles = profile === undefined ? availableProfiles() : [profile];
  const matches = profiles
    .flatMap((candidate) => readDatabase<HermesSession[]>(candidate, [], (db, columns) => {
      const idColumn = columnAliases.id.find((column) => columns.has(column))!;
      const row = db.prepare(`${sessionQuery(columns, `WHERE "${idColumn}"=?`)} LIMIT 1`).get(id) as SessionRow | undefined;
      return row ? orderedSessions([row], candidate) : [];
    }));
  if (matches.length > 1) {
    throw Object.assign(new Error("Mad Hermes session ID exists in multiple profiles. Choose its profile."), {
      statusCode: 400,
      code: "AMBIGUOUS_HERMES_SESSION",
    });
  }
  return matches[0];
}

export function hermesSessionResumeArgs(session: Pick<HermesSession, "id" | "profile">): string[];
export function hermesSessionResumeArgs(id: string, profile?: string): string[];
export function hermesSessionResumeArgs(value: string | Pick<HermesSession, "id" | "profile">, profile?: string): string[] {
  const id = typeof value === "string" ? value : value.id;
  const selectedProfile = typeof value === "string" ? profile : value.profile;
  validateHermesSessionId(id);
  validateHermesProfile(selectedProfile);
  return selectedProfile ? ["--profile", selectedProfile, "--session", id] : ["--session", id];
}

export async function deleteHermesSession(id: string, profile?: string): Promise<string[]> {
  const session = findHermesSession(id, profile);
  if (!session) throw new Error("Mad Hermes session not found. Refresh the session list.");
  validateHermesProfile(session.profile);
  try {
    await promisify(execFile)(process.env.HERMES_CLI_COMMAND ?? "hermes", [
      ...(session.profile ? ["--profile", session.profile] : []),
      "session",
      "delete",
      session.id,
    ], {
      timeout: 15000,
      maxBuffer: 131072,
      env: sanitizedChildEnv(),
    });
  } catch {
    throw new Error("Mad Hermes could not delete this session. Check the native CLI and try again.");
  }
  if (findHermesSession(session.id, session.profile)) {
    throw new Error("Mad Hermes did not confirm deletion. Refresh the session list.");
  }
  return [session.id];
}
