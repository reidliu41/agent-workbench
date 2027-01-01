import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import type { StudyNote, StudyNoteSummary, StudyNoteEntry, Task } from "@agent-workbench/protocol";

const limit = 8 * 1024 * 1024;
const revision = (text: string) => createHash("sha256").update(text).digest("hex");
function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode, code: "STUDY_NOTE_ERROR" });
}

// Neither the project directory nor a client-supplied filename is used here.
async function notePaths(root: string, task: Task, mode: "read" | "create" | "main" | "save-main") {
  const multiple = mode === "read" || mode === "create";
  const create = mode === "create" || mode === "save-main";
  const mix = task.backendId === "brainstorm-mix" && multiple;
  const id = mix ? task.id : task.agentSessionId || task.id;
  if ((!mix && !["codex", "claude", "opencode"].includes(task.backendId)) || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    fail(400, "Invalid note session.");
  }
  const folder = join(root, task.backendId);
  const directoryForNotes = join(folder, id);
  for (const directory of [root, folder, directoryForNotes]) {
    if (create && (multiple || directory !== directoryForNotes)) await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!info) break;
    if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) {
      fail(403, "Notes require an unlinked directory owned by the Workbench user.");
    }
  }
  return { main: join(folder, id + ".md"), folder: directoryForNotes, index: join(directoryForNotes, "index.json") };
}

