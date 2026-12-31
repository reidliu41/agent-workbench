import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import { prepareSessionDirectory, validateAgentSessionId } from "@agent-workbench/core";
import type { StudyNote, Task } from "@agent-workbench/protocol";

export const STUDY_NOTE_LIMIT = 8 * 1024 * 1024;
const revision = (text: string) => createHash("sha256").update(text).digest("hex");

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode, code: "STUDY_NOTE_ERROR" });
}

async function notePath(root: string, task: Task, create: boolean): Promise<{ path: string; label: string }> {
  if (!["codex", "claude", "opencode", "hermes"].includes(task.backendId)) fail(400, "Invalid note session.");
  const id = task.agentSessionId || task.id;
  try {
    validateAgentSessionId(task.backendId, id);
  } catch {
    fail(400, "Invalid note session.");
  }
  if (create) await prepareSessionDirectory(join(root, task.backendId), true);
  else await prepareSessionDirectory(root, false);
  const folder = join(root, task.backendId);
  const info = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (info && (!info.isDirectory() || info.isSymbolicLink() ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077))))) {
    fail(403, "Notes require a private, unlinked directory owned by the Workbench user.");
  }
  const fileName = task.backendId === "hermes"
    ? `${encodeURIComponent(task.agentSessionProfile ?? "default")}:${encodeURIComponent(id)}.md`
    : `${encodeURIComponent(id)}.md`;
  return { path: join(folder, fileName), label: `${task.backendId}/${fileName}` };
}

async function read(path: string, label: string): Promise<StudyNote> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) |
    (constants.O_NONBLOCK ?? 0)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ELOOP") fail(403, "Linked note files are not supported.");
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!file) return { path: label, text: "", revision: null };
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > STUDY_NOTE_LIMIT ||
        (process.getuid && info.uid !== process.getuid())) {
      fail(403, "Expected a private, bounded Markdown file.");
    }
    const text = await file.readFile("utf8");
    if (Buffer.byteLength(text) > STUDY_NOTE_LIMIT) fail(413, "This note exceeds 8 MiB.");
    return { path: label, text, revision: revision(text), updatedAt: info.mtime.toISOString() };
  } finally {
    await file.close();
  }
}

async function save(path: string, label: string, text: string, previous: string | null): Promise<StudyNote> {
  const current = await read(path, label);
  if (current.revision !== null && current.text === text) return current;
  if (current.revision !== previous) fail(409, "This note changed on disk.");
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
    (constants.O_NOFOLLOW ?? 0), 0o600);
  let updatedAt: string;
  try {
    try {
      await file.writeFile(text, "utf8");
      await file.sync();
      // Read the time before the rename so the response matches the file the browser reads next.
      updatedAt = (await file.stat()).mtime.toISOString();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  return { path: label, text, revision: revision(text), updatedAt };
}

export async function readStudyNote(root: string, task: Task): Promise<StudyNote> {
  const { path, label } = await notePath(resolve(root), task, false);
  return read(path, label);
}

export async function writeStudyNote(
  root: string,
  task: Task,
  text: string,
  previous: string | null,
): Promise<StudyNote> {
  if (Buffer.byteLength(text) > STUDY_NOTE_LIMIT) fail(413, "This note exceeds 8 MiB.");
  const { path, label } = await notePath(resolve(root), task, true);
  return save(path, label, text, previous);
}

export function registerStudyNotes(
  app: FastifyInstance,
  store: string,
  getTask: (id: string) => Promise<Task>,
): void {
  const root = resolve(dirname(store), "notes");
  const route = "/api/sessions/:id/study-note";
  const writes = new Map<string, Promise<unknown>>();
  const params = {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string", pattern: "^[0-9a-fA-F-]{36}$" } },
  };
  app.get<{ Params: { id: string } }>(route, { schema: { params } }, async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    return readStudyNote(root, await getTask(request.params.id));
  });
  app.put<{ Params: { id: string }; Body: Pick<StudyNote, "text" | "revision"> }>(route, {
    bodyLimit: 2 * STUDY_NOTE_LIMIT,
    schema: { params },
  }, async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const body = request.body;
    if (typeof body?.text !== "string" || !(body.revision === null ||
        (typeof body.revision === "string" && /^[a-f0-9]{64}$/.test(body.revision)))) {
      fail(400, "Provide Markdown and its original revision.");
    }
    const task = await getTask(request.params.id);
    const key = `${task.backendId}:${task.agentSessionProfile ?? ""}:${task.agentSessionId || task.id}`;
    const write = (writes.get(key) ?? Promise.resolve()).catch(() => undefined).then(() =>
      writeStudyNote(root, task, body.text, body.revision)
    );
    writes.set(key, write);
    try {
      return await write;
    } finally {
      if (writes.get(key) === write) writes.delete(key);
    }
  });
}
