import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { visitSessionRecords } from "./sessionRecords.js";

export interface CodexProjectSession {
  cwd?: string;
  displayName: string;
  fileName: string;
  firstUserMessage: string;
  id: string;
  lastUpdated: string;
  messageCount: number;
  startTime: string;
}

export async function listCodexProjectSessions(projectRoot: string, includeEmpty = false): Promise<CodexProjectSession[]> {
  const root = normalizePath(projectRoot);
  const files = await findCodexRolloutFiles(codexSessionsDir());
  const sessions: Array<CodexProjectSession | undefined> = [];
  // Bound open descriptors and in-flight buffers while preserving file order.
  let next = 0;
  async function scan() {
    while (next < files.length) {
      const index = next++;
      const session = await loadCodexProjectSession(files[index]!, includeEmpty).catch(() => undefined);
      if (session?.cwd && normalizePath(session.cwd) === root) sessions[index] = session;
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, files.length) }, scan));

  const unique = new Map<string, CodexProjectSession>();
  for (const session of sessions) {
    if (session && !unique.has(session.id)) unique.set(session.id, session);
  }
  return [...unique.values()].sort((left, right) => Date.parse(right.lastUpdated) - Date.parse(left.lastUpdated));
}

export async function findLatestCodexProjectSession(projectRoot: string, since?: string): Promise<CodexProjectSession | undefined> {
  const sessions = await listCodexProjectSessions(projectRoot, true);
  const sinceMs = since ? Date.parse(since) : 0;
  return sessions.find((session) => Date.parse(session.startTime || session.lastUpdated) >= sinceMs - 3000) ?? sessions[0];
}

async function findCodexRolloutFiles(root: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { encoding: "utf8", withFileTypes: true });
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      return [];
    }
    throw error;
  }

  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(root, entry.name);
      if (entry.isDirectory()) {
        return findCodexRolloutFiles(path);
      }
      return entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith(".jsonl") ? [path] : [];
    }),
  );
  return nested.flat();
}

async function loadCodexProjectSession(filePath: string, includeEmpty: boolean): Promise<CodexProjectSession | undefined> {
  const fileName = basename(filePath);
  let cwd: string | undefined;
  let id = "";
  let timestamp = "";
  let firstUserMessage = "";
  let messageCount = 0;

  await visitSessionRecords(filePath, (record) => {
    if (isObject(record) && typeof record.id === "string" && !id) {
      id = record.id;
      timestamp = typeof record.timestamp === "string" ? record.timestamp : timestamp;
      return;
    }

    if (!isObject(record)) {
      return;
    }
    const type = typeof record.type === "string" ? record.type : "";
    const payload = isObject(record.payload) ? record.payload : undefined;
    if (type === "session_meta" && payload) {
      id = typeof payload.id === "string" ? payload.id : id;
      cwd = typeof payload.cwd === "string" ? payload.cwd : cwd;
      timestamp = typeof payload.timestamp === "string" ? payload.timestamp : timestamp;
      return;
    }
    if (type === "turn_context" && payload && typeof payload.cwd === "string") {
      cwd = payload.cwd;
      return;
    }
    if (type === "message" && typeof record.role === "string") {
      messageCount += 1;
      if (record.role === "user" && !firstUserMessage) {
        firstUserMessage = cleanCodexMessage(record.content);
      }
    }
  });

  if (!id || (!includeEmpty && messageCount === 0)) {
    return undefined;
  }

  const lastUpdated = timestamp || timestampFromRolloutFileName(fileName) || new Date(0).toISOString();
  const title = firstUserMessage || id;
  return {
    cwd,
    displayName: title,
    fileName,
    firstUserMessage: firstUserMessage || title,
    id,
    lastUpdated,
    messageCount,
    startTime: timestamp || lastUpdated,
  };
}

function cleanCodexMessage(content: unknown): string {
  if (typeof content === "string") {
    return content.trim().replace(/\s+/g, " ").slice(0, 180);
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((item) => {
      if (!isObject(item)) {
        return "";
      }
      return typeof item.text === "string" ? item.text : "";
    })
    .join(" ")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 180);
}

function timestampFromRolloutFileName(fileName: string): string | undefined {
  const match = /^rollout-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})/.exec(fileName);
  if (!match) {
    return undefined;
  }
  const stamp = match[1];
  if (!stamp) {
    return undefined;
  }
  const iso = `${stamp.replaceAll("-", ":").replace(/^(\d{4}):(\d{2}):(\d{2})T/, "$1-$2-$3T")}Z`;
  return Number.isNaN(Date.parse(iso)) ? undefined : iso;
}

function codexSessionsDir(): string {
  return join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions");
}

function normalizePath(path: string): string {
  return resolve(path);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object");
}

function isNodeError(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code === code);
}
