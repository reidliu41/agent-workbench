import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createBackup } from "@agent-workbench/core";

const downloadRoute = "/api/backups/download/:id";
const cookieName = "aw-backup";
const lifetime = 120_000;
const prefix = new Map([["codex", "codex"], ["claude", "claude"], ["opencode", "opencode"], ["brainstorm-mix", "mix"]]);

type BrowserData = { version: number; settings: unknown[]; rooms: unknown[]; lessons: unknown[] };

export interface BackupState {
  busy: boolean;
  cleaningUploads?: boolean;
  activitySnapshot?: () => string;
  ready?: { id: string; secret: string; path: string; size: number; filename: string; timer: NodeJS.Timeout; dispose: () => Promise<void> };
}

export function registerBackups(app: FastifyInstance, store: string, state: BackupState,
  authorize: (request: FastifyRequest, reply: FastifyReply) => Promise<void>) {
  app.post<{ Params: { agent: string }; Querystring: { offset: string; stamp?: string }; Body: BrowserData }>(
    "/api/backups/:agent", { bodyLimit: 32 * 1024 * 1024, onRequest: authorize }, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const agent = prefix.get(request.params.agent);
      const offset = Number(request.query.offset);
      const browser = request.body;
      if (!agent || !Number.isInteger(offset) || Math.abs(offset) > 14 * 60 || browser?.version !== 1 ||
          ![browser.settings, browser.rooms, browser.lessons].every(Array.isArray)) {
        return reply.code(400).send({ message: "Invalid backup request." });
      }
      if (state.cleaningUploads) return reply.code(409).send({ message: "Wait for screenshot cleanup to finish, then try again." });
      if (state.busy) return reply.code(409).send({ message: "A backup is already in progress. Please try again shortly." });
      state.busy = true;
      const controller = new AbortController();
      const abort = () => controller.abort();
      reply.raw.once("close", abort);
      // Use the date shown in the save dialog. The client cannot supply a path.
      const stamp = request.query.stamp;
      const time = typeof stamp === "string" && /^\d{4}(-\d{2}){5}$/.test(stamp) ? stamp :
        new Date(Date.now() - offset * 60_000).toISOString().slice(0, 19).replace(/[T:]/g, "-");
      const filename = agent + "-" + time + ".tar.gz";
      const id = randomUUID(), secret = randomUUID();
      const url = "/api/backups/download/" + id;
      // Opt-in streaming keeps the original JSON contract for older web clients.
      const stream = request.headers.accept === "application/x-ndjson" ? new PassThrough() : undefined;
      const secure = request.protocol === "https" || request.headers.origin?.startsWith("https://");
      const cookie = cookieName + "=" + secret + "; HttpOnly; SameSite=Strict; Path=" + url + (secure ? "; Secure" : "");
      let directory: string | undefined;
      let timer: NodeJS.Timeout | undefined;
      const dispose = async () => {
        clearTimeout(timer);
        if (state.ready?.id === id) state.ready = undefined;
        if (directory) await rm(directory, { recursive: true, force: true }).catch(() => app.log.warn("Temporary backup cleanup failed"));
        state.busy = false;
      };
      try {
        if (stream) {
          // The server starts the two-minute redemption window when the archive
          // is ready. A large compression job can itself take longer than that.
          reply.header("Set-Cookie", cookie)
            .header("X-Accel-Buffering", "no")
            .header("X-Content-Type-Options", "nosniff")
            .type("application/x-ndjson").send(stream);
        }
        directory = await mkdtemp(join(tmpdir(), "aw-backup-"));
        const { path, count, skipped } = await createBackup(directory, store, JSON.stringify(browser), controller.signal,
          stream ? progress => {
            if (!stream.writableNeedDrain) stream.write(JSON.stringify({ progress }) + "\n");
          } : undefined, state.activitySnapshot?.());
        const { size } = await stat(path);
        controller.signal.throwIfAborted();
        timer = setTimeout(() => void dispose(), lifetime);
        timer.unref();
        state.ready = { id, secret, path, size, filename, timer, dispose };
        // Let the browser stream to disk without putting the gateway token in
        // its download history. Both the random URL and the cookie are required.
        const download = { url, filename, count, size, skipped };
        if (stream) {
          stream.end(JSON.stringify({ download }) + "\n");
          return reply;
        }
        reply.header("Set-Cookie", cookie + "; Max-Age=120");
        return download;
      } catch (error) {
        await dispose();
        const full = (error as NodeJS.ErrnoException).code === "ENOSPC";
        const message = full ? "Free space on the Workbench machine and try again."
          : "Backup failed. Check file access, session databases and free space, then retry.";
        if (stream) {
          stream.end(JSON.stringify({ message }) + "\n");
          return reply;
        }
        return reply.code(full ? 507 : 500).send({ message });
      } finally {
        reply.raw.off("close", abort);
      }
    });

  function matches(request: FastifyRequest) {
    return !!state.ready && request.method === "GET" && request.routeOptions.url === downloadRoute &&
      (request.params as { id: string }).id === state.ready.id &&
      request.headers.cookie?.split(/;\s*/).includes(cookieName + "=" + state.ready.secret);
  }

  app.get(downloadRoute, { exposeHeadRoute: false }, (request, reply) => {
    if (!state.ready || !matches(request)) return reply.code(404).send({ message: "Download expired. Create a new backup." });
    const item = state.ready;
    clearTimeout(item.timer);
    state.ready = undefined;
    reply.raw.once("close", () => void item.dispose());
    return reply.header("Set-Cookie", cookieName + "=; HttpOnly; SameSite=Strict; Max-Age=0; Path=/api/backups/download/" + item.id)
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Disposition", 'attachment; filename="' + item.filename + '"')
      .header("Content-Length", item.size)
      .type("application/gzip").send(createReadStream(item.path));
  });
  return matches;
}
