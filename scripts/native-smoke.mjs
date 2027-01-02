#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import net from "node:net";
import { WebSocket } from "ws";

const root = await mkdtemp(join(tmpdir(), "aw-native-smoke-"));
const project = join(root, "original project");
const statePath = join(root, "codex-state.json");
const storePath = join(root, "store.json");
const command = join(root, "fake codex");
const codexHome = join(root, "codex-home");
const daemonSocket = join(codexHome, "app-server-control", "app-server-control.sock");
await mkdir(dirname(daemonSocket), { recursive: true });
const daemon = net.createServer((socket) => socket.end());
const repository = dirname(dirname(fileURLToPath(import.meta.url)));
await mkdir(project);
await writeFile(command, await readFile(new URL("./fixtures/codex-cli.mjs", import.meta.url)), { mode: 0o755 });
const threads = Array.from({ length: 5 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  cwd: project, name: `Saved Codex ${index + 1}`, preview: `Prompt ${index + 1}`,
  createdAt: 1700000000 + index, updatedAt: 1700000100 + index,
  path: join(root, `thread-${index}.jsonl`),
}));
for (const thread of threads) await writeFile(thread.path, `${JSON.stringify({ type: "session_meta", payload: { id: thread.id, cwd: project } })}\n`);
await writeFile(statePath, JSON.stringify({ threads }));
const portServer = net.createServer();
await new Promise((resolve) => portServer.listen(0, "127.0.0.1", resolve));
const port = portServer.address().port;
await new Promise((resolve) => portServer.close(resolve));
const base = `http://127.0.0.1:${port}`;
const token = randomUUID();
const skillHome = join(root, "skills-home");
await mkdir(skillHome);
const server = spawn("npm", ["run", "serve", "--", "--host", "127.0.0.1", "--port", String(port)], {
  cwd: repository, detached: true,
  // Session image uploads are stored relative to HOME, independently of the test store.
  env: { ...process.env, HOME: root, AGENT_WORKBENCH_MIX_https_proxy: "http://proxy.invalid:1234", CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: join(root, "claude-home"), CODEX_CLI_COMMAND: command, AGENT_WORKBENCH_TEST_SKILLS_HOME: skillHome, AGENT_WORKBENCH_TEST_CODEX_STATE: statePath, AGENT_WORKBENCH_STORE_PATH: storePath, AGENT_WORKBENCH_TOKEN: token },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (chunk) => { logs += chunk; });
server.stderr.on("data", (chunk) => { logs += chunk; });
const sockets = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function request(path, body, method = body ? "POST" : "GET") {
  const response = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}token=${token}`, {
    method, headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
  return response.json();
}
async function events() {
  try { return (await readFile(`${statePath}.log`, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse); }
  catch { return []; }
}
async function waitFor(check, label) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error(`Timed out: ${label}`);
}
async function attach(task, channel = "terminal", cols = 100, rows = 30, expected = `SESSION ${task.agentSessionId}`, paneId, preserveSize) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
  sockets.push(socket);
  const state = { socket, output: "", status: undefined, terminal: undefined };
  socket.on("message", (data) => {
    const message = JSON.parse(data.toString());
    if (message.type === "error") throw new Error(message.error);
    if (message.taskId !== task.id) return;
    if (message.type === `${channel}.output`) state.output += message.data;
    if (message.type === `${channel}.status`) {
      state.status = message.terminal.status;
      state.terminal = message.terminal;
    }
  });
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  socket.send(JSON.stringify({ type: `${channel}.open`, taskId: task.id, cols, rows, paneId, preserveSize }));
  await waitFor(() => channel === "shell" ? state.status === "running" : state.output.includes(expected), `${channel} screen`);
  return state;
}

try {
  await waitFor(async () => { try { return (await fetch(`${base}/api/health`)).ok; } catch { return false; } }, `server startup ${logs}`);
  const listed = await request("/api/native-sessions?backendId=codex");
  const homeFolders = await request("/api/filesystem/directories");
  assert.equal(homeFolders.path, root, "new-session browsing must start in Home when no path is supplied");
  assert.ok(Array.isArray(homeFolders.entries));
  const missing = join(root, "missing", "new project");
  const open = "/api/native-sessions/open";
  const candidate = { backendId: "codex", cwd: missing, createCwd: true };
  assert.equal((await request(`/api/filesystem/directories?allowMissing=1&path=${encodeURIComponent(missing)}`)).missing, true);
  await assert.rejects(request(open, { backendId: "codex", cwd: missing }), /ENOENT/);
  for (const invalid of [{ sessionId: threads[0].id }, { taskId: "old" }, { createCwd: "true" }, { cwd: "relative" }]) {
    await assert.rejects(request(open, { ...candidate, ...invalid }), /Invalid session folder/);
  }
  await assert.rejects(stat(dirname(missing)), { code: "ENOENT" });
  const file = join(root, "plain-file");
  await writeFile(file, "keep");
  await assert.rejects(request(open, { ...candidate, cwd: file }), /Cannot create folder/);
  assert.equal(await readFile(file, "utf8"), "keep");
  assert.equal(listed.sessions.length, 5, "all session pages must load");
  assert.equal((await events()).filter((event) => event.kind === "tty.start").length, 0, "listing must not start any CLI");
  assert.equal((await request("/api/tasks")).length, 0, "listing must not import all sessions");
  const board = await request("/api/session-board?backendId=codex");
  assert.deepEqual(new Set(board.todo), new Set(threads.map((thread) => thread.id)), "all native sessions initially belong to To do");
  assert.deepEqual(board.doing, []);
  assert.deepEqual(board.done, []);
  const moved = await request("/api/session-board", { backendId: "codex", sessionId: threads[4].id, column: "doing" }, "PATCH");
  assert.deepEqual(moved.doing, [threads[4].id]);
  assert.equal((await request("/api/tasks")).length, 0, "moving an unbound card must not import its session");
  assert.equal((await events()).filter((event) => event.kind === "tty.start").length, 0, "board changes must not start a native CLI");
  assert.deepEqual((await request("/api/session-board?backendId=codex")).doing, moved.doing);
  assert.deepEqual(JSON.parse(await readFile(storePath, "utf8")).sessionBoards.codex.doing, moved.doing, "board moves must reach the session store");
  assert.deepEqual(await request("/api/session-board?backendId=claude"), { todo: [], doing: [], done: [] }, "boards are isolated by CLI");
  const invalidMove = await fetch(`${base}/api/session-board?token=${token}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ backendId: "codex", sessionId: threads[4].id, column: "invalid" }) });
  assert.equal(invalidMove.status, 400, "invalid columns must be rejected");
  const reordered = await request("/api/session-board", { backendId: "codex", sessionId: threads[4].id, column: "todo", beforeSessionId: threads[0].id }, "PATCH");
  assert.equal(reordered.todo[reordered.todo.indexOf(threads[0].id) - 1], threads[4].id, "card order within a column is saved");
  const nativeNamesBefore = (await events()).filter((event) => event.kind === "rpc" && event.method === "thread/name/set").length;
  const preferencePath = "/api/native-sessions/customization";
  await Promise.all([
    request(preferencePath, { backendId: "codex", sessionId: threads[4].id, name: "Workbench alias" }, "PATCH"),
    request(preferencePath, { backendId: "codex", sessionId: threads[4].id, icon: "red", pinned: true }, "PATCH"),
  ]);
  const customized = (await request("/api/native-sessions?backendId=codex&refresh=1")).sessions.find((session) => session.id === threads[4].id);
  assert.equal(customized.displayName, "Workbench alias");
  assert.equal(customized.originalDisplayName, threads[4].name);
  assert.deepEqual(customized.customization, { name: "Workbench alias", icon: "red", pinned: true }, "concurrent partial changes must merge");
  const preferenceStore = JSON.parse(await readFile(storePath, "utf8"));
  assert.deepEqual(preferenceStore.sessionCustomizations.codex[threads[4].id], customized.customization, "preferences must persist independently of task bindings");
  assert.equal(preferenceStore.sessionCustomizations.claude, undefined, "customizations are scoped to the provider");
  assert.equal((await request("/api/tasks")).length, 0, "customizing must not import any session");
  assert.equal((await events()).filter((event) => event.kind === "tty.start").length, 0, "customizing must not start a CLI");
  assert.equal(JSON.parse(await readFile(statePath, "utf8")).threads.find((thread) => thread.id === threads[4].id).name, threads[4].name, "native names must be untouched");
  assert.equal((await events()).filter((event) => event.kind === "rpc" && event.method === "thread/name/set").length, nativeNamesBefore, "a Workbench rename must never call the native rename RPC");
  const resetName = await request(preferencePath, { backendId: "codex", sessionId: threads[4].id, name: "" }, "PATCH");
  assert.deepEqual(resetName, { icon: "red", pinned: true });
  assert.equal((await request("/api/native-sessions?backendId=codex")).sessions.find((session) => session.id === threads[4].id).displayName, threads[4].name, "clearing the override restores the original name");
  for (const patch of [{ icon: "not-an-icon" }, { name: "a".repeat(201) }]) {
    const response = await fetch(`${base}${preferencePath}?token=${token}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ backendId: "codex", sessionId: threads[4].id, ...patch }) });
    assert.equal(response.status, 400, "invalid customization must be rejected");
  }
  assert.deepEqual(await request(preferencePath, { backendId: "codex", sessionId: threads[4].id, icon: "", pinned: false }, "PATCH"), {});
  const task = await request("/api/native-sessions/open", { backendId: "codex", sessionId: threads[0].id });
  assert.equal(task.agentSessionId, threads[0].id);
  assert.equal(task.worktreePath, project, "resume must keep the native working directory");
  assert.equal(task.workspaceKind, "native");
  assert.equal(task.worktreeBranch, undefined);
  assert.equal((await events()).filter((event) => event.kind === "tty.start").length, 0, "opening metadata must not start unselected terminals");
  assert.equal((await request("/api/native-sessions/open", { backendId: "codex", sessionId: threads[0].id })).id, task.id, "native session binding must be idempotent");
  const a = await attach(task);
  assert.ok(a.output.includes("NATIVE COLOR"));
  await waitFor(async () => (await events()).some((event) => event.kind === "tty.input" && /\x1b\[\d+;\d+R/.test(event.data)), "terminal query reply");
  assert.equal((await events()).filter((event) => event.kind === "tty.input" && /\x1b\[\d+;\d+R/.test(event.data)).length, 1, "terminal queries must be answered once");
  await waitFor(async () => (await events()).filter((event) => event.kind === "tty.input")
    .flatMap((event) => [...event.data.matchAll(/\x1b\[\??\d+;\d+\$y/g)]).length === 2, "Codex mode query replies");
  await waitFor(async () => (await events()).filter((event) => event.kind === "tty.input")
    .flatMap((event) => [...event.data.matchAll(/\x1b\](?:10|11);rgb:[\da-f/]+/g)]).length === 2, "native foreground/background color replies");
  const nativeStart = (await events()).find((event) => event.kind === "tty.start");
  assert.equal(nativeStart.args.includes("--no-alt-screen"), false, "do not disable native transcript disclosure");
  assert.equal(nativeStart.args.includes("--remote"), false, "without a daemon, keep Codex's normal startup behavior");
  assert.equal(nativeStart.args.includes("-c"), false, "a renderer override must not force a private backend during daemon startup");
  assert.equal(nativeStart.forceColor, "3", "Codex must receive truecolor support");
  const replies = (await events()).filter((event) => event.kind === "tty.input").map((event) => event.data).join("");
  assert.ok(replies.includes("\x1b]10;rgb:e7e7/e2e2/d7d7"), "native foreground must match the browser theme");
  assert.ok(replies.includes("\x1b]11;rgb:1010/1414/1515"), "native background must match the browser theme");
  a.socket.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data: "remember this screen\r" }));
  await waitFor(() => a.output.includes("remember this screen"), "native input echo");
  const b = await attach(task);
  assert.ok(b.output.includes("remember this screen"), "reattach must replay the current native screen");
  assert.equal((await events()).filter((event) => event.kind === "tty.start").length, 1, "mirrors must share one CLI process");
  await new Promise((resolve) => daemon.listen(daemonSocket, resolve));
  const other = await request("/api/native-sessions/open", { backendId: "codex", sessionId: threads[1].id });
  await attach(other);
  const sharedStart = (await events()).find((event) => event.kind === "tty.start" && event.id === threads[1].id);
  assert.equal(sharedStart.args[0], "--remote", "attach to the shared backend explicitly");
  const uiSocket = sharedStart.args[1].replace(/^unix:\/\//, "");
  assert.notEqual(uiSocket, daemonSocket, "native history uses the connection-scoped compatibility bridge");
  assert.ok((await stat(uiSocket)).isSocket());
  assert.equal((await stat(dirname(uiSocket))).mode & 0o077, 0, "the UI compatibility socket directory must be private");
  for (const setting of ["tui.fullscreen_transcript=true", "tui.collapse_turn_details=true", 'tui.alternate_screen="always"']) {
    assert.ok(sharedStart.args.includes(setting), `native transcript preference: ${setting}`);
  }
  assert.equal((await events()).filter((event) => event.kind === "tty.start").length, 2);
  await request(`/api/sessions/${task.id}`, { notes: "Keep native notes" }, "PATCH");
  assert.equal((await request("/api/native-sessions/open", { backendId: "codex", sessionId: threads[0].id })).notes, "Keep native notes");
  const options = await request("/api/native-sessions/launch-options?backendId=codex");
  assert.equal(options.proxyAvailable, true);
  assert.equal(JSON.stringify(options).includes("proxy.invalid"), false);
  const defaults = "/api/native-sessions/launch-options?backendId=codex";
  const choice = { model: "example-mini", effort: "adaptive" };
  await assert.rejects(request(open, { ...candidate, launch: { network: "auto", effort: 'high"\nother=true' } }), /Invalid session reasoning effort/);
  const created = await request(open, { ...candidate, launch: { network: "proxy", ...choice } });
  assert.deepEqual((await request(defaults)).launch, { network: "auto", ...choice }, "remember model and effort without saving the proxy");
  assert.deepEqual((await request(defaults + "&sessionId=" + threads[0].id)).launch, { network: "auto" }, "other sessions keep their settings");
  assert.equal(created.worktreePath, missing);
  assert.ok((await stat(missing)).isDirectory());
  assert.ok(created.agentSessionId);
  const unrelated = await attach(created);
  const launches = await events();
  const isolated = launches.find(e => e.kind === "tty.start" && e.id === created.agentSessionId);
  assert.equal(isolated.cwd, missing);
  assert.equal(isolated.args[0], "--no-daemon");
  assert.equal(isolated.args[isolated.args.indexOf("--model") + 1], "example-mini");
  assert.ok(isolated.args.includes('model_reasoning_effort="adaptive"'));
  assert.equal(isolated.proxy, true);
  assert.equal(launches.find(e => e.method === "thread/start").params.model, "example-mini");
  assert.equal(launches.find(e => e.method === "thread/start").params.config.model_reasoning_effort, choice.effort);
  assert.equal((await request("/api/native-sessions?backendId=codex&refresh=1")).sessions.length, 6);
  const shell = await attach(task, "shell", 70, 25);
  assert.equal(shell.terminal.cwd, project);
  shell.socket.send(JSON.stringify({ type: "shell.input", taskId: task.id, data: "node -p \"'SHELL_ACCESS=' + ('AGENT_WORKBENCH_TOKEN' in process.env ? 'present' : 'absent')\"\r" }));
  await waitFor(() => shell.output.includes("SHELL_ACCESS=absent"), "project shell must not inherit gateway credentials");
  shell.socket.send(JSON.stringify({ type: "shell.input", taskId: task.id, data: "export AW_NATIVE_SMOKE=kept; printf '\\nSHELL_DIRECTORY=%s\\n' \"$PWD\"\r" }));
  await waitFor(() => shell.output.includes(`SHELL_DIRECTORY=${project}`), "independent shell working directory");
  assert.equal(a.output.includes("SHELL_DIRECTORY"), false, "shell output must not appear in Codex");
  shell.socket.close();
  const restoredShell = await attach(task, "shell", 110, 35);
  assert.equal(restoredShell.terminal.cols, 110, "reattaching must apply the new shell width");
  assert.equal(restoredShell.terminal.rows, 35, "reattaching must apply the new shell height");
  restoredShell.socket.send(JSON.stringify({ type: "shell.input", taskId: task.id, data: "printf '\\nSHELL_RESTORED=%s\\n' \"$AW_NATIVE_SMOKE\"\r" }));
  await waitFor(() => restoredShell.output.includes("SHELL_RESTORED=kept"), "shell process survives detaching");
  const backgroundShell = await attach(task, "shell", 12, 3, undefined, "main", true);
  assert.deepEqual([backgroundShell.terminal.cols, backgroundShell.terminal.rows], [110, 35], "a background shell keeps the existing grid");
  const resizeShell = (state, cols, fitViewport) =>
    state.socket.send(JSON.stringify({ type: "shell.resize", taskId: task.id, cols, rows: 35, fitViewport }));
  resizeShell(restoredShell, 150, true);
  await waitFor(() => backgroundShell.terminal.cols === 150, "a focused Shell can widen the grid");
  resizeShell(backgroundShell, 90);
  const older = await attach(task, "shell", 90, 31);
  assert.equal(older.terminal.cols, 150, "a legacy resize or attach must not shrink the focused Shell");
  resizeShell(backgroundShell, 80, true);
  await waitFor(() => older.terminal.cols === 80, "a newly focused pane can take over and shrink the grid");
  older.socket.close();
  backgroundShell.socket.close();
  restoredShell.socket.close();
  await waitFor(() => backgroundShell.socket.readyState === WebSocket.CLOSED && restoredShell.socket.readyState === WebSocket.CLOSED, "release Shell sizing");
  const compactShell = await attach(task, "shell", 12, 3);
  assert.equal(compactShell.terminal.cols, 12, "a zoomed or narrow viewport must keep its actual column count");
  assert.equal(compactShell.terminal.rows, 3, "a zoomed or short viewport must not be expanded beyond its visible rows");
  compactShell.socket.close();
  assert.equal((await events()).filter((event) => event.kind === "tty.start").length, 3, "a project shell must not start another Codex");
  if (process.env.AGENT_WORKBENCH_BROWSER_CHECK) {
    await promisify(execFile)(process.execPath, [process.env.AGENT_WORKBENCH_BROWSER_CHECK, JSON.stringify({ base, token, statePath, project, storePath })], { timeout: 90_000 });
    console.log("browser checks passed");
  }
  await writeFile(threads[0].path, `${JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "第一条中文问题：请保留完整内容。" } })}\n`);
  const firstQuestions = await request(`/api/sessions/${task.id}/questions`);
  assert.equal(firstQuestions.questions.length, 1);
  const questionId = firstQuestions.questions[0].id;
  assert.equal(firstQuestions.questions[0].text, "第一条中文问题：请保留完整内容。");
  const secondQuestion = JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "第二条中文问题\n还有第二行。" } });
  await appendFile(threads[0].path, secondQuestion.slice(0, -3));
  assert.equal((await request(`/api/sessions/${task.id}/questions`)).questions.length, 1, "incomplete native records must wait for completion");
  await appendFile(threads[0].path, `${secondQuestion.slice(-3)}\n`);
  const updatedQuestions = (await request(`/api/sessions/${task.id}/questions`)).questions;
  assert.equal(updatedQuestions.length, 2, "new native questions must appear incrementally");
  assert.equal(updatedQuestions[0].id, questionId, "question IDs must survive incremental reads");
  assert.equal(updatedQuestions[1].text, "第二条中文问题\n还有第二行。");
  await appendFile(threads[0].path, JSON.stringify({ type: "event_msg", payload: { type: "task_complete", last_agent_message: "Private test reply\n中文" } }) + "\n");
  const indexed = await request(`/api/sessions/${task.id}/questions`);
  assert.equal(indexed.questions[0].replySize, undefined);
  assert.deepEqual(indexed.questions[1].replySize, { lines: 2, cells: 22 });
  assert.ok(!JSON.stringify(indexed).includes("Private test reply"), "scroll estimates must never return reply text");
  const readLines = id => request(`/api/sessions/${task.id}/answer-lines?ids=${encodeURIComponent(id)}`);
  const answered = indexed.questions[1].id;
  const keys = await readLines(answered);
  assert.equal(keys[answered].length, 2);
  assert.ok(keys[answered].every(Number.isSafeInteger), "answer lines contain only numeric comparison keys");
  assert.deepEqual(await readLines(questionId), {}, "no answer for pending turns");
  assert.deepEqual(await readLines("unrelated:0"), {}, "an unknown question never selects a file offset");
  const modern = { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "Another question" }] } };
  for (const payload of [modern, { type: "user_message", message: "Another question" }, { type: "task_complete", last_agent_message: "Another answer" }])
    await appendFile(threads[0].path, JSON.stringify({ type: "event_msg", payload }) + "\n");
  const mixed = (await request(`/api/sessions/${task.id}/questions`)).questions;
  assert.equal(mixed.length, 3, "classic and current events for one prompt must not create two questions");
  assert.equal(mixed[2].replySize.lines, 1);
  await writeFile(threads[0].path, `${JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "重写" } })}\n`);
  assert.equal((await request(`/api/sessions/${task.id}/questions`)).questions[0].text, "重写", "truncated session history must reset the index");
  assert.deepEqual(await readLines(answered), {}, "truncation also invalidates old answer locations");
  a.socket.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data: "AW_HISTORY\r" }));
  await waitFor(() => a.output.includes("HISTORY_299"), "long colored native history");
  const restoredHistory = await attach(task, "terminal", 100, 30, "HISTORY_299");
  assert.ok(restoredHistory.output.includes("HISTORY_000") && restoredHistory.output.includes("HISTORY_299"), "reattaching must retain history beyond the visible screen");
  assert.ok(restoredHistory.output.includes("38;2;104;216;239"), "history snapshots must retain RGB highlights");
  a.socket.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data: "AW_MOUSE\r" }));
  await waitFor(() => a.output.includes("MOUSE_CONTROL"), "fullscreen mouse controls");
  const restoredMouse = await attach(task, "terminal", 100, 30, "MOUSE_CONTROL");
  assert.ok(restoredMouse.output.includes("\x1b[?1049h"), "reattach must restore the alternate screen");
  assert.ok(restoredMouse.output.includes("\x1b[?1000h"), "reattach must restore native mouse tracking");
  assert.ok(restoredMouse.output.includes("\x1b[?1006h"), "reattach must restore SGR mouse coordinates omitted by SerializeAddon");
  a.socket.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data: "AW_MOUSE_OFF\r" }));
  await waitFor(() => a.output.includes("MOUSE_DISABLED"), "disabled mouse protocol");
  const disabledMouse = await attach(task, "terminal", 100, 30, "MOUSE_DISABLED");
  assert.equal(disabledMouse.output.includes("\x1b[?1006h"), false, "do not reactivate a mouse encoding disabled by the CLI");
  await request(`/api/sessions/${task.id}`, undefined, "DELETE");
  assert.ok((await stat(project)).isDirectory(), "removing a binding must preserve the native project directory");
  assert.equal(JSON.parse(await readFile(statePath, "utf8")).threads.some((thread) => thread.id === threads[0].id), true, "removing a binding must preserve Codex history");
  const deletionTarget = await request("/api/native-sessions/open", { backendId: "codex", cwd: project, launch: { network: "direct", model: "", effort: "" } });
  assert.deepEqual((await request(defaults)).launch, { network: "auto" }, "clearing model and effort restores CLI defaults");
  assert.deepEqual((await request(defaults + "&sessionId=" + created.agentSessionId)).launch, { network: "proxy", ...choice });
  const deletionChild = await request("/api/native-sessions/open", { backendId: "codex", cwd: project });
  const targetId = deletionTarget.agentSessionId;
  const childId = deletionChild.agentSessionId;
  const deletePath = `/api/native-sessions/codex/${targetId}`;
  const rawState = JSON.parse(await readFile(statePath, "utf8"));
  rawState.threads.find((thread) => thread.id === childId).parentId = targetId;
  Object.assign(rawState.threads.find(thread => thread.id === targetId), { failDelete: true, delayExit: 250, ignoreFirstHangup: true });
  await writeFile(statePath, JSON.stringify(rawState));
  for (const sessionId of [targetId, childId]) {
    await request("/api/native-sessions/customization", { backendId: "codex", sessionId, name: "Local alias must not be a deletion target", pinned: true }, "PATCH");
    await request("/api/session-board", { backendId: "codex", sessionId, column: "done" }, "PATCH");
  }
  const deleteCallsBefore = (await events()).filter((event) => event.kind === "native.delete").length;
  const attemptDelete = (confirmedSessionId = targetId) => fetch(`${base}${deletePath}?token=${token}`, {
    method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirmedSessionId }),
  });
  const agent = await attach(deletionTarget);
  const secondTab = await attach(deletionTarget);
  const projectShell = await attach(deletionTarget, "shell");
  const { created: splitId } = await request(`/api/sessions/${deletionTarget.id}/shell/layout`, { action: "down", id: "main" });
  const splitShell = await attach(deletionTarget, "shell", 80, 24, undefined, splitId);
  const wrongConfirmation = await attemptDelete(childId);
  assert.equal(wrongConfirmation.status, 400);
  assert.equal((await events()).filter((event) => event.kind === "native.delete").length, deleteCallsBefore, "confirmation mismatch must not run Codex delete");
  let working;
  agent.socket.on("message", data => {
    const message = JSON.parse(data);
    if (message.type === "session.activity") working = message.activity.some(item => item.sessionId === targetId);
  });
  agent.socket.send(JSON.stringify({ type: "subscribe.activity", backendId: "codex" }));
  const setActivity = data => agent.socket.send(JSON.stringify({ type: "terminal.input", taskId: deletionTarget.id, data }));
  setActivity("AW_ACTIVITY working\r");
  await waitFor(() => working, "target working");
  const busy = await attemptDelete();
  assert.equal(busy.status, 409);
  assert.equal((await busy.json()).code, "CODEX_SESSION_BUSY");
  assert.equal((await events()).filter(event => event.kind === "native.delete").length, deleteCallsBefore);
  assert.equal(agent.status, "running");
  setActivity("AW_ACTIVITY idle\r");
  await waitFor(() => !working, "target idle");
  const pending = attemptDelete();
  await waitFor(async () => (await events()).some(event => event.id === targetId && event.kind === "tty.stopping"), "private writer stopping");
  assert.equal((await attemptDelete()).status, 409, "concurrent deletion must not start a second command");
  const timedOut = await pending;
  assert.equal(timedOut.status, 409);
  assert.match((await timedOut.json()).message, /did not stop/);
  assert.equal(agent.status, "running");
  assert.equal((await events()).filter(event => event.kind === "native.delete").length, deleteCallsBefore, "a writer that did not exit must prevent native deletion");
  const rejected = await attemptDelete();
  assert.equal(rejected.ok, false, "Codex deletion failures must propagate");
  const failure = await rejected.json();
  assert.equal(failure.code, "CODEX_DELETE_FAILED");
  assert.match(failure.message, /another terminal/);
  await waitFor(() => agent.status === "exited" && secondTab.status === "exited", "both tabs see the stopped writer");
  assert.equal(splitShell.status, "running", "a failed delete must keep split terminals");
  assert.equal(projectShell.status, "running", "a failed delete must keep the project shell");
  assert.equal(unrelated.status, "running", "other private agents must not stop");
  const afterFailure = JSON.parse(await readFile(storePath, "utf8"));
  assert.ok(afterFailure.tasks.some((item) => item.id === deletionTarget.id));
  assert.ok(afterFailure.sessionBoards.codex.done.includes(targetId));
  assert.ok(afterFailure.sessionCustomizations.codex[targetId]);
  const successState = JSON.parse(await readFile(statePath, "utf8"));
  Object.assign(successState.threads.find(thread => thread.id === targetId), { failDelete: false, ignoreFirstHangup: false });
  await writeFile(statePath, JSON.stringify(successState));
  await attach(deletionTarget);
  const deleted = await request(deletePath, { confirmedSessionId: targetId }, "DELETE");
  await waitFor(() => projectShell.status === "exited" && splitShell.status === "exited", "all project shells stopped after deletion");
  const deletionOrder = (await events()).filter(event => event.id === targetId && ["tty.exit", "native.delete"].includes(event.kind));
  assert.deepEqual(deletionOrder.map(event => event.kind), ["tty.exit", "native.delete", "tty.exit", "native.delete"], "each private writer must exit before Codex deletes its session");
  assert.equal(unrelated.status, "running");
  assert.deepEqual(new Set(deleted.deletedSessionIds), new Set([targetId, childId]), "deletion must reconcile spawned descendants");
  assert.deepEqual(new Set(deleted.deletedTaskIds), new Set([deletionTarget.id, deletionChild.id]));
  const deletionCall = (await events()).filter((event) => event.kind === "native.delete").at(-1);
  assert.deepEqual(deletionCall.args, ["delete", targetId, "--force"], "delete must use a validated native UUID, never a display name or shell command");
  const cleaned = JSON.parse(await readFile(storePath, "utf8"));
  for (const id of [targetId, childId]) {
    assert.equal(cleaned.tasks.some((item) => item.agentSessionId === id), false);
    assert.equal(cleaned.sessionCustomizations.codex[id], undefined);
    assert.equal(Object.values(cleaned.sessionBoards.codex).flat().includes(id), false);
  }
  assert.ok((await stat(project)).isDirectory(), "native conversation deletion must preserve the project directory");
  assert.ok(JSON.parse(await readFile(statePath, "utf8")).threads.some((thread) => thread.id === threads[0].id), "unrelated sessions must survive deletion");
  console.log("native smoke ok: Home folder browsing, confirmed UUID deletion and descendant cleanup, native failure preservation, project directory preservation, global pagination, board/preferences, lazy attach, exact resume ID/cwd, one PTY per session, ANSI replay, shared daemon routing, durable new sessions, independent shell, notes, non-destructive binding removal");
} finally {
  for (const socket of sockets) socket.close();
  try { process.kill(-server.pid, "SIGTERM"); } catch {}
  if (daemon.listening) await new Promise((resolve) => daemon.close(resolve));
  await delay(200);
  await rm(root, { recursive: true, force: true });
}
