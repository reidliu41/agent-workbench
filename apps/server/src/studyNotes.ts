import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import type { StudyNote, Task } from "@agent-workbench/protocol";

const limit = 8 * 1024 * 1024;
const revision = (text: string) => createHash("sha256").update(text).digest("hex");
function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode, code: "STUDY_NOTE_ERROR" });
}

// Neither the project directory nor a client-supplied filename is used here.
async function notePath(root: string, task: Task, create: boolean) {
  const id = task.agentSessionId || task.id;
  if (!["codex", "claude", "opencode"].includes(task.backendId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    fail(400, "Invalid note session.");
  }
  const folder = join(root, task.backendId);
  for (const directory of [root, folder]) {
    if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!info) break;
    if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) {
      fail(403, "Notes require an unlinked directory owned by the Workbench user.");
    }
  }
  return join(folder, id + ".md");
}

async function read(path: string): Promise<StudyNote> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === "ELOOP") fail(403, "Linked note files are not supported.");
    if (error.code !== "ENOENT") throw error;
  });
  if (!file) return { path, text: "", revision: null };
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || (process.getuid && info.uid !== process.getuid())) {
      fail(403, "Expected a private Markdown file.");
    }
    if (info.size > limit) fail(413, "This note exceeds 8 MiB.");
    const text = await file.readFile("utf8");
    return { path, text, revision: revision(text), updatedAt: info.mtime.toISOString() };
  } finally { await file.close(); }
}

async function save(path: string, text: string, previous: string | null) {
  const current = await read(path);
  // Retrying a save whose response was lost is safe.
  if (current.revision !== null && current.text === text) return current;
  if (current.revision !== previous) fail(409, "This note changed on disk.");
  const tmp = join(dirname(path), "." + randomUUID() + ".tmp");
  const file = await open(tmp, "wx", 0o600);
  let updatedAt: string;
  try {
    try {
      await file.writeFile(text);
      await file.sync();
      updatedAt = (await file.stat()).mtime.toISOString();
    } finally { await file.close(); }
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
  return { path, revision: revision(text), updatedAt };
}

export function registerStudyNotes(app: FastifyInstance, store: string, getTask: (id: string) => Promise<Task>) {
  const root = resolve(dirname(store), "notes");
  const route = "/api/sessions/:id/study-note";
  const writes = new Map<string, Promise<unknown>>();
  app.get<{ Params: { id: string } }>(route, async (request, reply) => {
    reply.header("cache-control", "no-store");
    return read(await notePath(root, await getTask(request.params.id), false));
  });
  app.put<{ Params: { id: string }; Body: Pick<StudyNote, "text" | "revision"> }>(route, { bodyLimit: 2 * limit }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const body = request.body;
    if (typeof body?.text !== "string" || !(body.revision === null || (typeof body.revision === "string" && /^[a-f0-9]{64}$/.test(body.revision)))) {
      fail(400, "Provide Markdown and its original revision.");
    }
    if (Buffer.byteLength(body.text) > limit) fail(413, "This note exceeds 8 MiB.");
    const path = await notePath(root, await getTask(request.params.id), true);
    // Serialize the revision check and replacement only for this one session.
    const write = (writes.get(path) ?? Promise.resolve()).catch(() => {}).then(() => save(path, body.text, body.revision));
    writes.set(path, write);
    try {
      const { revision, updatedAt } = await write;
      return { path, revision, updatedAt };
    } finally { if (writes.get(path) === write) writes.delete(path); }
  });
}
