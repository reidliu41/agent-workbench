import { closeSync, createReadStream, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { captureRoot, captureTaskScope, CaptureStore } from "@agent-workbench/core";
import type {
  Capture,
  CaptureFilter,
  CaptureSettings,
  CaptureSkill,
  SkillBackendId,
  Task,
} from "@agent-workbench/protocol";
import type { NativeSkillLibrary } from "./skillLibrary.js";

const agents: SkillBackendId[] = ["codex", "claude", "opencode", "hermes"];
const taskIdSchema = { type: "string", pattern: "^[0-9a-fA-F-]{36}$" };
const captureIdSchema = {
  type: "string",
  pattern: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$",
};

async function bundledSkill(): Promise<string> {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(here, here.endsWith("src") ? "../../.." : "../..");
  return readFile(resolve(root, "skills/aw-capture/SKILL.md"), "utf8");
}

export async function registerCaptures(
  app: FastifyInstance,
  path: string,
  skills: NativeSkillLibrary,
  getTask: (id: string) => Promise<Task>,
  notify: (item: Capture) => void,
) {
  const storage = new CaptureStore(captureRoot(path));
  const template = await bundledSkill().catch(() => "");
  const sync = async (backend: SkillBackendId, mode: "check" | "sync" | "install"): Promise<CaptureSkill> => {
    try {
      if (template) return await skills.captureSkill(backend, template, storage.settings.enabled, mode);
    } catch {
      return { backend, state: "unavailable" };
    }
    return { backend, state: "unavailable" };
  };
  const all = (mode: "check" | "sync" | "install") => Promise.all(agents.map((backend) => sync(backend, mode)));
  const pending = new Set<SkillBackendId>();
  try {
    storage.prepare();
    for (const skill of await all("check")) if (skill.state === "missing") pending.add(skill.backend);
    const seen = new Set<string>();
    const watcher = watch(storage.root, { persistent: false }, (_event, name) => {
      const id = /^\.ready-([a-f0-9-]{36})$/.exec(name ?? "")?.[1];
      if (!id || seen.has(id)) return;
      try {
        notify(storage.get(id));
        seen.add(id);
        if (seen.size > 128) seen.delete(seen.values().next().value!);
      } catch {
        // A capture can be deleted before this notification is delivered.
      }
    });
    watcher.on("error", () => watcher.close());
    app.addHook("onClose", async () => watcher.close());
  } catch {
    // Routes report storage errors without preventing session startup.
  }
  app.addHook("onClose", async () => storage.close());

  const scope = async (taskId?: string) => taskId === undefined ? undefined : captureTaskScope(await getTask(taskId));
  type Query = { taskId?: string; offset?: number } & CaptureFilter;
  const filter = (params: Query): CaptureFilter => ({
    before: params.before === undefined ? undefined : Number(params.before),
    kind: params.kind,
    sort: params.sort,
  });
  const querySchema = {
    type: "object",
    additionalProperties: false,
    properties: {
      taskId: taskIdSchema,
      offset: { type: "integer", minimum: 0, maximum: 1_000_000 },
      before: { type: "integer", minimum: 1 },
      kind: { type: "string", enum: ["screenshot", "comparison", "recording"] },
      sort: { type: "string", enum: ["size", "date"] },
    },
  };

  app.get<{ Querystring: Query }>("/api/captures", {
    schema: { querystring: querySchema },
  }, async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const { taskId, offset } = request.query;
    const owner = await scope(taskId);
    const result = storage.list(owner, filter(request.query), Number(offset ?? 0));
    const status = owner && owner.backend !== "local"
      ? await all("check").then((items) => items.filter((item) => item.backend === owner.backend))
      : await all("check");
    return { ...result, skills: status };
  });
  app.patch<{ Body: Partial<CaptureSettings> }>("/api/captures/settings", {
    bodyLimit: 2048,
  }, async (request) => {
    const settings = storage.configure(request.body);
    if (request.body?.enabled !== undefined) {
      for (const skill of await all("sync")) if (skill.state === "missing") pending.add(skill.backend);
    }
    return settings;
  });
  app.post("/api/captures/repair", async () => all("install"));
  app.post<{ Querystring: Query; Body: { revision?: string } }>("/api/captures/cleanup", {
    bodyLimit: 1024,
    schema: { querystring: querySchema },
  }, async (request) => {
    const target = await scope(request.query.taskId);
    return storage.cleanup(target, filter(request.query), request.body?.revision);
  });
  type ById = { Params: { id: string }; Querystring: { taskId?: string } };
  app.patch<ById & { Body: { pinned: boolean } }>("/api/captures/:id", {
    bodyLimit: 1024,
    schema: { params: { type: "object", properties: { id: captureIdSchema } }, querystring: querySchema },
  }, async (request) => {
    storage.pin(request.params.id, request.body?.pinned, await scope(request.query.taskId));
    return { ok: true };
  });
  app.delete<ById & { Body: { confirmedId: string } }>("/api/captures/:id", {
    bodyLimit: 1024,
    schema: { params: { type: "object", properties: { id: captureIdSchema } }, querystring: querySchema },
  }, async (request) => {
    if (request.body?.confirmedId !== request.params.id) {
      throw Object.assign(new Error("Confirm the capture ID."), { code: "CAPTURE_ERROR", statusCode: 400 });
    }
    storage.delete(request.params.id, await scope(request.query.taskId));
    return { ok: true };
  });
  for (const variant of ["preview", "media"]) {
    app.get<ById>(`/api/captures/:id/${variant}`, {
      schema: { params: { type: "object", properties: { id: captureIdSchema } }, querystring: querySchema },
    }, async (request, reply) => {
      const item = storage.get(request.params.id, await scope(request.query.taskId));
      const { fd, size, type } = storage.open(item, variant === "preview");
      reply.type(type)
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .header("accept-ranges", "bytes");
      const range = request.headers.range;
      const match = range && /^bytes=(\d+)-(\d*)$/.exec(range);
      const start = match ? Number(match[1]) : 0;
      const end = match && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if ((range && !match) || start > end || start >= size) {
        closeSync(fd);
        return reply.code(416).header("content-range", `bytes */${size}`).send();
      }
      if (range) reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`);
      return reply.header("content-length", end - start + 1).send(createReadStream("", { fd, start, end }));
    });
  }
  return {
    root: storage.root,
    async beforeLaunch(backend: string): Promise<void> {
      if (agents.includes(backend as SkillBackendId) && pending.delete(backend as SkillBackendId)) {
        await sync(backend as SkillBackendId, "install");
      }
    },
  };
}
