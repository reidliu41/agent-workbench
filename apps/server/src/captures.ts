import { closeSync, createReadStream, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { CaptureStore, captureRoot, captureScope } from "@agent-workbench/core";
import type { Capture, CaptureFilter, CaptureSettings, CaptureSkill, SkillBackendId, Task } from "@agent-workbench/protocol";
import type { NativeSkillLibrary } from "./skillLibrary.js";

const agents = ["codex", "claude", "opencode"] as const;
function session(task: Task) {
  return captureScope(task.backendId, task.agentSessionId || task.id);
}

async function bundledSkill() {
  // Resolve only from the installed package (or source module), never the project cwd.
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(here, here.endsWith("src") ? "../../.." : "../..");
  return readFile(resolve(root, "skills/aw-capture/SKILL.md"), "utf8");
}

export async function registerCaptures(app: FastifyInstance, path: string, skills: NativeSkillLibrary,
  getTask: (id: string) => Promise<Task>, notify: (item: Capture) => void) {
  const storage = new CaptureStore(captureRoot(path));
  const template = await bundledSkill().catch(() => "");
  const sync = async (backend: SkillBackendId, mode: "check" | "sync" | "install"): Promise<CaptureSkill> => {
    try {
      if (template) return await skills.captureSkill(backend, template, storage.settings.enabled, mode);
    } catch { /* An optional feature must not block native sessions. */ }
    return { backend, state: "unavailable" };
  };
  const all = (mode: "check" | "sync" | "install") => Promise.all(agents.map(backend => sync(backend, mode)));
  const pending = new Set<SkillBackendId>();
  try {
    storage.prepare();
    for (const skill of await all("sync")) if (skill.state === "missing") pending.add(skill.backend);
    // A filename contains only an opaque ID. Both create and unlink can fire.
    const seen = new Set<string>();
    const watcher = watch(storage.root, { persistent: false }, (_, name) => {
      const id = /^\.ready-([a-f0-9-]{36})$/.exec(name ?? "")?.[1];
      if (!id || seen.has(id)) return;
      try {
        notify(storage.get(id));
        seen.add(id);
        if (seen.size > 128) seen.delete(seen.values().next().value!);
      } catch { /* Deleted before delivery or temporarily unavailable. */ }
    });
    watcher.on("error", () => watcher.close());
    app.addHook("onClose", async () => watcher.close());
  } catch { /* On a read-only host, the gallery reports the problem on use. */ }
  app.addHook("onClose", async () => storage.close());

  const scope = async (taskId?: string) => taskId === undefined ? undefined : session(await getTask(taskId));
  type Query = { taskId?: string; offset?: number } & CaptureFilter;
  const filter = (params: Query) => ({ before: params.before === undefined ? undefined : Number(params.before), kind: params.kind, sort: params.sort });

  app.get<{ Querystring: Query }>("/api/captures", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const { taskId, offset } = request.query;
    const owner = await scope(taskId);
    const result = storage.list(owner, filter(request.query), Number(offset ?? 0));
    const status = owner && owner.backend !== "local" ? [await sync(owner.backend, "check")] : await all("check");
    return { ...result, skills: status };
  });
  app.patch<{ Body: Partial<CaptureSettings> }>("/api/captures/settings", { bodyLimit: 2048 }, async request => {
    const settings = storage.configure(request.body);
    if (request.body.enabled !== undefined) {
      for (const skill of await all("sync")) if (skill.state === "missing") pending.add(skill.backend);
    }
    return settings;
  });
  app.post("/api/captures/repair", async () => all("install"));
  app.post<{ Querystring: Query; Body: { revision?: string } }>("/api/captures/cleanup", { bodyLimit: 1024 }, async request => {
    const target = await scope(request.query.taskId);
    return storage.cleanup(target, filter(request.query), request.body?.revision);
  });
  type ById = { Params: { id: string }; Querystring: { taskId?: string } };
  app.patch<ById & { Body: { pinned: boolean } }>("/api/captures/:id", async request => {
    storage.pin(request.params.id, request.body?.pinned, await scope(request.query.taskId));
    return { ok: true };
  });
  app.delete<ById & { Body: { confirmedId: string } }>("/api/captures/:id", async request => {
    if (request.body?.confirmedId !== request.params.id) throw Object.assign(new Error("Confirm the capture ID."), { statusCode: 400 });
    storage.delete(request.params.id, await scope(request.query.taskId));
    return { ok: true };
  });
  for (const variant of ["preview", "media"]) {
    app.get<ById>("/api/captures/:id/" + variant, async (request, reply) => {
      const item = storage.get(request.params.id, await scope(request.query.taskId));
      const { fd, size, type } = storage.open(item, variant === "preview");
      reply.type(type).header("Cache-Control", "private, no-store").header("X-Content-Type-Options", "nosniff").header("Accept-Ranges", "bytes");
      const range = request.headers.range;
      const match = range && /^bytes=(\d+)-(\d*)$/.exec(range);
      const start = match ? Number(match[1]) : 0;
      const end = match && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if ((range && !match) || start > end) {
        closeSync(fd);
        return reply.code(416).header("Content-Range", "bytes */" + size).send();
      }
      if (range) reply.code(206).header("Content-Range", "bytes " + start + "-" + end + "/" + size);
      return reply.header("Content-Length", end - start + 1).send(createReadStream("", { fd, start, end }));
    });
  }
  return {
    root: storage.root,
    async beforeLaunch(backend: string) {
      if (pending.delete(backend as SkillBackendId)) await sync(backend as SkillBackendId, "install");
    },
  };
}
