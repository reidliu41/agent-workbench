import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createBackup } from "@agent-workbench/core";

const agents = new Set(["codex", "claude", "opencode", "hermes", "brainstorm-mix", "gemini", "gemini-acp", "qwen", "copilot", "generic-pty"]);

export interface BackupState {
  busy: boolean;
  activitySnapshot?: () => string;
}

export function registerBackups(app: FastifyInstance, store: string, state: BackupState): void {
  app.post<{ Params: { agent: string } }>("/api/backups/:agent", {
    bodyLimit: 1024,
  }, async (request, reply) => {
    const agent = request.params.agent;
    if (!agents.has(agent)) {
      throw Object.assign(new Error("Unsupported backup selection."), {
        code: "BACKUP_ERROR",
        statusCode: 400,
      });
    }
    if (state.busy) {
      throw Object.assign(new Error("A backup is already in progress."), {
        code: "BACKUP_ERROR",
        statusCode: 409,
      });
    }
    state.busy = true;
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), "aw-backup-"));
      const result = await createBackup(directory, store, state.activitySnapshot?.());
      const content = await readFile(result.path);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      reply.header("cache-control", "private, no-store");
      reply.header("content-disposition", `attachment; filename="workbench-${agent}-${stamp}.json"`);
      reply.header("content-length", content.length);
      reply.header("x-backup-redactions", String(result.redactions));
      return reply.type("application/json").send(content);
    } finally {
      state.busy = false;
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  });
}
