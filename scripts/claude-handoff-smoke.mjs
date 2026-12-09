import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, appendFile, readdir, chmod, symlink, unlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EventEmitter } from "node:events";
import { WebSocket } from "ws";
import { createWorkbenchServer } from "../apps/server/src/index.ts";
import { SessionHandoffs } from "../apps/server/src/sessionHandoffs.ts";
import { ClaudeHandoffInbox } from "../apps/server/src/claudeHandoffInbox.ts";
import { LocalStore } from "../packages/core/src/storage/localStore.ts";
import { SqliteStore } from "../packages/core/src/storage/sqliteStore.ts";
import { DEFAULT_HANDOFF_INSTRUCTIONS, formatHandoff } from "../packages/protocol/src/handoffs.ts";

const root = await mkdtemp(join(tmpdir(), "aw-claude-handoff-")), home = join(root, "claude"), project = join(root, "sample project");
const storePath = join(root, "store.json"), statePath = join(root, "native-state.json"), logPath = statePath + ".log";
const ids = Array.from({ length: 4 }, (_, i) => `40000000-0000-4000-8000-00000000000${i + 1}`), token = "claude-handoff-test-token";
const keys = ["CLAUDE_CODE_COMMAND", "CLAUDE_CONFIG_DIR", "AGENT_WORKBENCH_TEST_CLAUDE_LOG", "AGENT_WORKBENCH_TEST_CLAUDE_STATE", "CODEX_CLI_COMMAND", "CODEX_HOME", "AGENT_WORKBENCH_TEST_CODEX_STATE"];
const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
let server, socket;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function wait(check, label, timeout = 15000) { const deadline = Date.now() + timeout; while (Date.now() < deadline) { if (await check()) return; await delay(50); } throw new Error("Timed out: " + label); }
try {
  await mkdir(home); await mkdir(project); await mkdir(join(home, "projects"), { recursive: true });
  const directory = join(home, "projects", project.replace(/[^a-zA-Z0-9]/g, "-")); await mkdir(directory);
  const command = join(root, "mock claude"); await writeFile(command, await readFile(new URL("./fixtures/claude-cli.mjs", import.meta.url)), { mode: 0o755 });
  const codex = join(root, "mock codex"); await writeFile(codex, await readFile(new URL("./fixtures/codex-cli.mjs", import.meta.url)), { mode: 0o755 });
  const codexState = join(root, "codex-state.json"); await mkdir(join(root, "codex-home"));
  await writeFile(codexState, JSON.stringify({ threads: ids.map((id) => ({ id, cwd: project, name: "Other provider", preview: "Fictional other provider.", createdAt: 1700000000, updatedAt: 1700000001, path: join(root, id + ".jsonl") })) }));
  const threads = ids.map((id, n) => ({ id, cwd: project, path: join(directory, id + ".jsonl"), name: ["Architecture", "Implementation", "Verification", "Release"][n] }));
  for (const item of threads) await writeFile(item.path, [
    { type: "api-request-route", credential: "PRIVATE_CLAUDE_CREDENTIAL", body: "αβγ".repeat(400000) },
    { parentUuid: null, sessionId: item.id, type: "user", uuid: randomUUID(), cwd: project, timestamp: "2025-01-01T00:00:00Z", message: { role: "user", content: "Build a fictional sample feature." } },
    { type: "assistant", sessionId: item.id, uuid: randomUUID(), cwd: project, message: { role: "assistant", content: [{ type: "text", text: "Completed the source boundary review and documented the open questions." }], stop_reason: "end_turn" } },
    { type: "assistant", isSidechain: true, message: { role: "assistant", content: [{ type: "text", text: "PRIVATE_SIDECHAIN_TEXT" }], stop_reason: "end_turn" } },
    { type: "custom-title", customTitle: item.name },
  ].map(JSON.stringify).join("\n") + "\n");
  await writeFile(statePath, JSON.stringify({ threads })); await writeFile(logPath, "");
  Object.assign(process.env, { CLAUDE_CODE_COMMAND: command, CLAUDE_CONFIG_DIR: home, AGENT_WORKBENCH_TEST_CLAUDE_LOG: logPath, AGENT_WORKBENCH_TEST_CLAUDE_STATE: statePath, CODEX_CLI_COMMAND: codex, CODEX_HOME: join(root, "codex-home"), AGENT_WORKBENCH_TEST_CODEX_STATE: codexState });
  server = await createWorkbenchServer({ host: "127.0.0.1", port: 0, token, storePath, worktreeRoot: join(root, "worktrees") });
  const base = `http://127.0.0.1:${server.app.server.address().port}`;
  const raw = (method, path, payload, auth = true) => server.app.inject({ method, url: path + (path.includes("?") ? "&" : "?") + (auth ? `token=${token}` : ""), payload });
  const api = async (method, path, payload) => { const r = await raw(method, path, payload); assert.equal(r.statusCode, 200, r.body); return r.json(); };
  const events = async () => (await readFile(logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
  const packets = async () => (await events()).filter((item) => item.kind === "native.queue");
  const list = () => api("GET", "/api/handoffs?backendId=claude");
  const draft = () => api("POST", "/api/handoffs", { backendId: "claude", source: ids[0], target: ids[1] });
  let graph = await api("GET", "/api/session-graph?backendId=claude");
  const change = async (operation) => { graph = await api("PATCH", "/api/session-graph", { backendId: "claude", revision: graph.revision, operation }); return graph; };
  const move = (column) => api("PATCH", "/api/session-board", { backendId: "claude", sessionId: ids[0], column });
  assert.equal((await raw("GET", "/api/handoffs?backendId=claude", undefined, false)).statusCode, 401);
  assert.equal((await raw("POST", "/api/handoffs", { backendId: "gemini", source: ids[0], target: ids[1] })).statusCode, 400);
  assert.equal((await raw("POST", "/api/handoffs", { backendId: "claude", source: ids[0], target: ids[1] })).statusCode, 409);
  await change({ type: "stack.create", name: "Sample delivery", sessionIds: ids });
  let record = await draft();
  assert.equal(record.backendId, "claude"); assert.match(record.fields.conclusions, /source boundary review/);
  assert.equal(JSON.stringify(record).includes("PRIVATE_CLAUDE_CREDENTIAL"), false); assert.equal(JSON.stringify(record).includes("PRIVATE_SIDECHAIN_TEXT"), false);
  assert.equal((await events()).length, 0, "preparing and viewing a Claude draft must not start a CLI");
  record = await api("PATCH", `/api/handoffs/${record.id}`, { revision: record.revision, action: "instructions", instructions: "Context only. Wait for my next instruction." });
  await appendFile(threads[0].path, JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Updated source report from local history." }], stop_reason: "end_turn" } }) + "\n");
  record = await api("PATCH", `/api/handoffs/${record.id}`, { revision: record.revision, action: "regenerate" });
  assert.equal(record.fields.instructions, "Context only. Wait for my next instruction."); assert.match(record.fields.conclusions, /Updated source report/);
  assert.equal((await events()).length, 0);
  const fields = { ...record.fields, instructions: "Read this report only. Reply exactly Yes, I understand.", goal: "Reviewed fictional goal", conclusions: "Reviewed source work", nextSteps: "Wait for the next instruction." };
  const payload = { revision: record.revision, action: "send", fields, reviewedText: formatHandoff(fields, record) };
  const concurrent = await Promise.all([raw("PATCH", `/api/handoffs/${record.id}`, payload), raw("PATCH", `/api/handoffs/${record.id}`, payload)]);
  assert.deepEqual(concurrent.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal((await packets()).length, 1); assert.equal((await packets())[0].id, ids[1]); assert.equal((await packets())[0].text, payload.reviewedText);
  const started = (await events()).filter((item) => item.kind === "start");
  assert.equal(started.length, 1); assert.deepEqual(started[0].args, ["--resume", ids[1]]); assert.equal(started[0].cwd, project);
  const store = new LocalStore(storePath); await store.init(); const observer = new SessionHandoffs(store, {});
  await wait(async () => { await observer.observeReplies(); return (await list()).find((item) => item.id === record.id)?.status === "replied"; }, "native reply correlation");
  assert.equal((await list()).find((item) => item.id === record.id).reply, "Yes, I understand");
  assert.deepEqual(await api("GET", "/api/handoffs?backendId=codex"), [], "provider histories must stay isolated even when session UUIDs match");
  const task = await api("POST", "/api/native-sessions/open", { backendId: "claude", sessionId: ids[1] });
  socket = new WebSocket(base.replace("http", "ws") + `/ws?token=${token}`);
  let output = ""; socket.on("message", (data) => { const m = JSON.parse(data); if (m.taskId === task.id && m.type === "terminal.output") output += m.data; });
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  socket.send(JSON.stringify({ type: "terminal.open", taskId: task.id })); await wait(() => output.includes("CLAUDE SESSION"), "attach to the same native target");
  socket.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data: "KEEP_THIS_DRAFT" })); await wait(() => output.includes("KEEP_THIS_DRAFT"), "unsent draft");
  const inputCount = (await events()).filter((item) => item.kind === "input").length;
  await change({ type: "handoff.mode", source: ids[0], target: ids[1], mode: "auto" });
  const pending = await draft(); const saved = await api("PATCH", `/api/handoffs/${pending.id}`, { revision: pending.revision, action: "save", fields });
  const count = (await packets()).length;
  const automatic = await Promise.all([api("POST", "/api/handoffs", { backendId: "claude", source: ids[0], target: ids[1], mode: "auto" }), api("POST", "/api/handoffs", { backendId: "claude", source: ids[0], target: ids[1], mode: "auto" })]);
  assert.equal(automatic[0].id, saved.id); assert.equal(automatic[1].id, saved.id); assert.equal((await packets()).length, count + 1);
  assert.equal((await packets()).at(-1).text, formatHandoff(fields, saved));
  assert.equal((await events()).filter((item) => item.kind === "input").length, inputCount, "handoff delivery must never paste or press Enter into the target composer");
  socket.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data: "\r" }));
  await wait(async () => (await readFile(threads[1].path, "utf8")).includes('"content":"KEEP_THIS_DRAFT"'), "the original draft submits unchanged");
  assert.equal((await events()).filter((item) => item.kind === "start").length, 1, "handoffs reuse an open target without restarting it");
  socket.close(); socket = undefined;
  await move("done"); assert.ok((await list()).some((item) => item.mode === "auto" && item.trigger === "done"));
  const autoPackets = (await packets()).length; await move("done"); assert.equal((await packets()).length, autoPackets);
  await change({ type: "handoff.mode", source: ids[0], target: ids[1], mode: "review" }); await move("doing"); await move("done");
  assert.equal((await packets()).length, autoPackets); assert.ok((await list()).some((item) => item.trigger === "done" && item.status === "draft"));
  // Claude's native hold/refuse rules remain authoritative; a socket write is
  // only queued, never claimed as receipt or reply without transcript evidence.
  threads[1].inbound = "hold"; await writeFile(statePath, JSON.stringify({ threads }));
  const held = await draft(); const heldResult = await api("PATCH", `/api/handoffs/${held.id}`, { revision: held.revision, action: "send", fields: held.fields, reviewedText: formatHandoff(held.fields, held) });
  await observer.observeReplies(); assert.equal((await list()).find((item) => item.id === held.id).status, "queued");
  const beforeRecovery = (await packets()).length;
  await new SessionHandoffs(store, {}).init();
  assert.equal((await list()).find((item) => item.id === held.id).status, "uncertain"); assert.equal((await packets()).length, beforeRecovery, "restart must not replay a held message");
  threads[1].inbound = "accept"; threads[1].reply = "Late native reply."; await writeFile(statePath, JSON.stringify({ threads }));
  await wait(async () => { await observer.observeReplies(); return (await list()).find((item) => item.id === held.id)?.status === "replied"; }, "late native confirmation after recovery");
  assert.equal((await list()).find((item) => item.id === held.id).reply, "Late native reply.");
  threads[1].inbound = "refuse"; await writeFile(statePath, JSON.stringify({ threads }));
  const refused = await draft(); await api("PATCH", `/api/handoffs/${refused.id}`, { revision: refused.revision, action: "send", fields: refused.fields, reviewedText: formatHandoff(refused.fields, refused) });
  await delay(100); await observer.observeReplies(); assert.equal((await list()).find((item) => item.id === refused.id).status, "queued");
  // Reject unsafe endpoint changes without exposing a private filesystem path.
  threads[1].inbound = "accept"; await writeFile(statePath, JSON.stringify({ threads }));
  const registry = join(home, "sessions", (await readdir(join(home, "sessions")))[0]);
  const registration = JSON.parse(await readFile(registry, "utf8"));
  const alias = join(home, "inboxes", "symlink.sock"); await symlink(registration.messagingSocketPath, alias);
  await writeFile(registry, JSON.stringify({ ...registration, messagingSocketPath: alias }));
  const unsafe = await draft(); const unsafeResult = await api("PATCH", `/api/handoffs/${unsafe.id}`, { revision: unsafe.revision, action: "send", fields: unsafe.fields, reviewedText: formatHandoff(unsafe.fields, unsafe) });
  assert.equal(unsafeResult.status, "failed"); assert.equal(unsafeResult.warning.includes(root), false);
  await unlink(alias); await writeFile(registry, JSON.stringify(registration));
  await chmod(registry, 0o664);
  const protectedDraft = await draft(); const protectedResult = await api("PATCH", `/api/handoffs/${protectedDraft.id}`, { revision: protectedDraft.revision, action: "send", fields: protectedDraft.fields, reviewedText: formatHandoff(protectedDraft.fields, protectedDraft) });
  assert.equal(protectedResult.sentText, formatHandoff(refused.fields, refused), "the refused and later accepted messages must have identical text for this regression check");
  assert.equal(protectedResult.status, "queued", "native 0664 registry files in a private 0700 directory must work");
  await wait(async () => { await observer.observeReplies(); return (await list()).find((item) => item.id === protectedDraft.id)?.status === "replied"; }, "repeated text with a different native correlation ID");
  assert.equal((await list()).find((item) => item.id === refused.id).status, "queued", "a later identical report must never falsely confirm an earlier refused handoff");
  await chmod(join(home, "sessions"), 0o755);
  await chmod(registry, 0o666);
  const writable = await draft(); const writableResult = await api("PATCH", `/api/handoffs/${writable.id}`, { revision: writable.revision, action: "send", fields: writable.fields, reviewedText: formatHandoff(writable.fields, writable) });
  assert.equal(writableResult.status, "failed"); await chmod(registry, 0o600); await chmod(join(home, "sessions"), 0o700);
  await writeFile(registry, JSON.stringify({ ...registration, sessionId: ids[2] }));
  const mismatched = await draft(); const mismatchResult = await api("PATCH", `/api/handoffs/${mismatched.id}`, { revision: mismatched.revision, action: "send", fields: mismatched.fields, reviewedText: formatHandoff(mismatched.fields, mismatched) });
  assert.equal(mismatchResult.status, "failed", "a stale or replaced session identity must never receive the report");
  await writeFile(registry, JSON.stringify(registration));
  const projectAlias = join(root, "sample-alias"); await symlink(project, projectAlias, "dir");
  const aliasCount = (await packets()).length;
  await new ClaudeHandoffInbox().send(ids[1], projectAlias, "Fictional alias delivery.");
  await wait(async () => (await packets()).length === aliasCount + 1, "equivalent directory alias");
  // A stalled connection and a post-write disconnect must remain uncertain,
  // without retrying or reporting native delivery as confirmed.
  let destroyed = false;
  const stalled = new EventEmitter(); stalled.destroy = () => { destroyed = true; };
  const countBeforeTimeout = (await packets()).length;
  await assert.rejects(new ClaudeHandoffInbox(undefined, () => stalled).send(ids[1], project, "Fictional test message."), (error) => error.killed === false && /timed out/.test(error.message));
  assert.equal(destroyed, true); assert.equal((await packets()).length, countBeforeTimeout);
  const disconnected = new EventEmitter(); disconnected.destroy = () => {}; disconnected.end = () => queueMicrotask(() => disconnected.emit("error", new Error("fixture disconnect")));
  await assert.rejects(new ClaudeHandoffInbox(undefined, () => { queueMicrotask(() => disconnected.emit("connect")); return disconnected; }).send(ids[1], project, "Fictional test message."), (error) => error.killed === true);
  const premature = new EventEmitter(); premature.destroy = () => {};
  await assert.rejects(new ClaudeHandoffInbox(undefined, () => { queueMicrotask(() => premature.emit("finish")); return premature; }).send(ids[1], project, "Fictional test message."), /closed before/);
  const sqlite = new SqliteStore(join(root, "handoffs.sqlite"), storePath); await sqlite.init();
  assert.deepEqual(await sqlite.listHandoffs(), await store.listHandoffs());
  await sqlite.deleteNativeSessions("codex", ids); assert.ok((await sqlite.listHandoffs()).length);
  await sqlite.deleteNativeSessions("claude", [ids[1]]); assert.equal((await sqlite.listHandoffs()).length, 0);
  for (const item of await list()) if (item.status === "draft") await api("PATCH", `/api/handoffs/${item.id}`, { revision: item.revision, action: "cancel" });
  await change({ type: "handoff.mode", source: ids[0], target: ids[1], mode: "review" }); await move("doing");
  if (process.env.AGENT_WORKBENCH_BROWSER_CHECK) {
    const checked = await promisify(execFile)(process.execPath, [process.env.AGENT_WORKBENCH_BROWSER_CHECK, JSON.stringify({ base, token, ids, statePath, stack: graph.stacks[0].id, backendId: "claude" })], { timeout: 90000 });
    console.log(checked.stdout.trim());
  }
  console.log("Claude handoff smoke passed: exact reviewed payload, no pre-approval startup, native inbox activation/reuse, preserved composer draft, duplicate-click protection, Review/Auto/Done, provider isolation, bounded UTF-8 history, private-record filtering, held/refused messages, late confirmation, restart without replay, endpoint checks and JSON/SQLite cleanup.");
} finally {
  socket?.close();
  if (server) {
    try { const data = JSON.parse(await readFile(storePath, "utf8")); for (const task of data.tasks) if (task.backendId === "claude") await server.app.inject({ method: "POST", url: `/api/sessions/${task.id}/cancel?token=${token}` }); } catch {}
    await delay(200); await server.app.close();
  }
  for (const key of keys) { if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key]; }
  await rm(root, { recursive: true, force: true });
}
