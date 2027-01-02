import { randomUUID } from "node:crypto";
import { lstat, readdir, realpath, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { assertSessionId } from "@agent-workbench/core";
import { UPLOAD_AGES, type UploadPreview, type UploadCleanupRequest, type UploadCleanupResult } from "@agent-workbench/protocol";
import type { BackupState } from "./backups.js";

// Match the name written by uploadSessionImage, never arbitrary image files.
const clipboard = /^clipboard-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[a-f0-9]{8}\.(?:png|jpe?g|gif|webp|heic|heif)$/;
const day = 86_400_000;
const lifetime = 5 * 60_000;
type Image = { path: string; project: string; age: number; size: number; dev: number; ino: number; ctimeMs: number };

async function scan() {
  const root = join(await realpath(homedir()), ".agent-workbench", "uploads");
  const files: Image[] = [];
  try {
    if (await realpath(root) !== root) throw new Error("Linked upload directory");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return files;
    throw error;
  }
  const now = Date.now();
  for (const project of await readdir(root, { withFileTypes: true })) {
    if (!project.isDirectory() || !/^[\w.-]{1,80}$/.test(project.name)) continue;
    const directory = join(root, project.name);
    for (const session of await readdir(directory, { withFileTypes: true })) {
      if (!session.isDirectory()) continue;
      try { assertSessionId(session.name); } catch { continue; }
      const folder = join(directory, session.name);
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (!entry.isFile() || !clipboard.test(entry.name)) continue;
        const path = join(folder, entry.name);
        const stat = await lstat(path);
        if (!stat.isFile() || stat.nlink !== 1) continue;
        const { size, dev, ino, ctimeMs, mtimeMs } = stat;
        files.push({ path, project: project.name, age: now - mtimeMs, size, dev, ino, ctimeMs });
      }
    }
  }
  return files;
}

function summarize(files: Image[]): UploadPreview["groups"] {
  type Group = UploadPreview["groups"][number];
  const projects = new Map<string, Group>();
  const group = (project: string) => {
    const ages = Object.fromEntries(UPLOAD_AGES.map(days => [days, { count: 0, bytes: 0 }])) as Group["ages"];
    const item = { project, ages };
    projects.set(project, item);
    return item;
  };
  const all = group("");
  for (const file of files) {
    const project = projects.get(file.project) ?? group(file.project);
    for (const days of UPLOAD_AGES) {
      if (days && file.age < days * day) continue;
      for (const stats of [all.ages[days], project.ages[days]]) {
        stats.count++;
        stats.bytes += file.size;
      }
    }
  }
  return [...projects.values()];
}

async function unchanged(file: Image) {
  const folder = dirname(file.path);
  if (await realpath(folder) !== folder) return false;
  const stat = await lstat(file.path);
  return stat.isFile() && stat.nlink === 1 && stat.dev === file.dev && stat.ino === file.ino &&
    stat.size === file.size && stat.ctimeMs === file.ctimeMs;
}

async function removeUnchanged(files: Image[], { project, days }: UploadCleanupRequest) {
  const result: UploadCleanupResult = { count: 0, bytes: 0, skipped: 0 };
  for (const file of files) {
    if ((project && file.project !== project) || (days && file.age < days * day)) continue;
    try {
      if (!await unchanged(file)) {
        result.skipped++;
        continue;
      }
      await unlink(file.path);
      result.count++;
      result.bytes += file.size;
    } catch { result.skipped++; }
  }
  return result;
}

export function registerUploadCleanup(app: FastifyInstance, backups: BackupState) {
  // Keep a bounded, single-use list. The browser never supplies a path or a cutoff timestamp.
  const previews = new Map<string, { files: Image[]; expires: number; timer: NodeJS.Timeout }>();
  function discard(id: string) {
    clearTimeout(previews.get(id)?.timer);
    previews.delete(id);
  }
  app.addHook("onClose", async () => { for (const id of previews.keys()) discard(id); });
  let scanning = false;
  app.post("/api/uploads/preview", { bodyLimit: 1024 }, async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (scanning || backups.cleaningUploads) return reply.code(409).send({ message: "Uploads are busy. Try again shortly." });
    scanning = true;
    try {
      const files = await scan();
      const id = randomUUID();
      if (files.length) {
        if (previews.size >= 3) discard(previews.keys().next().value!);
        const timer = setTimeout(() => discard(id), lifetime).unref();
        previews.set(id, { files, expires: Date.now() + lifetime, timer });
      }
      return { id, groups: summarize(files) } satisfies UploadPreview;
    } catch {
      return reply.code(500).send({ message: "Cannot scan uploads. Check folder permissions and symbolic links, then try again." });
    } finally {
      scanning = false;
    }
  });

  app.post<{ Body: UploadCleanupRequest }>("/api/uploads/cleanup", { bodyLimit: 1024 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const body = request.body;
    if (body?.confirm !== true || typeof body.id !== "string" || typeof body.project !== "string" ||
        !UPLOAD_AGES.includes(body.days) || Object.keys(body).length !== 4) {
      return reply.code(400).send({ message: "Select a range and confirm deletion." });
    }
    const preview = previews.get(body.id);
    if (!preview || preview.expires <= Date.now()) return reply.code(409).send({ message: "Preview expired. Scan uploads again." });
    if (body.project && !preview.files.some(file => file.project === body.project)) {
      return reply.code(400).send({ message: "Choose a project from the preview." });
    }
    if (backups.busy || backups.cleaningUploads || scanning) {
      return reply.code(409).send({ message: "Wait for backup or upload management to finish, then try again." });
    }
    discard(body.id);
    backups.cleaningUploads = true;
    try { return await removeUnchanged(preview.files, body); }
    finally { backups.cleaningUploads = false; }
  });
}
