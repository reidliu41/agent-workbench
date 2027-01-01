import { createServer, type IncomingMessage, type IncomingHttpHeaders } from "node:http";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import type { VoiceApprovals } from "./voiceApprovals.js";

interface Bridge { path: string; close: () => Promise<void>; }

// Avoid decoding streamed deltas from any terminal, including while another
// session is waiting for a decision. Confirm the full method after parsing.
function voiceFrame(raw: Buffer, voice: VoiceApprovals | undefined): boolean {
  if (!voice?.enabled) return false;
  return raw.includes('/requestApproval"') || (voice.pending &&
    (raw.includes('serverRequest/resolved') || raw.includes('/completed"') || raw.includes('thread/closed')));
}

// Codex 0.174 can leave earlier activity outside a completed turn's disclosure
// when its history arrives in item pages. Use the full-snapshot compatibility
// path for this UI connection. The daemon, stored history and live RPC remain
// unchanged. See upstream codex-rs/tui/src/app_server_session/history.rs.
export class CodexHistoryBridge {
  private readonly bridges = new Map<string, Promise<Bridge>>();

  constructor(private readonly voice?: VoiceApprovals) {}

  async socket(upstream: string, legacy = true): Promise<string> {
    const key = String(legacy) + upstream;
    let bridge = this.bridges.get(key);
    if (!bridge) {
      bridge = this.start(upstream, legacy).catch((error) => { this.bridges.delete(key); throw error; });
      this.bridges.set(key, bridge);
    }
    return (await bridge).path;
  }

  async close(): Promise<void> {
    const bridges = [...this.bridges.values()];
    this.bridges.clear();
    await Promise.all(bridges.map(async (pending) => { const bridge = await pending.catch(() => undefined); await bridge?.close(); }));
  }

  private async start(upstreamPath: string, legacy: boolean): Promise<Bridge> {
    const directory = await mkdtemp(join(tmpdir(), "aw-codex-ui-"));
    const path = join(directory, "rpc.sock");
    const server = createServer();
    const sockets = new Set<WebSocket>();
    const replies = new WeakMap<IncomingMessage, IncomingHttpHeaders>();
    const wss = new WebSocketServer({ noServer: true });
    wss.on("headers", (headers, request) => {
      for (const [name, value] of Object.entries(replies.get(request) ?? {})) {
        if (name.startsWith("x-codex-") && typeof value === "string") headers.push(`${name}: ${value}`);
      }
    });
    server.on("upgrade", (request, socket, head) => {
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => name.startsWith("x-codex-") || name === "authorization"));
      const upstream = new WebSocket(`ws+unix://${upstreamPath}:/rpc`, { headers });
      sockets.add(upstream);
      const pending = new Map<string, string>();
      const queued: Array<{ data: Buffer; binary: boolean }> = [];
      let client: WebSocket | undefined;
      let thread = "";
      const voice = this.voice;
      const disconnect = () => voice?.disconnect(upstream);

      upstream.on("upgrade", (response) => replies.set(request, response.headers));
      upstream.on("message", (data, binary) => {
        const raw = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
        let output = raw;
        // On current CLIs, pass through streaming output without decoding it.
        if (!binary && (legacy || voiceFrame(raw, voice))) {
          try {
            const message = JSON.parse(raw.toString());
            const method = legacy && message.method === undefined ? pending.get(JSON.stringify(message.id)) : undefined;
            if (method) pending.delete(JSON.stringify(message.id));
            if (voice?.enabled && thread && message.params?.threadId === thread) {
              const params = message.params;
              if (message.method === "item/commandExecution/requestApproval") {
                const delivery = voice.request(upstream, thread, message.id, params, () => {
                  if (client?.readyState === WebSocket.OPEN) client.send(raw, { binary: false });
                });
                if (delivery === "deferred") return;
              }
              if (message.method === "serverRequest/resolved") voice.answered(upstream, params.requestId);
              if (message.method === "item/completed") voice.completed(upstream, thread, params.turnId, params.item?.id);
              if (message.method === "turn/completed") voice.completed(upstream, thread, params.turn?.id);
              if (message.method === "thread/closed") disconnect();
            }
            if ((method === "thread/read" || method === "thread/resume") && message.result?.thread?.historyMode === "paginated") {
              message.result.thread.historyMode = "legacy";
              if (method === "thread/resume") {
                message.result.turnsBackwardsCursor = null;
                message.result.itemsBackwardsCursor = null;
              }
              output = Buffer.from(JSON.stringify(message));
            }
          } catch { /* Opaque frames pass through unchanged. */ }
        }
        if (client?.readyState === WebSocket.OPEN) client.send(output, { binary });
        else if (!client) queued.push({ data: output, binary });
      });
      upstream.on("open", () => {
        if (socket.destroyed) { upstream.terminate(); return; }
        wss.handleUpgrade(request, socket, head, (downstream) => {
          client = downstream;
          sockets.add(downstream);
          for (const frame of queued) downstream.send(frame.data, { binary: frame.binary });
          queued.length = 0;
          downstream.on("message", (data, binary) => {
            if (upstream.readyState !== WebSocket.OPEN) return;
            let output = data;
            if (!binary && (legacy || voice?.pending || !Buffer.isBuffer(data) || data.includes('"thread/resume"'))) {
              try {
                const message = JSON.parse(String(data));
                if (voice && message.method === "thread/resume") {
                  disconnect();
                  thread = typeof message.params?.threadId === "string" ? message.params.threadId : "";
                }
                if (voice?.pending && message.params?.threadId === thread &&
                    (message.method === "turn/interrupt" || message.method === "thread/unsubscribe")) disconnect();
                if (voice?.pending && message.method === undefined && ("result" in message || "error" in message)) {
                  voice.answered(upstream, message.id);
                }
                if (legacy && (typeof message.id === "number" || typeof message.id === "string") && typeof message.method === "string") {
                  pending.set(JSON.stringify(message.id), message.method);
                }
                if (legacy && message.method === "thread/resume" && message.params?.excludeTurns === true) {
                  message.params.excludeTurns = false;
                  output = Buffer.from(JSON.stringify(message));
                }
              } catch { /* Opaque frames pass through unchanged. */ }
            }
            upstream.send(output, { binary });
          });
          downstream.on("error", () => upstream.terminate());
          downstream.on("close", () => { disconnect(); sockets.delete(downstream); upstream.close(); });
        });
      });
      upstream.on("error", () => { client?.terminate(); socket.destroy(); });
      upstream.on("close", () => { disconnect(); sockets.delete(upstream); client?.close(); socket.destroy(); });
      socket.on("error", () => upstream.terminate());
      socket.on("close", () => { if (upstream.readyState === WebSocket.CONNECTING) upstream.terminate(); });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(path, () => { server.off("error", reject); resolve(); });
      });
      await chmod(path, 0o600);
    } catch (error) {
      server.close();
      wss.close();
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      path,
      close: async () => {
        for (const socket of sockets) socket.terminate();
        wss.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await rm(directory, { recursive: true, force: true });
      },
    };
  }
}
