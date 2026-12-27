import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { prepareGateway } from "@agent-workbench/server";
import { socketTickets } from "../apps/server/src/socketTickets.ts";

let now = 0;
const tickets = socketTickets(() => now);
const protocols = ticket => ["aw.v1", "aw.ticket." + ticket];
const header = ticket => protocols(ticket).join(", ");
const expired = tickets.issue("/ws");
now += 15_000;
assert.equal(tickets.consume("/ws", header(expired)), false);
const wrongChannel = tickets.issue("/ws?activity=1");
assert.equal(tickets.consume("/ws", header(wrongChannel)), false);
const first = tickets.issue("/ws");
for (let i = 0; i < 256; i++) tickets.issue("/ws");
assert.equal(tickets.consume("/ws", header(first)), false);
for (const target of ["/ws", "/ws?activity=1", "/ws?shellOnly=1", "/ws?mobile=1&shellOnly=1",
  "/ws/voice", "/ws/mix/room", "/ws/side-chat/session"]) {
  const value = tickets.issue(target);
  assert.ok(value);
  assert.equal(tickets.consume(target, header(value)), true);
  assert.equal(tickets.consume(target, header(value)), false);
}

const dir = await mkdtemp(join(tmpdir(), "aw-auth-check."));
const token = randomUUID();
const headers = { authorization: "Bearer " + token };
let app;
try {
  ({ app } = await prepareGateway({
    store: { path: join(dir, "store.json"), listPrompts: async () => [] },
    orchestrator: {}, terminals: { voice: { connect: socket => socket.send("ready") } },
    skills: {}, backups: {},
  }, { host: "127.0.0.1", port: 0, token }, false));
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const legacy = "/api/prompts?token=" + token;
  assert.equal((await app.inject({ url: "/api/prompts", headers })).statusCode, 200);
  assert.equal((await app.inject({ url: legacy })).statusCode, 200);
  assert.equal((await app.inject({ url: legacy, headers: { authorization: "Bearer incorrect" } })).statusCode, 401);
  const issue = (url, headers, target = "/ws/voice") =>
    app.inject({ method: "POST", url, headers, payload: { target } });
  const path = "/api/ws-ticket";
  assert.equal((await issue(path, {})).statusCode, 401);
  assert.equal((await issue(path + "?token=" + token, {})).statusCode, 401);
  assert.equal((await issue(path, headers, "/api/prompts")).statusCode, 400);
  const result = await issue(path, headers);
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers["cache-control"], "no-store");
  const { ticket } = result.json();
  assert.notEqual(ticket, token);
  const url = base.replace("http:", "ws:") + "/ws/voice";
  const ws = new WebSocket(url, protocols(ticket), { origin: base });
  assert.equal(String((await once(ws, "message"))[0]), "ready");
  assert.equal(ws.protocol, "aw.v1");
  ws.close();
  await once(ws, "close");
  const second = new WebSocket(url, protocols(ticket), { origin: base });
  assert.equal((await once(second, "close"))[0], 1008);
} finally {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
}
console.log("Gateway authentication passed for Bearer headers, legacy links, ticket scope, expiration and single use.");
