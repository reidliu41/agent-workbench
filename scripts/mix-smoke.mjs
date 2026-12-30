import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { createWorkbenchServer } from "../apps/server/src/index.ts";
import { createWorkbenchStore } from "@agent-workbench/core";
import { defaultMixSettings } from "@agent-workbench/protocol";
import Database from "better-sqlite3";
import { mentions } from "../packages/core/src/mix/mixRouting.ts";
import { MixStore } from "../packages/core/src/mix/mixStore.ts";
import { mixEnvironment, mixProxyKeys } from "../packages/core/src/mix/mixNetwork.ts";

const root = await mkdtemp(join(tmpdir(), "aw-mix-"));
const project = join(root, "test project"), log = join(root, "calls.jsonl"), control = join(root, "control.json"), storePath = join(root, "store.json");
const mixProxy = { https_proxy: "http://mix-fixture.invalid:8888", NO_PROXY: "test.invalid" };
const opts = { host: "127.0.0.1", port: 0, token: "mix-fixture", storePath, worktreeRoot: join(root, "worktrees"), mixProxy };
const backendId = "brainstorm-mix";
let server, base;
const sockets = [];
const calls = async () => (await readFile(log, "utf8")).split("\n").filter(Boolean).map(JSON.parse);
const config = data => writeFile(control, JSON.stringify(data));
async function start() {
  server = await createWorkbenchServer(opts);
  base = "http://127.0.0.1:" + server.app.server.address().port;
}
async function api(path, body, status = 200, method = body ? "POST" : "GET") {
  const response = await fetch(base + path + (path.includes("?") ? "&" : "?") + "token=" + opts.token,
    { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result).slice(0, 600));
  return result;
}
const waitFor = async (fn, label) => {
  for (let i = 0; i < 300; i++) { const result = await fn(); if (result) return result; await delay(25); }
  throw new Error("Timeout: " + label);
};
async function watch(id) {
  const ws = new WebSocket(base.replace("http:", "ws:") + "/ws/mix/" + id + "?token=" + opts.token);
  sockets.push(ws);
  const frames = [];
  ws.on("message", raw => frames.push(JSON.parse(raw)));
  await waitFor(() => frames[0]?.type === "snapshot", "snapshot");
  return frames;
}
try {
  for (const key of mixProxyKeys) delete process.env[key];
  assert.throws(() => mixEnvironment("proxy", { NO_PROXY: "localhost" }), /No proxy/);
  assert.equal(mixEnvironment().https_proxy, undefined);
  process.env.HTTPS_PROXY = "http://other.invalid:9999";
  assert.equal(mixEnvironment("auto", mixProxy).HTTPS_PROXY, mixProxy.https_proxy);
  assert.equal(mixEnvironment("direct", mixProxy).HTTPS_PROXY, undefined);
  assert.equal(process.env.HTTPS_PROXY, "http://other.invalid:9999");
  for (const key of Object.keys(process.env)) if (/^(?:OPENAI|CODEX|CLAUDE|ANTHROPIC)_/.test(key)) delete process.env[key];
  Object.assign(process.env, { HOME: root, CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"),
    ANTHROPIC_AUTH_TOKEN: "fixture-only", OPENAI_BASE_URL: "https://custom.invalid", AGENT_WORKBENCH_TOKEN: opts.token,
    CODEX_CLI_COMMAND: join(root, "fake-codex.mjs"), CLAUDE_CODE_COMMAND: join(root, "fake-claude.mjs"),
    OPENCODE_DB: join(root, "empty.db"), OPENCODE_CLI_COMMAND: join(root, "no-opencode"), AW_MIX_TEST_LOG: log, AW_MIX_TEST_CONTROL: control });
  const fixture = await readFile(new URL("./fixtures/mix-cli.mjs", import.meta.url));
  for (const path of [process.env.CODEX_CLI_COMMAND, process.env.CLAUDE_CODE_COMMAND]) await writeFile(path, fixture, { mode: 0o755 });
  await mkdir(project); await writeFile(log, ""); await config({});
  await mkdir(process.env.CLAUDE_CONFIG_DIR);
  const settingsPath = join(process.env.CLAUDE_CONFIG_DIR, "settings.json");
  const localSettings = JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:11434", ANTHROPIC_MODEL: "local-test" } });
  await writeFile(settingsPath, localSettings);
  const store = createWorkbenchStore(storePath);
  await store.init();
  const time = new Date().toISOString();
  const large = new MixStore(join(root, "history.sqlite"));
  try {
    large.create({ id: "large" }, time, Array.from({ length: 5000 }, (_, n) => ({
      type: "user.message", timestamp: time, text: String(n) + "a".repeat(1000),
    })));
    const started = performance.now();
    for (let i = 0; i < 20; i++) {
      assert.equal(large.catalog().get("large").count, 5000);
      const page = large.page("large");
      assert.equal(page.messages.length, 40);
      assert.equal(page.messages[0].seq, 4961);
      assert.equal(page.more, true);
    }
    console.log("Mix history: 5,000 messages, 20 catalog and page reads in %sms", (performance.now() - started).toFixed(1));
  } finally { large.close(); }
  await store.upsertProject({ id: "project", name: "Sample", path: project, createdAt: time, updatedAt: time });
  await store.upsertTask({ id: "legacy", backendId, title: "Previous discussion", projectId: "project", status: "created", prompt: "", createdAt: time, updatedAt: time });
  for (let n = 1; n <= 90; n++) await store.appendEvent("legacy", { taskId: "legacy", type: "user.message", timestamp: time, text: "Message " + n });
  await store.appendEvent("legacy", { taskId: "legacy", type: "brainstorm.agent.response", participant: { label: "Previous member" }, timestamp: time, content: "Archived response" });
  await start();
  await assert.rejects(stat(storePath + ".mix.sqlite"), "no Mix storage on startup");
  const legacy = await api("/api/mix/legacy");
  assert.equal(legacy.page.messages.length, 40); assert.equal(legacy.page.messages.at(-1).text, "Archived response");
  const earlier = await api("/api/mix/legacy?before=" + legacy.page.messages[0].seq);
  assert.equal(earlier.messages.at(-1).text, "Message 51");
  assert.equal((await api("/api/mix/legacy")).page.messages[0].seq, legacy.page.messages[0].seq);
  assert.equal((await stat(storePath + ".mix.sqlite")).mode & 0o077, 0);
  const previous = await api("/api/sessions", { backendId, projectId: "project", brainstormTopic: "Saved topic", brainstormParticipants: ["codex"] });
  const imported = await api("/api/mix/" + previous.id);
  assert.equal(imported.page.messages[0].text, "Saved topic");
  const patchSession = body => api("/api/sessions/" + previous.id, body, 200, "PATCH");
  const savedNote = await patchSession({ notes: "Meeting notes" });
  assert.ok(Number.isFinite(Date.parse(savedNote.notesUpdatedAt)));
  assert.equal((await patchSession({ title: "Renamed" })).notesUpdatedAt, savedNote.notesUpdatedAt);
  assert.equal((await patchSession({ notes: "Meeting notes" })).notesUpdatedAt, savedNote.notesUpdatedAt);
  assert.deepEqual(imported.state.members.map(member => member.backend), ["codex"]);
  await api("/api/native-sessions/brainstorm-mix/" + previous.id, { confirmedSessionId: previous.id }, 200, "DELETE");
  const create = (mix, status) => api("/api/native-sessions/open", { backendId, cwd: project, title: "Test discussion", mix }, status);
  const settings = defaultMixSettings();
  assert.equal((await fetch(base + "/api/mix/defaults")).status, 401);
  assert.deepEqual(await api("/api/mix/defaults"), {});
  assert.equal((await fetch(base + "/api/mix/member-options")).status, 401);
  assert.deepEqual(await api("/api/mix/member-options"), { defaults: {}, codexModels: [] });
  await mkdir(process.env.CODEX_HOME, { recursive: true });
  await writeFile(join(process.env.CODEX_HOME, "models_cache.json"), JSON.stringify({ models: [
    { slug: "example-mini", visibility: "list", description: "DO_NOT_SHARE" },
    { slug: "example-full", visibility: "list" }, { slug: "hidden", visibility: "hide" },
    { slug: "--bad", visibility: "list" }, { slug: "example-mini", visibility: "list" },
  ] }));
  assert.deepEqual(await api("/api/mix/member-options"), { defaults: {}, codexModels: ["example-mini", "example-full"] });
  await create({ ...settings, members: [{...settings.members[0], saveDefault: "false"}] }, 400);
  await create({ ...settings, members: ["First", "Second"].map(name => ({...settings.members[1], name, saveDefault: true})) }, 400);
  await create({ ...settings, members: [{ ...settings.members[0], network: "invalid" }] }, 400);
  await create({ ...settings, members: [{ ...settings.members[1], codexModel: "example-mini" }] }, 400);
  for (const invalid of [false, 123, "https://fixture.invalid", "--help", "test\nmodel"]) {
    await create({ ...settings, members: [{ ...settings.members[0], codexModel: invalid }] }, 400);
  }
  settings.members[0].network = "proxy";
  settings.members[1].network = "direct";
  await create({ ...settings, members: [] }, 400);
  await create({ ...settings, members: [settings.members[0], settings.members[0]] }, 400);
  await create({ ...settings, members: [{ ...settings.members[0], id: "spoof" }] }, 400);
  await create({ ...settings, maxReplies: 100 }, 400);
  const room = await create({ ...settings, maxReplies: 2 });
  const url = "/api/mix/" + room.id;
  const get = () => api(url), send = (text, status) => api(url, { type: "message", text }, status);
  const idle = () => waitFor(async () => { const r = await get(); return !r.state.running && r; }, "reply");
  assert.equal((await fetch(base + url)).status, 401);
  const watchOne = await watch(room.id), watchTwo = await watch(room.id), other = await watch("legacy");
  const { members } = (await get()).state;
  assert.equal((await calls()).length, 0);
  assert.deepEqual(mentions("hi @Claude @Claude, @Codex", members), members.map(m => m.id));
  assert.deepEqual(mentions("请问@Claude你怎么看？", members), [members[1].id]);
  assert.deepEqual(mentions("**@Codex** 看看这个例子\n```\n@Claude\n```", members), [members[0].id]);
  assert.deepEqual(mentions("a@example.org\n> @Codex\n`@Codex`\n@Claude", members), [members[1].id]);
  await send("@missing hi", 400);
  await send("Question for @", 400);
  const activity = new WebSocket(base.replace("http:", "ws:") + "/ws?activity=1&token=" + opts.token);
  sockets.push(activity);
  const feed = [];
  activity.on("message", raw => feed.push(...(JSON.parse(raw).center?.entries ?? [])));
  await new Promise(resolve => activity.once("open", resolve));
  activity.send(JSON.stringify({type:"subscribe.activity", backendId:"brainstorm-mix", center:"open"}));
  await send("Review this change.");
  let snapshot = await idle();
  await waitFor(() => feed.some(entry => entry.state === "finished"), "Mix activity");
  assert.deepEqual(feed.filter(entry => entry.sessionId === room.id).map(entry => entry.state), ["working", "finished"]);
  assert.ok(feed.every(entry => entry.backendId === backendId && entry.title === "Test discussion"));
  activity.close();
  let events = await calls();
  assert.deepEqual(events.map(e => e.cli), ["codex", "claude"]);
  assert.equal(events[0].codexModel, undefined);
  assert.equal((await fetch(base + url + "/status")).status, 401);
  const claudeStatus = { [members[1].id]: { model: "native-claude" } };
  assert.deepEqual(await api(url + "/status"), claudeStatus);
  const db = new Database(join(process.env.CODEX_HOME, "state_5.sqlite"));
  try {
    db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, model TEXT, reasoning_effort TEXT)");
    const insert = db.prepare("INSERT INTO threads VALUES (?, ?, ?)");
    insert.run(events[0].session, "example-first", "high");
    insert.run("unrelated", "not-this-room", "medium");
  } finally { db.close(); }
  assert.deepEqual(await api(url + "/status"), { ...claudeStatus, [members[0].id]: { model: "example-first", effort: "high" } });
  assert.deepEqual(events.map(e => e.proxied), [true, false]);
  assert.ok(events.every(e => !e.prompt.includes("mix-fixture.invalid")));
  assert.equal(events[0].cwd, project);
  assert.ok(events[1].prompt.includes("empty input first"), "second speaker sees first reply");
  assert.equal(snapshot.page.messages.length, 3);
  assert.equal(snapshot.state.failures.length, 0);
  for (const frames of [watchOne, watchTwo]) {
    assert.ok(frames.some(frame => frame.type === "partial"));
    assert.ok(frames.some(frame => frame.state?.startedAt > 0 && frame.state.phase === "starting"));
    for (const phase of ["waiting", "retrying", "working"]) assert.ok(frames.some(frame => frame.type === "phase" && frame.phase === phase));
    assert.doesNotMatch(JSON.stringify(frames), /FAKE_DIAGNOSTIC|NOT_A_CHAT_MESSAGE|mix-fixture\.invalid/);
  }
  assert.equal(other.length, 1, "other rooms do not receive this room's content");
  await send("@codex respond"); await idle();
  events = await calls(); assert.equal(events.length, 3);
  assert.equal(events[2].session, events[0].session); assert.ok(events[2].resume);
  await config({ codex: "Please check @Claude", claude: "One more point @Codex", delay: 10 });
  await send("@Codex discuss"); snapshot = await idle();
  assert.match(snapshot.state.paused, /limit/); assert.equal((await calls()).length, 6);
  await config({}); await api(url, { type: "continue" }); await idle();
  assert.equal((await calls()).length, 7);
  await config({ delay: 400 }); await send("Check the next case.");
  await api(url, { type: "pause" }); await send("@Claude Please focus on tests.");
  snapshot = await idle(); assert.ok(snapshot.state.paused); assert.equal(snapshot.state.pending.length, 2);
  await api(url, { type: "settings", settings, revision: 0 }, 400);
  await config({ delay: 10 }); await api(url, { type: "continue" }); await idle();
  events = await calls(); assert.equal(events.length, 10); assert.match(events[8].prompt, /focus on tests/);
  const job = { id: "", assignee: members[1].id, title: "Review edge cases", source: snapshot.page.messages[0].seq, status: "todo" };
  await api(url, { type: "job", job, revision: 0 }); snapshot = await idle();
  assert.match((await calls()).at(-1).prompt, /assigned discussion task/);
  await api(url, { type: "job", job: { ...snapshot.state.jobs[0], status: "done" }, revision: 1 });
  assert.equal((await calls()).length, 11);
  await api(url, { type: "settings", settings: { ...settings, members: [members[0]] }, revision: 2 }, 400);
  await api(url, { type: "removeJob", id: snapshot.state.jobs[0].id, revision: 2 });
  await api(url, { type: "settings", settings, revision: 1 }, 400);
  await api(url, { type: "settings", revision: 3, settings: { ...settings, allowReplies: false, members: [...members, { id: "", backend: "codex", name: "Tester", role: "Review" }] } });
  await config({ codex: "@Claude check this" }); await send("@Tester hello"); await idle();
  events = await calls(); assert.equal(events.length, 12); assert.notEqual(events.at(-1).session, events[0].session);
  assert.equal(await readFile(settingsPath, "utf8"), localSettings);
  const claudeTurns = events.filter(event => event.cli === "claude");
  assert.ok(claudeTurns.length > 1 && claudeTurns.slice(1).every(turn => turn.resume && turn.session === claudeTurns[0].session));
  assert.doesNotMatch(JSON.stringify(snapshot), /custom\.invalid|fixture-only|127\.0\.0\.1:11434/);
  await config({ incomplete: true }); await send("@Codex missing finish"); snapshot = await idle();
  assert.equal(snapshot.page.messages.at(-1).kind, "error");
  await config({ delay: 10000 }); await send("Do not finish.");
  await waitFor(async () => (await calls()).length === 14, "long turn");
  const pid = (await calls()).at(-1).pid;
  await api(url, { type: "stop" });
  await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, "terminate CLI");
  assert.equal((await get()).page.messages.at(-1).kind, "notice");
  await send("@Codex Interrupted topic");
  await waitFor(async () => (await calls()).length === 15, "restart turn");
  for (const ws of sockets) ws.close();
  await server.app.close();
  await start(); snapshot = await get();
  assert.match(snapshot.state.paused, /Interrupted/); assert.equal((await calls()).length, 15);
  await config({}); await api(url, { type: "continue" }); await idle();
  assert.equal((await calls()).at(-1).session, events[0].session);
  assert.deepEqual(snapshot.state.members.map(m => m.network), ["proxy", "direct", "auto"]);
  const reversed = snapshot.state.members.map((m, index) => ({ ...m, network: index ? "proxy" : "direct" }));
  await api(url, { type: "settings", revision: snapshot.state.revision, settings: { ...settings, members: reversed } });
  await send("@Codex @Claude @Tester change network"); await idle();
  const changed = (await calls()).slice(-3);
  assert.deepEqual(changed.map(e => e.proxied), [false, true, true]);
  assert.deepEqual(changed.map(e => e.session), [events[0].session, events[1].session, events[11].session]);
  process.env.AGENT_WORKBENCH_MIX_TIMEOUT_MS = "1000";
  await config({ codexDelay: 3000, delay: 10 });
  await send("@Codex @Claude timeout"); snapshot = await idle();
  assert.match(snapshot.page.messages.at(-2).text, /timed out after 1s/);
  assert.equal(snapshot.page.messages.at(-1).kind, "agent");
  assert.equal(snapshot.page.messages.at(-1).author, "Claude");
  delete process.env.AGENT_WORKBENCH_MIX_TIMEOUT_MS;
  await config({ unauthorized: true, delay: 10 });
  await send("@Claude @Tester check authentication"); snapshot = await idle();
  assert.match(snapshot.page.messages.at(-2).text, /HTTP 401/);
  assert.doesNotMatch(snapshot.page.messages.at(-2).text, /FAKE_DIAGNOSTIC/);
  assert.equal(snapshot.page.messages.at(-1).author, "Tester");
  const changeNetwork = async (network, saveDefault = false) => {
    const members = snapshot.state.members.map(m => m.backend === "claude" ? { ...m, network, saveDefault } : m);
    await api(url, { type: "settings", revision: snapshot.state.revision, settings: { ...settings, members } });
    snapshot = await get();
  };
  await config({});
  await changeNetwork("direct", true);
  assert.deepEqual(snapshot.state.failures, [members[0].id], "only clear the member whose connection changed");
  assert.equal(snapshot.state.members[1].saveDefault, undefined);
  const savedDefaults = { claude: { network: "direct" } };
  const legacyDb = new Database(storePath + ".mix.sqlite");
  try {
    legacyDb.prepare("UPDATE member_defaults SET model = ? WHERE backend = 'claude'").run("obsolete:7b");
    legacyDb.prepare("UPDATE rooms SET state = json_set(state, '$.members[1].ollamaModel', ?) WHERE id = ?").run("obsolete:7b", room.id);
  } finally { legacyDb.close(); }
  assert.equal((await get()).state.members[1].ollamaModel, undefined);
  assert.deepEqual(await api("/api/mix/defaults"), savedDefaults);
  await send("@Claude retry with native settings"); snapshot = await idle();
  assert.equal(snapshot.page.messages.at(-1).kind, "agent");
  assert.equal((await calls()).at(-1).proxied, false);
  const localId = (await calls()).at(-1).session;
  const linked = await api("/api/native-sessions/launch-options?backendId=claude&sessionId=" + localId);
  assert.equal(linked.fromMix, true);
  assert.deepEqual(linked.launch, { network: "direct" });
  assert.deepEqual((await api("/api/native-sessions/launch-options?backendId=claude")).launch, { network: "auto" });
  assert.equal((await api("/api/native-sessions/launch-options?backendId=codex&sessionId=" + localId)).fromMix, undefined);
  await changeNetwork("proxy");
  assert.equal(snapshot.state.members[1].ollamaModel, undefined);
  assert.deepEqual(await api("/api/mix/defaults"), savedDefaults, "changing one member must not overwrite the saved default");
  await send("@Claude check CLI settings"); snapshot = await idle();
  assert.equal(snapshot.page.messages.at(-1).kind, "agent");
  assert.equal((await calls()).at(-1).proxied, true);
  assert.equal((await calls()).at(-1).session, events[1].session);
  for (const codexModel of ["example-mini", "custom-model", ""]) {
    const updated = snapshot.state.members.map(m => m.id === members[0].id ? { ...m, codexModel } : m);
    await api(url, { type: "settings", revision: snapshot.state.revision, settings: { ...settings, members: updated } });
    assert.equal((await api(url + "/status"))[members[0].id].model, "example-first", "status reports the last CLI model, not a new choice");
    await send("@Codex resume"); snapshot = await idle();
    const call = (await calls()).at(-1);
    assert.ok(call.resume);
    assert.equal(call.session, events[0].session);
    assert.equal(call.codexModel, codexModel || undefined);
  }
  assert.equal(await readFile(settingsPath, "utf8"), localSettings);
  await api("/api/native-sessions/customization", { backendId, sessionId: room.id, name: "Renamed" }, 200, "PATCH");
  assert.equal((await api("/api/native-sessions?backendId=" + backendId)).sessions[0].displayName, "Renamed");
  await api("/api/native-sessions/brainstorm-mix/" + room.id, { confirmedSessionId: "wrong" }, 400, "DELETE");
  await api("/api/native-sessions/brainstorm-mix/" + room.id, { confirmedSessionId: room.id }, 200, "DELETE");
  await api(url, undefined, 404);
  await server.app.close();
  await start();
  assert.deepEqual(await api("/api/mix/defaults"), savedDefaults, "deleting the original room and restarting keeps defaults");
  const second = await create(defaultMixSettings());
  const secondUrl = "/api/mix/" + second.id;
  const nextState = (await api(secondUrl)).state;
  assert.equal(nextState.members[1].network, "direct");
  assert.equal(nextState.members[1].ollamaModel, undefined);
  assert.equal(nextState.members[1].role, "");
  assert.notEqual(nextState.members[1].id, members[1].id);
  const reset = await create({ ...settings, members: [{ ...settings.members[1], network: "auto", saveDefault: true }] });
  assert.deepEqual(await api("/api/mix/defaults"), { claude: { network: "auto" } });
  assert.deepEqual((await api(secondUrl)).state.members, nextState.members);
  for (const group of [second, reset]) {
    await api("/api/native-sessions/brainstorm-mix/" + group.id, { confirmedSessionId: group.id }, 200, "DELETE");
  }
  assert.equal((await api("/api/mix/legacy")).page.messages.length, 40);
  assert.doesNotMatch(await readFile(storePath, "utf8"), /Interrupted topic|Review edge cases/);
  console.log("Mix routing, isolation, guardrails, native resume, tasks, streaming, pause, stop, restart, history and deletion passed.");
  if (process.env.AGENT_WORKBENCH_BROWSER_CHECK) {
    const { checkMix } = await import("./mix-browser-check.mjs");
    await checkMix({ base, token: opts.token, project, calls });
  }
} finally {
  for (const ws of sockets) ws.close();
  await server?.app.close();
  await rm(root, { recursive: true, force: true });
}
