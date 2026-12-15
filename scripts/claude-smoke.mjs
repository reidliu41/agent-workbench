import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, appendFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import { createWorkbenchServer } from "../apps/server/src/index.ts";
import { listClaudeSessions, listClaudeSessionQuestions, findClaudeSession } from "../packages/core/src/integrations/claudeSessions.ts";
const root = await mkdtemp(join(tmpdir(), "aw-claude-smoke-"));
const home = join(root, "claude-home"), project = join(root, "original project"), second = join(root, "second.project");
const logPath = join(root, "claude-events.jsonl");
const original = Object.fromEntries(["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_COMMAND", "AGENT_WORKBENCH_TEST_CLAUDE_LOG", "AGENT_WORKBENCH_TEST_SKILLS_HOME"].map((key) => [key, process.env[key]]));
const id = (n) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const pathFor = (cwd, n) => join(home, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${id(n)}.jsonl`);
let server, socket;
const sockets = [];
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(check, label) { for (let i = 0; i < 100; i++) { if (await check()) return; await delay(40); } throw new Error(`Timed out: ${label}`); }
try {
  await mkdir(project); await mkdir(second);
  process.env.AGENT_WORKBENCH_TEST_SKILLS_HOME = join(root, "skills-home");
  await mkdir(process.env.AGENT_WORKBENCH_TEST_SKILLS_HOME);
  const command = join(root, "fake claude");
  await writeFile(command, await readFile(new URL("./fixtures/claude-cli.mjs", import.meta.url)), { mode: 0o755 });
  process.env.CLAUDE_CONFIG_DIR = home; process.env.CLAUDE_CODE_COMMAND = command; process.env.AGENT_WORKBENCH_TEST_CLAUDE_LOG = logPath;
  await writeFile(logPath, "");
  const record = (n, text, cwd = project) => ({ type: "user", sessionId: id(n), uuid: `question-${n}`, cwd, timestamp: new Date().toISOString(), message: { role: "user", content: text } });
  for (const [n, cwd] of [[1, project], [2, second], [3, project]]) {
    await mkdir(join(pathFor(cwd, n), ".."), { recursive: true });
    const entries = [record(n, `Sample question ${n}`, cwd)];
    if (n === 3) entries[0].sessionId = id(1); // A fork retains ancestor record IDs.
    if (n === 1) entries.push({ type: "custom-title", sessionId: id(n), customTitle: "Native Claude title" }, { type: "api-request-route", credential: "DO_NOT_EXPOSE_PRIVATE_CREDENTIAL" });
    await writeFile(pathFor(cwd, n), entries.map(JSON.stringify).join("\n") + "\n");
  }
  await mkdir(join(pathFor(project, 1).slice(0, -6), "subagents"), { recursive: true });
  await writeFile(join(pathFor(project, 1).slice(0, -6), "subagents", "agent-sample.jsonl"), JSON.stringify(record(1, "Hidden subagent")) + "\n");
  const first = await listClaudeSessions(true);
  assert.equal(first.length, 3); assert.equal(first.find((s) => s.id === id(1)).displayName, "Native Claude title");
  assert.equal(first.find((s) => s.id === id(3)).firstUserMessage, "Sample question 3");
  const partial = JSON.stringify({ ...record(1, "A multiline question\n第二行"), uuid: "question-more" });
  await appendFile(pathFor(project, 1), partial.slice(0, -4));
  assert.equal((await listClaudeSessionQuestions(id(1))).length, 1);
  await appendFile(pathFor(project, 1), partial.slice(-4) + "\n");
  const questions = await listClaudeSessionQuestions(id(1));
  assert.equal(questions.length, 2); assert.equal(questions[1].text, "A multiline question\n第二行");
  await appendFile(pathFor(project, 1), JSON.stringify({ ...record(1, [{ type: "tool_result", content: "Ignore result" }]), uuid: "tool-result" }) + "\n");
  assert.equal((await listClaudeSessionQuestions(id(1))).length, 2);
  await assert.rejects(findClaudeSession("../outside"), /Invalid/);
  const before = await readFile(pathFor(project, 1), "utf8");
  const legacyLaunch = { network: "auto", model: "obsolete:7b" };
  await writeFile(join(root, "store.json"), JSON.stringify({
    launchDefaults: { claude: legacyLaunch },
    sessionCustomizations: { claude: { [id(1)]: { launch: legacyLaunch } } },
  }));
  server = await createWorkbenchServer({ host: "127.0.0.1", port: 0, token: "claude-test-token", storePath: join(root, "store.json"), worktreeRoot: join(root, "worktrees"), mixProxy: { https_proxy: "http://proxy.invalid:1234" } });
  const address = `http://127.0.0.1:${server.app.server.address().port}`;
  const api = async (path, body, method = body ? "POST" : "GET") => {
    const response = await fetch(`${address}${path}${path.includes("?") ? "&" : "?"}token=claude-test-token`, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  };
  const catalog = await api("/api/native-sessions?backendId=claude");
  for (const suffix of ["", "&sessionId=" + id(1)]) {
    const options = await api("/api/native-sessions/launch-options?backendId=claude" + suffix);
    assert.deepEqual(options.launch, { network: "auto" }, "ignore old Claude model overrides");
  }
  assert.equal(catalog.sessions.length, 3, "discover native sessions without registering projects or starting Claude");
  assert.equal(JSON.stringify(catalog).includes("DO_NOT_EXPOSE"), false);
  assert.equal(await readFile(logPath, "utf8"), "");
  const [task, same] = await Promise.all([1, 2].map(() => api("/api/native-sessions/open", { backendId: "claude", sessionId: id(1), cwd: second })));
  assert.equal(task.id, same.id); assert.equal(task.agentSessionId, id(1)); assert.equal(task.worktreePath, project); assert.equal(task.workspaceKind, "native");
  assert.equal((await api(`/api/sessions/${task.id}/questions`)).questions.length, 2);
  const events = async () => (await readFile(logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
  async function attach(task) {
    const ws = new WebSocket(`${address.replace("http", "ws")}/ws?token=claude-test-token`); sockets.push(ws);
    const view = { output: "", ws }; ws.on("message", (raw) => { const m = JSON.parse(raw); if (m.type === "terminal.output" && m.taskId === task.id) view.output += m.data; });
    await new Promise((r, j) => { ws.once("open", r); ws.once("error", j); });
    ws.send(JSON.stringify({ type: "terminal.open", taskId: task.id, cols: 100, rows: 30 }));
    await wait(() => view.output.includes(`CLAUDE SESSION ${task.agentSessionId}`), "Claude terminal"); return view;
  }
  const a = await attach(task), b = await attach(task);
  assert.equal((await events()).filter((e) => e.kind === "start").length, 1);
  assert.deepEqual((await events()).find((e) => e.kind === "start").args, ["--resume", id(1)]);
  assert.equal((await events()).find((e) => e.kind === "start").cwd, project);
  assert.equal(await readFile(pathFor(project, 1), "utf8"), before, "discovery and opening never rewrite native history");
  await api("/api/session-board", { backendId: "claude", sessionId: id(1), column: "doing" }, "PATCH");
  assert.deepEqual((await api("/api/session-board?backendId=claude")).doing, [id(1)]);
  await api("/api/native-sessions/customization", { backendId: "claude", sessionId: id(1), name: "Workbench alias", pinned: true }, "PATCH");
  assert.equal((await api("/api/native-sessions?backendId=claude")).sessions.find((s) => s.id === id(1)).displayName, "Workbench alias");
  assert.equal(await readFile(pathFor(project, 1), "utf8"), before);
  const created = await api("/api/native-sessions/open", { backendId: "claude", cwd: second });
  assert.equal(created.worktreePath, second); assert.equal(created.agentSessionResumeMode, "new");
  assert.ok((await api("/api/native-sessions?backendId=claude")).sessions.some((s) => s.id === created.agentSessionId));
  const c = await attach(created);
  const start = (await events()).find((e) => e.kind === "start" && e.id === created.agentSessionId);
  assert.deepEqual(start.args, ["--session-id", created.agentSessionId]);
  c.ws.send(JSON.stringify({ type: "terminal.input", taskId: created.id, data: "New sample question\r" }));
  await wait(() => c.output.includes("CLAUDE_REPLY New sample question"), "new question reply");
  const imported = await api("/api/native-sessions/open", { backendId: "claude", sessionId: created.agentSessionId });
  assert.equal(imported.id, created.id); assert.equal(imported.agentSessionResumeMode, "resume");
  if (process.env.AGENT_WORKBENCH_BROWSER_CHECK) {
    await promisify(execFile)(process.execPath, [process.env.AGENT_WORKBENCH_BROWSER_CHECK, JSON.stringify({ base: address, token: "claude-test-token", home, project, second, logPath, task, created })], { timeout: 90_000 });
    console.log("Claude browser checks passed");
  }
  const wrong = await fetch(`${address}/api/native-sessions/claude/${id(2)}?token=claude-test-token`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirmedSessionId: id(3) }) });
  assert.equal(wrong.status, 400); await stat(pathFor(second, 2));
  const removed = await api(`/api/native-sessions/claude/${id(1)}`, { confirmedSessionId: id(1) }, "DELETE");
  assert.ok(removed.deletedTaskIds.includes(task.id)); await assert.rejects(stat(pathFor(project, 1)), { code: "ENOENT" });
  await stat(project); await stat(pathFor(second, 2));
  assert.equal((await api("/api/session-board?backendId=claude")).doing.includes(id(1)), false);
  assert.equal((await api("/api/native-sessions?backendId=claude&refresh=1")).sessions.some((s) => s.id === id(1)), false);
  const pending = await api("/api/native-sessions/open", { backendId: "claude", cwd: project });
  await api(`/api/native-sessions/claude/${pending.agentSessionId}`, { confirmedSessionId: pending.agentSessionId }, "DELETE");
  const launch = { network: "direct" };
  const custom = await api("/api/native-sessions/open", { backendId: "claude", cwd: project, launch, saveDefault: true });
  await attach(custom);
  const customStart = (await events()).find(e => e.kind === "start" && e.id === custom.agentSessionId);
  assert.ok(!customStart.proxy);
  assert.deepEqual(customStart.args, ["--session-id", custom.agentSessionId]);
  const options = "/api/native-sessions/launch-options?backendId=";
  assert.deepEqual((await api(options + "claude")).launch, launch);
  assert.deepEqual((await api(options + "claude&sessionId=" + id(3))).launch, { network: "auto" });
  assert.deepEqual((await api(options + "codex")).launch, { network: "auto" });
  const patch = { backendId: "claude", sessionId: custom.agentSessionId };
  const renamed = await api("/api/native-sessions/customization", { ...patch, name: "Example" }, "PATCH");
  assert.deepEqual(renamed.launch, launch);
  await api("/api/native-sessions/customization", { ...patch, launch: { network: "proxy", model: "" } }, "PATCH");
  await attach(custom);
  assert.equal((await events()).filter(e => e.kind === "start" && e.id === custom.agentSessionId).length, 1);
  assert.deepEqual((await api(options + "claude")).launch, launch);
  assert.deepEqual((await api(options + "claude&sessionId=" + custom.agentSessionId)).launch, { network: "proxy" });
  for (const invalid of [null, {}, { network: "unknown" }, { ...launch, model: "example:7b" }, { ...launch, model: "--help" }, { ...launch, model: "https://example.invalid" }]) {
    const result = await server.app.inject({ method: "POST", url: "/api/native-sessions/open?token=claude-test-token",
      payload: { backendId: "claude", cwd: project, launch: invalid } });
    assert.equal(result.statusCode, 400);
  }
  console.log("Claude smoke passed: global discovery, incremental private metadata/questions, native titles, exact IDs/cwd, lazy attach, PTY sharing, durable new/resumed sessions, aliases, board isolation, confirmed deletion and preserved projects/history.");
} finally {
  if (server) {
    const response = await server.app.inject({ url: "/api/tasks?token=claude-test-token" });
    for (const task of response.json()) {
      sockets.find((ws) => ws.readyState === WebSocket.OPEN)?.send(JSON.stringify({ type: "shell.stop", taskId: task.id }));
      await server.app.inject({ method: "POST", url: `/api/sessions/${task.id}/cancel?token=claude-test-token` });
    }
    await delay(150);
  }
  for (const ws of sockets) ws.close();
  await server?.app.close();
  for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  await rm(root, { recursive: true, force: true });
}
