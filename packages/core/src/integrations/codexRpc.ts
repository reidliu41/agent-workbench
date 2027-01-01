import { assertSessionId, SESSION_UUID } from "../security/sessionId.js";
import { childEnvironment } from "../security/process.js";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

export interface CodexThread {
  id: string;
  cwd: string;
  name?: string | null;
  preview: string;
  createdAt: number;
  updatedAt: number;
  path?: string | null;
}

class CodexRpc {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private nextId = 0;
  private stderr = "";

  constructor(env?: NodeJS.ProcessEnv) {
    this.child = spawn(process.env.CODEX_CLI_COMMAND ?? "codex", ["app-server", "--listen", "stdio://"], {
      stdio: ["pipe", "pipe", "pipe"], env: childEnvironment(env),
    });
    const lines = createInterface({ input: this.child.stdout });
    this.child.stderr.on("data", (chunk: Buffer) => { this.stderr = (this.stderr + chunk.toString()).slice(-2000); });
    lines.on("line", (line) => {
      let message: { id?: number; result?: unknown; error?: { message?: string } };
      try { message = JSON.parse(line); } catch { return; }
      if (typeof message.id !== "number") return;
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error.message ?? "Codex request failed."));
      else request.resolve(message.result);
    });
    this.child.on("error", (error) => this.fail(error));
    this.child.on("close", () => {
      lines.close();
      this.fail(new Error(this.stderr.trim() || "Codex session service exited."));
    });
  }

  async initialize(): Promise<void> {
    await this.request("initialize", {
      clientInfo: { name: "agent_workbench", title: "Agent Workbench", version: "0.1.12" },
      capabilities: { experimentalApi: true },
    });
    this.child.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`);
  }

  request<T>(method: string, params: unknown): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex ${method} timed out.`));
      }, 30_000);
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`, (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  close(): void {
    this.fail(new Error("Codex session service closed."));
    this.child.stdin.end();
    this.child.kill("SIGTERM");
  }

  private fail(error: Error): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
  }
}

async function withCodexRpc<T>(operation: (rpc: CodexRpc) => Promise<T>, env?: NodeJS.ProcessEnv): Promise<T> {
  const rpc = new CodexRpc(env);
  try {
    await rpc.initialize();
    return await operation(rpc);
  } finally {
    rpc.close();
  }
}

let catalog: { command: string; extraKey: string; expiresAt: number; value: Promise<CodexThread[]> } | undefined;

export function listNativeCodexThreads(refresh = false, extraIds: string[] = []): Promise<CodexThread[]> {
  const command = process.env.CODEX_CLI_COMMAND ?? "codex";
  const extraKey = [...new Set(extraIds)].sort().join(",");
  if (!refresh && catalog?.command === command && catalog.extraKey === extraKey && catalog.expiresAt > Date.now()) return catalog.value;
  const value = withCodexRpc(async (rpc) => {
    const threads = new Map<string, CodexThread>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const result = await rpc.request<{ data: CodexThread[]; nextCursor?: string | null }>("thread/list", {
        cursor, limit: 100, sortKey: "updated_at", modelProviders: [], useStateDbOnly: true,
        sourceKinds: ["cli", "vscode", "appServer", "unknown"],
      });
      for (const thread of result.data) {
        if (typeof thread.id === "string" && typeof thread.cwd === "string") threads.set(thread.id, thread);
      }
      cursor = result.nextCursor || undefined;
      if (cursor && seen.has(cursor)) throw new Error("Codex returned a repeated session page.");
      if (cursor) seen.add(cursor);
    } while (cursor);
    const missing = [...new Set(extraIds)].filter((id) => !threads.has(id));
    const archived = new Set<string>();
    for (let index = 0; index < missing.length; index += 100) {
      const result = await rpc.request<{ data: CodexThread[] }>("thread/list", {
        includedThreadIds: missing.slice(index, index + 100), archived: true,
        limit: 100, modelProviders: [], useStateDbOnly: true,
      });
      for (const thread of result.data) archived.add(thread.id);
    }
    // Empty native sessions may have durable history before Codex indexes them.
    // Include existing Workbench bindings without starting/resuming those agents.
    for (const id of missing) {
      if (archived.has(id)) continue;
      try {
        const { thread } = await rpc.request<{ thread: CodexThread }>("thread/read", { threadId: id, includeTurns: false });
        if (!thread.path?.split(/[\\/]/).includes("archived_sessions")) threads.set(id, thread);
      } catch {
        // A native session can be deleted outside Workbench.
      }
    }
    return [...threads.values()].sort((left, right) => right.updatedAt - left.updatedAt);
  });
  catalog = { command, extraKey, expiresAt: Date.now() + 5000, value };
  void value.catch(() => { if (catalog?.value === value) catalog = undefined; });
  return value;
}

export function readNativeCodexThread(id: string): Promise<CodexThread> {
  assertSessionId(id, "codex");
  return withCodexRpc(async (rpc) => (await rpc.request<{ thread: CodexThread }>("thread/read", {
    threadId: id, includeTurns: false,
  })).thread);
}

export async function deleteNativeCodexThread(id: string): Promise<void> {
  if (!SESSION_UUID.test(id)) throw new Error("A native Codex session UUID is required.");
  try {
    // The UI already confirmed this exact UUID. Use Codex's own deletion and
    // normal shared-daemon selection; never unlink history or project files.
    await promisify(execFile)(process.env.CODEX_CLI_COMMAND ?? "codex", ["delete", id, "--force"], { env: childEnvironment(), timeout: 30_000, maxBuffer: 1024 * 1024 });
  } catch (error) {
    const failure = error as Error & { stderr?: string };
    const message = failure.stderr?.trim() || failure.message;
    if (/^(?:Error: )?failed to delete session\.?$/i.test(message)) {
      throw Object.assign(new Error("Codex could not delete this session. If it is open in another terminal or Workbench instance, close it there and retry."), { code: "CODEX_DELETE_FAILED" });
    }
    throw new Error(message);
  } finally {
    catalog = undefined;
  }
}

export async function startNativeCodexThread(cwd: string, env?: NodeJS.ProcessEnv, model?: string, effort?: string): Promise<CodexThread> {
  const thread = await withCodexRpc(async (rpc) => {
    const config = effort ? { model_reasoning_effort: effort } : undefined;
    const { thread } = await rpc.request<{ thread: CodexThread }>("thread/start", { cwd, ephemeral: false, model, config });
    // Codex keeps a brand-new empty thread in memory until it has durable metadata.
    // Naming and unloading it flushes that metadata before the native TUI resumes it.
    await rpc.request("thread/name/set", { threadId: thread.id, name: "New session" });
    await rpc.request("thread/unsubscribe", { threadId: thread.id });
    return { ...thread, name: "New session" };
  }, env);
  catalog = undefined;
  return thread;
}