async function read(path: string, preview = false): Promise<StudyNote> {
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
    if (preview) {
      const buffer = Buffer.allocUnsafe(Math.min(info.size, 768));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return { path, text: buffer.toString("utf8", 0, bytesRead).replace(/\uFFFD$/, ""), revision: null, updatedAt: info.mtime.toISOString() };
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

// Existing single-file notes stay at their original path. Names are labels,
// never path components. Content saves never rewrite the index.
type Paths = Awaited<ReturnType<typeof notePaths>>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validName = (name: unknown): name is string =>
  typeof name === "string" && !!name.trim() && name.length <= 80 && !/[\x00-\x1f\x7f]/.test(name);
const nameKey = (name: string) => name.trim().normalize("NFC").toLowerCase();

function filePath(paths: Paths, id: string) {
  if (id === "main") return paths.main;
  if (!uuid.test(id)) fail(400, "Invalid note ID.");
  return join(paths.folder, id + ".md");
}

async function catalog(paths: Paths) {
  const index = await read(paths.index);
  let notes: StudyNoteEntry[] = [{ id: "main", name: "Notes-1" }];
  if (index.revision !== null) {
    try { notes = JSON.parse(index.text); }
    catch { fail(500, "Could not read the note list."); }
    // An existing empty array means the last card was explicitly deleted.
    if (!Array.isArray(notes) ||
        !notes.every(item => validName(item?.name) && typeof item.id === "string" && (item.id === "main" || uuid.test(item.id)) &&
          (item.pinned === undefined || typeof item.pinned === "boolean") &&
          (item.position === undefined || Number.isSafeInteger(item.position))) ||
        new Set(notes.map(item => item.id)).size !== notes.length) fail(500, "Invalid note list.");
  }
  return { notes, revision: index.revision };
}

async function storeCatalog(paths: Paths, notes: StudyNoteEntry[], previous: string | null) {
  const json = JSON.stringify(notes);
  if (Buffer.byteLength(json) > limit) fail(413, "Note list too large.");
  await save(paths.index, json, previous);
}

// Unordered cards follow their file time. Once a group has been manually
// arranged, inserting a card must not disturb the other positions.
function placeFirst(notes: StudyNoteEntry[], item: StudyNoteEntry) {
  delete item.position;
  let first = item.pinned ? 0 : undefined;
  for (const row of notes) {
    if (!!row.pinned === !!item.pinned && row.position !== undefined) first = Math.min(first ?? 0, row.position);
  }
  if (first !== undefined) item.position = first - 1;
}

function findNote(notes: StudyNoteEntry[], id: string) {
  const item = notes.find(entry => entry.id === id);
  if (!item) fail(404, "Note not found.");
  return item;
}

// Cards only need a small prefix, even when a file is several MiB.
async function summaries(paths: Paths, task: Task): Promise<StudyNoteSummary[]> {
  const { notes } = await catalog(paths);
  const rows: StudyNoteSummary[] = [];
  for (let start = 0; start < notes.length; start += 8) {
    const batch = await Promise.all(notes.slice(start, start + 8).map(async item => {
      if (item.id === "main" && task.backendId === "brainstorm-mix") {
        return { ...item, preview: (task.notes ?? "").slice(0, 240), updatedAt: task.notesUpdatedAt };
      }
      try {
        const file = await read(filePath(paths, item.id), true);
        return { ...item, preview: file.text.slice(0, 240), updatedAt: file.updatedAt };
      } catch {
        // An inaccessible file must not hide other notes. Opening it reports the error.
        return { ...item, preview: "", updatedAt: undefined };
      }
    }));
    rows.push(...batch);
  }
  return rows.reverse().sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) ||
    (a.position ?? 0) - (b.position ?? 0) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

export function registerStudyNotes(app: FastifyInstance, store: string, getTask: (id: string) => Promise<Task>,
  updateSessionNotes: (id: string, text: string) => Promise<Task>) {
  const root = resolve(dirname(store), "notes");
  const route = "/api/sessions/:id/study-note";
  const collection = route + "s";
  const writes = new Map<string, Promise<unknown>>();
  async function serial<T>(path: string, action: () => Promise<T>) {
    const write = (writes.get(path) ?? Promise.resolve()).catch(() => {}).then(action);
    writes.set(path, write);
    try { return await write; }
    finally { if (writes.get(path) === write) writes.delete(path); }
  }

  app.get<{ Params: { id: string } }>(route, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const paths = await notePaths(root, await getTask(request.params.id), "main");
    findNote((await catalog(paths)).notes, "main");
    return read(paths.main);
  });

  app.get<{ Params: { id: string } }>(collection, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const task = await getTask(request.params.id);
    return summaries(await notePaths(root, task, "read"), task);
  });

  app.post<{ Params: { id: string } }>(collection, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const paths = await notePaths(root, await getTask(request.params.id), "create");
    return serial(paths.index, async () => {
      const { notes, revision } = await catalog(paths);
      const taken = new Set(notes.map(item => nameKey(item.name)));
      let number = notes.length + 1;
      while (taken.has("notes-" + number)) number++;
      const item = { id: randomUUID(), name: "Notes-" + number };
      placeFirst(notes, item);
      const path = filePath(paths, item.id);
      const file = await open(path, "wx", 0o600);
      await file.close();
      notes.push(item);
      try { await storeCatalog(paths, notes, revision); }
      catch (error) { await unlink(path).catch(() => {}); throw error; }
      return { ...item, preview: "", updatedAt: (await lstat(path)).mtime.toISOString() };
    });
  });

  type FileParams = { id: string; noteId: string };
  async function extraPath(params: FileParams) {
    const paths = await notePaths(root, await getTask(params.id), "read");
    if (!uuid.test(params.noteId) || !(await catalog(paths)).notes.some(item => item.id === params.noteId)) fail(404, "Note not found.");
    return filePath(paths, params.noteId);
  }

  app.get<{ Params: FileParams }>(collection + "/:noteId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const file = await read(await extraPath(request.params));
    if (file.revision === null) fail(404, "Note file missing.");
    return file;
  });

  app.patch<{ Params: { id: string }; Body: { pinned: boolean; ids: string[] } }>(collection, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { ids, pinned } = request.body ?? {};
    if (!Array.isArray(ids) || typeof pinned !== "boolean" || new Set(ids).size !== ids.length) fail(400, "Invalid note order.");
    const paths = await notePaths(root, await getTask(request.params.id), "create");
    return serial(paths.index, async () => {
      const { notes, revision } = await catalog(paths);
      const group = new Map(notes.filter(item => !!item.pinned === pinned).map(item => [item.id, item]));
      if (group.size !== ids.length || ids.some(id => !group.has(id))) fail(409, "The note list changed. Refresh and try again.");
      ids.forEach((id, position) => { group.get(id)!.position = position; });
      await storeCatalog(paths, notes, revision);
      return { ids };
    });
  });

  app.patch<{ Params: FileParams; Body: { name?: string; previousName?: string; pinned?: boolean } }>(collection + "/:noteId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { name, pinned, previousName } = request.body ?? {};
    const paths = await notePaths(root, await getTask(request.params.id), "create");
    return serial(paths.index, async () => {
      const { notes, revision } = await catalog(paths);
      const item = findNote(notes, request.params.noteId);
      if (typeof pinned === "boolean" && name === undefined) {
        if (!!item.pinned === pinned) return item;
        item.pinned = pinned;
        placeFirst(notes, item);
      } else {
        if (!validName(name) || pinned !== undefined) fail(400, "Enter a name of 1–80 characters.");
        if (item.name === name.trim()) return item;
        if (item.name !== previousName) fail(409, "This note was renamed. Refresh the note list.");
        if (notes.some(other => other !== item && nameKey(other.name) === nameKey(name))) fail(409, "This note name is already in use.");
        item.name = name.trim();
      }
      await storeCatalog(paths, notes, revision);
      return item;
    });
  });

  app.delete<{ Params: FileParams; Body: { name: string; updatedAt: string | null } }>(collection + "/:noteId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { id, noteId } = request.params;
    const task = await getTask(id);
    const paths = await notePaths(root, task, "create");
    return serial(paths.index, async () => {
      const { notes, revision: before } = await catalog(paths);
      const item = findNote(notes, noteId);
      const mix = task.backendId === "brainstorm-mix" && noteId === "main";
      const path = filePath(paths, noteId);
      const current = mix ? undefined : await read(path, true);
      const updatedAt = mix ? (await getTask(id)).notesUpdatedAt : current?.updatedAt;
      if (request.body?.name !== item.name || request.body.updatedAt !== (updatedAt ?? null)) {
        fail(409, "This note changed. Refresh and review it before deleting.");
      }
      // Remove membership first so a delayed autosave cannot recreate the file.
      const remaining = notes.filter(entry => entry !== item);
      await storeCatalog(paths, remaining, before);
      try {
        if (mix) await updateSessionNotes(id, "");
        else if (current?.updatedAt) await unlink(path);
      } catch (error) {
        await storeCatalog(paths, notes, revision(JSON.stringify(remaining)));
        throw error;
      }
      return { id: noteId };
    });
  });

  // Keep the original endpoint for the main file, including older clients.
  for (const url of [route, collection + "/:noteId"]) {
    app.put<{ Params: { id: string; noteId?: string }; Body: Pick<StudyNote, "text" | "revision"> }>(url, { bodyLimit: 2 * limit }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      const body = request.body;
      if (typeof body?.text !== "string" || !(body.revision === null || (typeof body.revision === "string" && /^[a-f0-9]{64}$/.test(body.revision)))) {
        fail(400, "Provide Markdown and its original revision.");
      }
      if (Buffer.byteLength(body.text) > limit) fail(413, "This note exceeds 8 MiB.");
      const paths = await notePaths(root, await getTask(request.params.id), request.params.noteId ? "read" : "save-main");
      const id = request.params.noteId ?? "main";
      if (request.params.noteId && !uuid.test(id)) fail(404, "Note not found.");
      return serial(paths.index, async () => {
        findNote((await catalog(paths)).notes, id);
        const path = filePath(paths, id);
        const { revision, updatedAt } = await save(path, body.text, body.revision);
        return { path, revision, updatedAt };
      });
    });
  }

  // Native summaries are independent. Mix stores its first card on the task.
  return async (id: string, text: string) => {
    const task = await getTask(id);
    if (task.backendId !== "brainstorm-mix") return updateSessionNotes(id, text);
    const paths = await notePaths(root, task, "read");
    return serial(paths.index, async () => {
      findNote((await catalog(paths)).notes, "main");
      return updateSessionNotes(id, text);
    });
  };
}
