import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { CodexHistoryBridge } from "../apps/server/src/codexHistoryBridge.ts";

const directory = await mkdtemp(join(tmpdir(), "aw-history-check-"));
const upstreamPath = join(directory, "upstream.sock");
const server = createServer();
const wss = new WebSocketServer({ server });
const bridge = new CodexHistoryBridge();
const seen = [];
const source = {
  historyMode: "paginated", id: "native-thread", cwd: "/original/project", turns: [
    { id: "old-turn", status: "completed", items: Array.from({ length: 300 }, (_, index) => ({ id: String(index), type: "commandExecution" })) },
    { id: "live-turn", status: "inProgress", items: [{ type: "agentMessage", phase: "commentary", text: "Working" }] },
  ],
};
let peer, client;
wss.on("headers", (headers) => headers.push("x-codex-websocket-session-id: upstream-session"));
wss.on("connection", (socket, request) => {
  peer = socket;
  assert.equal(request.headers["x-codex-probe"], "preserved");
  socket.on("message", (data) => {
    const message = JSON.parse(String(data)); seen.push(message);
    if (message.method === "thread/read" || message.method === "thread/resume") {
      socket.send(JSON.stringify({ id: message.id, result: { thread: source, turnsBackwardsCursor: "older", itemsBackwardsCursor: "more" } }));
    } else if (message.method === "probe/error") socket.send(JSON.stringify({ id: message.id, error: { code: -32601, message: "Native error" } }));
  });
});
try {
  await new Promise((resolve) => server.listen(upstreamPath, resolve));
  const [path, same] = await Promise.all([bridge.socket(upstreamPath), bridge.socket(upstreamPath)]);
  assert.equal(path, same, "concurrent attachments reuse one bridge");
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  client = new WebSocket(`ws+unix://${path}:/rpc`, { headers: { "x-codex-probe": "preserved" } });
  client.on("upgrade", (response) => assert.equal(response.headers["x-codex-websocket-session-id"], "upstream-session"));
  await once(client, "open");
  const request = async (message) => {
    const response = once(client, "message");
    client.send(JSON.stringify(message));
    return JSON.parse(String((await response)[0]));
  };
  const metadata = await request({ id: 1, method: "thread/read", params: { threadId: source.id, includeTurns: false } });
  assert.equal(metadata.result.thread.historyMode, "legacy");
  assert.equal(seen[0].params.includeTurns, false, "metadata reads remain metadata reads");
  const resume = { id: "resume-1", method: "thread/resume", params: { threadId: source.id, cwd: source.cwd, excludeTurns: true, approvalPolicy: "on-request" } };
  const result = await request(resume);
  assert.deepEqual(seen[1], { ...resume, params: { ...resume.params, excludeTurns: false } }, "only history hydration may change");
  assert.equal(result.result.thread.turns[0].items.length, 300, "a turn larger than an item page must arrive intact");
  assert.equal(result.result.thread.turns[1].items[0].phase, "commentary");
  assert.equal(result.result.thread.turns[1].status, "inProgress");
  assert.equal(result.result.turnsBackwardsCursor, null);
  assert.equal(result.result.itemsBackwardsCursor, null);
  assert.equal(source.historyMode, "paginated", "upstream data is never rewritten");
  const event = { method: "item/agentMessage/delta", params: { threadId: source.id, delta: "Live text" } };
  let incoming = once(client, "message"); peer.send(JSON.stringify(event));
  assert.deepEqual(JSON.parse(String((await incoming)[0])), event, "live output must pass through unchanged");
  const approval = { id: 4, method: "item/commandExecution/requestApproval", params: { threadId: source.id, command: "sample" } };
  incoming = once(client, "message"); peer.send(JSON.stringify(approval));
  assert.deepEqual(JSON.parse(String((await incoming)[0])), approval, "approval requests must pass through unchanged");
  const answer = { id: 4, result: { decision: "decline" } };
  const upstreamAnswer = once(peer, "message"); client.send(JSON.stringify(answer));
  assert.deepEqual(JSON.parse(String((await upstreamAnswer)[0])), answer, "approval decisions must pass through unchanged");
  assert.deepEqual(await request({ id: 5, method: "probe/error" }), { id: 5, error: { code: -32601, message: "Native error" } });
  const closed = once(peer, "close"); client.close(); await closed;
  await bridge.close();
  await assert.rejects(stat(path), { code: "ENOENT" });
  console.log("Codex history compatibility ok: complete long turns, private socket, shared backend, live output, approvals, native errors, disconnect cleanup");
} finally {
  client?.terminate(); peer?.terminate();
  await bridge.close(); wss.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
