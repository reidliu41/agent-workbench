// Bearer authentication and single-use WebSocket ticket smoke check.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { createWorkbenchServer } from "@agent-workbench/server";
import { socketTickets } from "../apps/server/src/socketTickets.ts";

let now = 0;
const tickets = socketTickets(() => now);
const protocols = (ticket) => ["aw.v1", "aw.ticket." + ticket];
const header = (ticket) => protocols(ticket).join(", ");
const expired = tickets.issue("/ws");
now += 15_000;
assert.equal(tickets.consume("/ws", header(expired)), false, "tickets must expire");
const wrongChannel = tickets.issue("/ws?activity=1");
assert.equal(tickets.consume("/ws", header(wrongChannel)), false, "tickets must match their target");
const first = tickets.issue("/ws");
for (let i = 0; i < 256; i++) tickets.issue("/ws");
assert.equal(tickets.consume("/ws", header(first)), false, "old entries must not survive 256 newer tickets");
for (const target of ["/ws", "/ws?activity=1", "/ws?shellOnly=1"]) {
  const value = tickets.issue(target);
  assert.ok(value);
  assert.equal(tickets.consume(target, header(value)), true);
  assert.equal(tickets.consume(target, header(value)), false, "a ticket is single use");
}
// Routes this build never serves must not be issuable.
for (const target of ["/ws/voice", "/ws/mix/room", "/ws/side-chat/session", "/api/prompts"]) {
  assert.equal(tickets.issue(target), undefined, `unreachable target must be rejected: ${target}`);
}

const dir = await mkdtemp(join(tmpdir(), "aw-auth-check."));
const token = "local_auth_smoke_token_1234567890";
const headers = { authorization: "Bearer " + token };
let started;
try {
  started = await createWorkbenchServer({
    host: "127.0.0.1",
    port: 0,
    storePath: join(dir, "store.json"),
    worktreeRoot: join(dir, "worktrees"),
    token,
  });
  const address = started.app.server.address();
  assert(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  // Bearer headers authenticate; a legacy query token still works on its own,
  // but can never rescue or override an explicit wrong Authorization header.
  const legacy = "/api/prompts?token=" + token;
  assert.equal((await fetch(base + "/api/prompts", { headers })).status, 200);
  assert.equal((await fetch(base + legacy)).status, 200);
  assert.equal((await fetch(base + legacy, { headers: { authorization: "Bearer incorrect" } })).status, 401);

  // The ticket endpoint authenticates through the shared preHandler and never
  // accepts the legacy query parameter as its credential.
  const issue = (url, requestHeaders, target = "/ws") =>
    fetch(base + url, {
      method: "POST",
      headers: requestHeaders,
      body: JSON.stringify({ target }),
    });
  const path = "/api/ws-ticket";
  assert.equal((await issue(path, { "content-type": "application/json" })).status, 401);
  assert.equal((await issue(path + "?token=" + token, { "content-type": "application/json" })).status, 401);
  const badTarget = await issue(path, { "content-type": "application/json", ...headers }, "/api/prompts");
  assert.equal(badTarget.status, 400);
  const result = await issue(path, { "content-type": "application/json", ...headers });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  const { ticket } = await result.json();
  assert.notEqual(ticket, token);

  // A browser exchanges the bearer for the ticket and connects without ever
  // placing the gateway token in a WebSocket URL.
  const url = base.replace("http:", "ws:") + "/ws";
  const ws = new WebSocket(url, protocols(ticket), { origin: base });
  await once(ws, "open");
  assert.equal(ws.protocol, "aw.v1");
  ws.close();
  await once(ws, "close");
  const second = new WebSocket(url, protocols(ticket), { origin: base });
  assert.equal((await once(second, "close"))[0], 1008, "a replayed ticket must be rejected");
  const third = new WebSocket(url, ["aw.v1", "aw.ticket." + randomUUID()], { origin: base });
  assert.equal((await once(third, "close"))[0], 1008, "an unknown ticket must be rejected");
} finally {
  await started?.app.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
}
console.log("Gateway authentication passed for Bearer headers, legacy links, ticket scope, expiration and single use.");
