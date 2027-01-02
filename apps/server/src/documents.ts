import { registerCommitChecks } from "./commitChecks.js";
import { existsSync, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { assertSessionId, classifyDoc, docBytes, docsRoot, DocTitleConflict, DocumentStore, documentReply } from "@agent-workbench/core";
import type { ActivityUpdate, DocKind, DocMode, DocNotice, DocOwner, DocResolution, SkillBackendId, Task } from "@agent-workbench/protocol";
import type { ActivityCenter } from "./activityCenter.js";
import type { NativeSkillLibrary } from "./skillLibrary.js";
import { transcriptPath } from "./sessionHandoffs.js";

const agents = ["codex", "claude", "opencode"] as const;
const key = (backend: string, session: string) => backend + ":" + session;
function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { statusCode, code: "DOC_ERROR" });
}
async function last(owner: DocOwner, turn?: { until?: number }) {
  const { backend, session } = owner;
  const path = backend === "codex" || backend === "claude" ? await transcriptPath(session, backend) : undefined;
  return documentReply(backend, session, path, turn?.until);
}

export async function registerDocuments(app: FastifyInstance, path: string, skills: NativeSkillLibrary,
  getTask: (id: string) => Promise<Task>, center: ActivityCenter,
  notify: (backend: string, session: string, notice: DocNotice) => void) {
  const store = new DocumentStore(docsRoot(path));
  const here = dirname(fileURLToPath(import.meta.url));
  const templates = await Promise.all((["aw-docs", "aw-check", "aw-review"] as const).map(async name => ({
    name, text: await readFile(resolve(here, here.endsWith("src") ? "../../.." : "../..", "skills", name, "SKILL.md"), "utf8").catch(() => "")
  })));
  const pending = new Set<string>();
  async function sync(agent: SkillBackendId, install = false) {
    for (const { name, text } of templates) try {
      if (text && (await skills.bundledSkill(name, agent, text, true, install ? "install" : "sync")).state === "missing") pending.add(agent);
    } catch { /* Customized or read-only profiles must not block sessions. */ }
  }
  await Promise.all(agents.map(agent => sync(agent)));

  const policies = new Map<string, DocOwner & { mode: DocMode }>();
  let closed = false;
  // Subscribe to metadata only when a session opts in. Initial activity snapshots
  // and read-state changes never initiate a historical import.
  const live = new Map<string, number>();
  const timers = new Set<NodeJS.Timeout>();
  const latest = new Map<string, { until?: number }>();
  let subscribed = false;
  function finished(id: string, policy: DocOwner & { mode: DocMode }, started: number) {
    const { backend, session, mode } = policy;
    if (mode === "ask") return notify(backend, session, { action: "ask" });
    // Keep distinct completions if a second reply arrives during the flush delay.
    const turn = {};
    latest.set(id, turn);
    const timer = setTimeout(async () => {
      timers.delete(timer);
      if (closed || policies.get(id) !== policy) return;
      try {
        const answer = await last(policy, turn);
        if (closed || policies.get(id) !== policy) return;
        // Completion may arrive before the native transcript is flushed.
        // Never file an older turn as a new answer.
        if (!answer || !Number.isFinite(answer.at) || answer.at < started - 2000)
          return notify(backend, session, { action: "failed" });
        if (mode === "plans" && !["Plan", "Report"].includes(classifyDoc(answer.text))) return;
        // Unattended saves must keep distinct replies even when their headings match.
        const doc = await store.save(policy, { text: answer.text, resolution: "new" }, answer.key);
        notify(backend, session, { action: "changed", id: doc.id });
      } catch { if (!closed && policies.get(id) === policy) notify(backend, session, { action: "failed" }); }
      finally { if (latest.get(id) === turn) latest.delete(id); }
    }, 350);
    timer.unref();
    timers.add(timer);
  }
  const observer = { send(raw: string) {
    const update: ActivityUpdate = JSON.parse(raw).center;
    for (const entry of update.entries ?? []) {
      const id = key(entry.backendId, entry.sessionId);
      const policy = policies.get(id);
      if (!policy) continue;
      const started = live.get(id);
      const at = Date.parse(entry.at);
      if (entry.state === "working" && started === undefined) {
        const prior = latest.get(id);
        if (prior) prior.until ??= at;
        live.set(id, at);
      }
      if (update.reset || started === undefined || at < started) continue;
      if (entry.state === "failed" || entry.state === "finished") {
        live.delete(id);
        if (entry.state === "finished") finished(id, policy, started);
      }
    }
  } };
  function subscribe() {
    if (subscribed) center.detach(observer);
    subscribed = policies.size > 0;
    if (subscribed) center.watch(observer, "open");
  }
  try {
    store.prepare();
    if (existsSync(join(store.root, "index.sqlite"))) {
      for (const policy of store.policies()) policies.set(key(policy.backend, policy.session), policy);
    }
    // CLI writes are announced via ephemeral, private filenames, not polling.
    const seen = new Set<string>();
    const watcher = watch(store.root, { persistent: false }, (_, name) => {
      if (!name?.startsWith(".notice.") || seen.has(name)) return;
      const match = /^\.notice\.(codex|claude|opencode)\.([\w-]+)\.(open|changed|check|review)\.([a-f0-9-]{36})\.[a-f0-9-]{36}$/.exec(name);
      if (!match) return;
      seen.add(name);
      if (seen.size > 128) seen.delete(seen.values().next().value!);
      notify(match[1]!, match[2]!, { action: match[3] as DocNotice["action"], id: match[4] });
    });
    watcher.on("error", () => watcher.close());
    app.addHook("onClose", async () => watcher.close());
  } catch { /* Manual access will report storage errors. */ }
  app.addHook("onClose", async () => {
    closed = true;
    if (subscribed) center.detach(observer);
    for (const timer of timers) clearTimeout(timer);
    store.close();
  });

  async function target(id: string): Promise<DocOwner> {
    if (!id || typeof id !== "string") fail("Select a session first.");
    const task = await getTask(id);
    if (!agents.some(a => a === task.backendId) || !task.agentSessionId || !task.worktreePath) fail("Open a native session first.");
    assertSessionId(task.agentSessionId, task.backendId);
    return { backend: task.backendId, session: task.agentSessionId, project: resolve(task.worktreePath) };
  }
  registerCommitChecks(app, store.root, target);
  type Query = { taskId: string; scope?: string; project?: string; search?: string; offset?: string };
  type Input = { title?: string; kind?: DocKind; text: string; version: number };
  type ById = { Params: { id: string } };
  const config = { bodyLimit: docBytes * 6 + 2048 };
  app.get<{ Querystring: Query }>("/api/docs", async ({ query }, reply) => {
    reply.header("cache-control", "private, no-store");
    const { taskId, project, scope, search, offset } = query;
    const owner = !taskId && typeof project === "string" && isAbsolute(project) && scope === "project"
      ? { project: resolve(project), backend: "", session: "" } : await target(taskId);
    return { ...store.list(owner, scope, search, Number(offset ?? 0)), mode: policies.get(key(owner.backend, owner.session))?.mode ?? "off" };
  });
  app.put<{ Querystring: Query; Body: { mode: DocMode } }>("/api/docs/mode", async ({ query, body }) => {
    const owner = await target(query.taskId), id = key(owner.backend, owner.session);
    const mode = body?.mode;
    store.configure(owner, mode);
    latest.delete(id);
    if (mode === "off") { policies.delete(id); live.delete(id); }
    else policies.set(id, { ...owner, mode });
    subscribe();
    return { mode };
  });
  type Create = Partial<Input> & { last?: boolean; interactive?: boolean; resolution?: DocResolution; replyKey?: string };
  app.post<{ Querystring: Query; Body: Create }>("/api/docs", config, async ({ query, body }) => {
    const owner = await target(query.taskId);
    let text = body?.text, source: string | undefined;
    if (body?.last === true) {
      const answer = await last(owner).catch(() => undefined);
      if (!answer) fail("No completed reply available. Select text or paste Markdown into a new document.", 409);
      if (body.resolution !== undefined && body.replyKey !== answer.key)
        fail("The latest reply changed. Cancel and save the intended reply again.", 409);
      text = answer.text;
      source = answer.key;
    }
    if (typeof text !== "string") fail("Enter Markdown to save.");
    try {
      return await store.save(owner, { text, title: body.title, kind: body.kind, resolution: body.resolution }, source);
    } catch (err) {
      if (body.interactive === true && err instanceof DocTitleConflict) return { conflict: err.conflict };
      throw err;
    }
  });
  app.get<ById & { Querystring: { version?: string } }>("/api/docs/:id", async ({ params, query }, reply) => {
    reply.header("cache-control", "private, no-store");
    return store.read(params.id, query.version === undefined ? undefined : Number(query.version));
  });
  app.put<ById & { Body: Input & { restore?: number } }>("/api/docs/:id", config, async ({ params, body }) => {
    const original = await store.read(params.id, body?.restore);
    const { version } = body ?? {};
    const { text, title, kind } = body?.restore !== undefined ? original : body ?? {};
    return store.save(original, { id: params.id, version, text, title, kind });
  });
  app.patch<ById & { Body: { pinned: boolean } }>("/api/docs/:id", async ({ params, body }) => {
    store.pin(params.id, body?.pinned);
    return { pinned: body.pinned };
  });
  app.delete<ById & { Body: { version: number; title: string } }>("/api/docs/:id", async ({ params, body }) => {
    await store.delete(params.id, body?.version, body?.title);
    return { deleted: true };
  });
  return {
    root: store.root, activate: subscribe,
    async beforeLaunch(agent: string) {
      if (pending.delete(agent)) await sync(agent as SkillBackendId, true);
    }
  };
}
