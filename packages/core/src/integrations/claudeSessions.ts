import { SESSION_UUID } from "../security/sessionId.js";
import { createReadStream } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { cleanQuestionText, type SessionQuestion } from "@agent-workbench/protocol";

export interface ClaudeProjectSession {
  cwd?: string;
  fileName?: string;
  filePath: string;
  displayName: string;
  firstUserMessage: string;
  id: string;
  lastUpdated: string;
  messageCount: number;
  startTime: string;
  version?: string;
}

interface SessionIndex {
  inode: number;
  offset: number;
  modified: number;
  session: ClaudeProjectSession;
  title: string;
  summary: string;
  questions?: SessionQuestion[];
  seen: Set<string>;
}
const indexes = new Map<string, SessionIndex>();
const reading = new Map<string, Promise<SessionIndex | undefined>>();
let directoryCache: { root: string; at: number; files: string[] } | undefined;
let directoryRead: { root: string; promise: Promise<string[]> } | undefined;

function claudeHome(): string { return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"); }

// Only top-level UUID transcripts are conversations. Agent transcripts live
// below <session>/subagents and must not become independent user sessions.
async function sessionFiles(refresh = false): Promise<string[]> {
  const root = join(claudeHome(), "projects");
  if (!refresh && directoryCache?.root === root && Date.now() - directoryCache.at < 1000) return directoryCache.files;
  if (directoryRead?.root === root) return directoryRead.promise;
  const promise = (async () => {
    let projects;
    try { projects = await readdir(root, { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const files: string[] = [];
    // Bounded filesystem work also keeps large catalogs from flooding the pool.
    for (let i = 0; i < projects.length; i += 8) {
      const groups = await Promise.all(projects.slice(i, i + 8).filter((entry) => entry.isDirectory()).map(async (project) => {
        try {
          return (await readdir(join(root, project.name), { withFileTypes: true }))
            .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl") && SESSION_UUID.test(entry.name.slice(0, -6)))
            .map((entry) => join(root, project.name, entry.name));
        } catch (error) { if (["ENOENT", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return []; throw error; }
      }));
      files.push(...groups.flat());
    }
    directoryCache = { root, at: Date.now(), files };
    const present = new Set(files);
    for (const path of indexes.keys()) if (path.startsWith(root + sep) && !present.has(path)) indexes.delete(path);
    return files;
  })();
  directoryRead = { root, promise };
  try { return await promise; } finally { if (directoryRead?.promise === promise) directoryRead = undefined; }
}

export async function listClaudeSessions(refresh = false): Promise<ClaudeProjectSession[]> {
  const files = await sessionFiles(refresh);
  const sessions: ClaudeProjectSession[] = [];
  for (let i = 0; i < files.length; i += 8) {
    const group = await Promise.all(files.slice(i, i + 8).map((file) => readIndex(file).catch((error: NodeJS.ErrnoException) => {
      if (["EACCES", "EPERM"].includes(error.code ?? "")) return undefined;
      throw error;
    })));
    for (const index of group) if (index?.session.cwd) sessions.push({ ...index.session });
  }
  return sessions.filter((session, i, all) => all.findIndex((candidate) => candidate.id === session.id) === i)
    .sort((left, right) => Date.parse(right.lastUpdated) - Date.parse(left.lastUpdated));
}

export async function listClaudeProjectSessions(projectPath: string): Promise<ClaudeProjectSession[]> {
  return (await listClaudeSessions()).filter((session) => session.cwd && resolve(session.cwd) === resolve(projectPath));
}

export async function findClaudeSession(sessionId: string): Promise<ClaudeProjectSession | undefined> {
  if (!SESSION_UUID.test(sessionId)) throw new Error("Invalid Claude session ID.");
  let file = (await sessionFiles()).find((path) => basename(path) === `${sessionId}.jsonl`);
  if (!file) file = (await sessionFiles(true)).find((path) => basename(path) === `${sessionId}.jsonl`);
  const index = file ? await readIndex(file) : undefined;
  return index?.session.cwd ? { ...index.session } : undefined;
}

export async function findClaudeProjectSession(projectPath: string, sessionId: string): Promise<ClaudeProjectSession | undefined> {
  const session = await findClaudeSession(sessionId);
  return session?.cwd && resolve(session.cwd) === resolve(projectPath) ? session : undefined;
}

export async function findLatestClaudeProjectSession(projectPath: string, createdAfter?: string): Promise<ClaudeProjectSession | undefined> {
  const after = createdAfter ? Date.parse(createdAfter) - 60_000 : 0;
  return (await listClaudeProjectSessions(projectPath)).find((session) => !after || Date.parse(session.startTime) >= after);
}

export async function listClaudeSessionQuestions(sessionId: string): Promise<SessionQuestion[]> {
  const session = await findClaudeSession(sessionId);
  if (!session) return [];
  const index = await readIndex(session.filePath, true);
  return index?.questions?.map((question) => ({ ...question })) ?? [];
}

export async function deleteClaudeSession(sessionId: string): Promise<void> {
  const session = await findClaudeSession(sessionId);
  if (!session) throw new Error("Claude session not found. Refresh the session list.");
  // These paths come exclusively from the enumerated native project directory.
  // Never remove the working directory, settings, credentials or other sessions.
  await rm(session.filePath);
  await rm(join(dirname(session.filePath), sessionId), { recursive: true, force: true });
  indexes.delete(session.filePath);
  directoryCache = undefined;
}

async function readIndex(file: string, questions = false): Promise<SessionIndex | undefined> {
  const active = reading.get(file);
  if (active) { await active; return readIndex(file, questions); }
  const promise = updateIndex(file, questions);
  reading.set(file, promise);
  try { return await promise; } finally { if (reading.get(file) === promise) reading.delete(file); }
}

async function updateIndex(file: string, questions: boolean): Promise<SessionIndex | undefined> {
  let info;
  try { info = await stat(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") { indexes.delete(file); return undefined; } throw error; }
  let index = indexes.get(file);
  if (!index || info.ino !== index.inode || info.size < index.offset || info.mtimeMs !== index.modified && info.size === index.offset || questions && !index.questions) {
    const id = basename(file, ".jsonl");
    index = { inode: info.ino, offset: 0, modified: 0, title: "", summary: "", seen: new Set(), questions: questions ? [] : undefined,
      session: { id, filePath: file, fileName: basename(file), displayName: "", firstUserMessage: "", messageCount: 0, startTime: "", lastUpdated: "" } };
  }
  if (info.size > index.offset) {
    let parts: Buffer[] = [], length = 0;
    for await (const chunk of createReadStream(file, { start: index.offset, end: info.size - 1 })) {
      const data = chunk as Buffer;
      let start = 0, end: number;
      while ((end = data.indexOf(10, start)) !== -1) {
        const part = data.subarray(start, end);
        const row = parts.length ? Buffer.concat([...parts, part], length + part.length) : part;
        appendRecord(index, row, index.offset);
        index.offset += length + part.length + 1;
        parts = []; length = 0; start = end + 1;
      }
      if (start < data.length) { const tail = Buffer.from(data.subarray(start)); parts.push(tail); length += tail.length; }
    }
    // A partially written record, including a split UTF-8 character, is retried
    // from its starting byte on the next read. No tool/API bodies are retained.
  }
  index.modified = info.mtimeMs;
  const session = index.session;
  session.startTime ||= info.birthtime.toISOString();
  session.lastUpdated ||= info.mtime.toISOString();
  session.displayName = index.title || index.summary || session.firstUserMessage.replace(/\s+/g, " ").slice(0, 180) || `Claude session ${session.id.slice(0, 8)}`;
  indexes.delete(file); indexes.set(file, index);
  while (indexes.size > 1000) indexes.delete(indexes.keys().next().value!);
  const withQuestions = [...indexes.values()].filter((value) => value.questions);
  for (const old of withQuestions.slice(0, Math.max(0, withQuestions.length - 20))) old.questions = undefined;
  return index;
}

function appendRecord(index: SessionIndex, line: Buffer, offset: number): void {
  // Claude also stores full API requests and credentials in this file. Read
  // only allowlisted conversation records; none of those API bodies escape.
  const type = /"type"\s*:\s*"([^"]+)"/.exec(line.subarray(0, 1024).toString("utf8"))?.[1];
  if (!type || !["user", "assistant", "system", "summary", "custom-title"].includes(type)) return;
  let record: Record<string, unknown>;
  try { record = JSON.parse(line.toString("utf8")); } catch { return; }
  // Forks can retain ancestor records with their original sessionId. The
  // enumerated transcript's filename is the resumable ID, not those ancestors.
  if (record.isSidechain) return;
  const session = index.session;
  if (typeof record.cwd === "string" && isAbsolute(record.cwd)) session.cwd ||= record.cwd;
  if (typeof record.version === "string") session.version = record.version;
  if (typeof record.timestamp === "string" && Number.isFinite(Date.parse(record.timestamp))) {
    session.startTime ||= record.timestamp;
    session.lastUpdated = record.timestamp;
  }
  if (record.type === "custom-title" && typeof record.customTitle === "string") index.title = record.customTitle.trim().slice(0, 200);
  if (record.type === "summary" && typeof record.summary === "string") index.summary = record.summary.trim().slice(0, 200);
  if (record.type !== "user" || record.isMeta || record.isCompactSummary) return;
  const message = record.message as { content?: unknown } | undefined;
  const content = message?.content;
  const blocks = Array.isArray(content) ? content as Array<{ type?: string; text?: unknown }> : [];
  const raw = typeof content === "string" ? content : blocks.filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
  if (/^\s*<(?:local-command-|command-name>|command-message>|system-reminder>|task-notification>)/.test(raw)) return;
  const text = cleanQuestionText(raw) || (blocks.some((block) => block.type === "image") ? "[Image]" : "");
  if (!text) return;
  const id = typeof record.uuid === "string" ? record.uuid : `${session.id}:${offset}`;
  if (index.seen.has(id)) return;
  index.seen.add(id);
  session.firstUserMessage ||= text.slice(0, 500);
  session.messageCount++;
  index.questions?.push({ id, text, createdAt: typeof record.timestamp === "string" ? record.timestamp : undefined });
}
