// Opt-in integration check: installed Claude Code + an already available Ollama model.
// All conversations, configuration and Workbench state live in a temporary directory.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, appendFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import headless from "@xterm/headless";
import { WebSocket } from "ws";
const model = process.env.AGENT_WORKBENCH_TEST_CLAUDE_MODEL;
if (!model) throw new Error("Set AGENT_WORKBENCH_TEST_CLAUDE_MODEL to an installed local Ollama model.");
const root = await mkdtemp(join(tmpdir(), "aw-claude-local-"));
const home = join(root, "claude"), project = join(root, "sample project");
const id = randomUUID(); const token = "claude-local-test-token";
const executable = process.env.CLAUDE_CODE_COMMAND ?? "claude";
let server, socket, task, createdTask, createdSocket;
const screen = new headless.Terminal({ cols: 110, rows: 35, allowProposedApi: true, scrollback: 50000 });
const originalHome = process.env.CLAUDE_CONFIG_DIR;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const visible = () => Array.from({ length: screen.rows }, (_, row) => screen.buffer.active.getLine(screen.buffer.active.viewportY + row)?.translateToString(true) ?? "").join("\n");
async function wait(check, label, timeout = 20000) { const until = Date.now() + timeout; while (Date.now() < until) { if (await check()) return; await delay(60); } throw new Error(`Timed out: ${label}\n${visible()}`); }
const env = { ...process.env, CLAUDE_CONFIG_DIR: home, ANTHROPIC_BASE_URL: process.env.AGENT_WORKBENCH_TEST_OLLAMA_URL ?? "http://127.0.0.1:11434",
  ANTHROPIC_AUTH_TOKEN: "ollama", ANTHROPIC_API_KEY: "", ANTHROPIC_MODEL: model,
  ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "1024", CLAUDE_CODE_MAX_CONTEXT_TOKENS: "32768",
  MAX_THINKING_TOKENS: "0", NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1" };
async function cli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] }); let out = "", err = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Claude local seed timed out")); }, 60000);
    child.stdout.on("data", (data) => { out += data; }); child.stderr.on("data", (data) => { err += data; });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", (code) => { clearTimeout(timer); code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`Claude seed failed: ${out.slice(-1000)} ${err.slice(-1000)}`)); });
  });
}
try {
  await mkdir(home); await mkdir(project);
  await writeFile(join(project, "README.md"), "# Sample project\nFictional integration test.\n");
  const localEnv = Object.fromEntries(Object.entries(env).filter(([key]) => /^(ANTHROPIC_|CLAUDE_CODE_(?:DISABLE_NONESSENTIAL|MAX_)|MAX_THINKING|NO_PROXY|no_proxy)/.test(key)));
  await writeFile(join(home, "settings.json"), JSON.stringify({ model, alwaysThinkingEnabled: false, tui: process.env.AGENT_WORKBENCH_TEST_CLAUDE_FULLSCREEN === "1" ? "fullscreen" : "default", env: localEnv }), { mode: 0o600 });
  await writeFile(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, lastOnboardingVersion: "2.1.339", projects: { [project]: { hasTrustDialogAccepted: true } } }), { mode: 0o600 });
  const seed = await cli(["-p", "--session-id", id, "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--output-format", "json", "Reply exactly SAVED_CLAUDE_HISTORY."]);
  assert.ok(seed.result.includes("SAVED_CLAUDE_HISTORY"));
  let seedCount = 1;
  if (process.env.AGENT_WORKBENCH_TEST_CLAUDE_FULLSCREEN === "1") {
    const projects = join(home, "projects");
    let folder;
    for (const candidate of await readdir(projects)) {
      if ((await readdir(join(projects, candidate))).includes(`${id}.jsonl`)) { folder = candidate; break; }
    }
    assert.ok(folder, "the seeded native transcript must exist");
    const transcript = join(projects, folder, `${id}.jsonl`);
    const rows = (await readFile(transcript, "utf8")).trim().split("\n").map(JSON.parse);
    const user = rows.find((row) => row.type === "user"), assistant = rows.find((row) => row.type === "assistant");
    let parent = assistant.uuid;
    const extra = [];
    for (let n = 1; n <= 18; n++) {
      const promptId = randomUUID(), replyId = randomUUID(), timestamp = new Date().toISOString();
      extra.push({ ...user, uuid: promptId, parentUuid: parent, timestamp, message: { role: "user", content: n === 5 || n === 12 ? "Continue the sample task." : `Fictional sample question ${n}` } });
      extra.push({ ...assistant, uuid: replyId, parentUuid: promptId, timestamp, message: { ...assistant.message, id: randomUUID(), content: [{ type: "text", text: `Fictional reply ${n}.\n` + Array(5).fill("Sample details for transcript navigation.").join("\n") }] } });
      parent = replyId;
    }
    extra.push({ type: "last-prompt", lastPrompt: "Fictional sample question 18", leafUuid: parent, sessionId: id });
    await appendFile(transcript, extra.map(JSON.stringify).join("\n") + "\n"); seedCount += 18;
  }
  process.env.CLAUDE_CONFIG_DIR = home;
  const { createWorkbenchServer } = await import("../apps/server/src/index.ts");
  server = await createWorkbenchServer({ host: "127.0.0.1", port: 0, token, storePath: join(root, "store.json"), worktreeRoot: join(root, "worktrees") });
  const base = `http://127.0.0.1:${server.app.server.address().port}`;
  const api = async (path, body) => { const r = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}token=${token}`, { method: body ? "POST" : "GET", headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined }); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
  assert.equal((await api("/api/native-sessions?backendId=claude")).sessions.length, 1);
  task = await api("/api/native-sessions/open", { backendId: "claude", sessionId: id });
  assert.equal(task.agentSessionId, id); assert.equal(task.worktreePath, project);
  socket = new WebSocket(`${base.replace("http", "ws")}/ws?token=${token}`);
  let raw = "";
  socket.on("message", (data) => { const message = JSON.parse(data); if (message.type === "error") console.error(message.error); if (message.type === "terminal.output" && message.taskId === task.id) { raw += message.data; screen.write(message.data); } });
  await new Promise((r, j) => { socket.once("open", r); socket.once("error", j); });
  const send = (data) => socket.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data }));
  socket.send(JSON.stringify({ type: "terminal.open", taskId: task.id, cols: 110, rows: 35 }));
  await wait(() => visible().includes(seedCount > 1 ? "Fictional sample question 18" : "SAVED_CLAUDE_HISTORY"), "real CLI history restoration");
  console.log("Resumed renderer:", screen.buffer.active.type);
  send("Reply exactly NATIVE_CLAUDE_OK. Do not use tools.\r");
  await wait(async () => (await api(`/api/sessions/${task.id}/questions`)).questions.length >= seedCount + 1, "native user question persisted");
  await wait(() => /(?:●|⏺).*NATIVE_CLAUDE_OK/.test(visible()), "real local-model answer", 45000);
  console.log("Native local-model reply received.");
  send("Draft line one\nDraft line two"); await delay(200);
  const qs = await api(`/api/sessions/${task.id}/questions`); assert.equal(qs.questions.length, seedCount + 1, "multiline draft must not submit");
  console.log("Draft and renderer screen:\n" + visible());
  send("\x03"); await delay(100);
  send("\x0f"); await delay(300);
  console.log("Transcript viewer screen:\n" + visible());
  const { jumpToClaudeQuestion } = await import("../apps/web/src/nativeClaudeNavigation.ts");
  const questionList = (await api(`/api/sessions/${task.id}/questions`)).questions;
  for (const index of [...new Set([0, Math.floor(questionList.length / 2), questionList.length - 1, ...(questionList.length > 12 ? [5, 12] : [])])]) {
    const jumped = await jumpToClaudeQuestion(screen, questionList, questionList[index].id, send, () => true, new AbortController().signal);
    if (!jumped) console.log("Question navigation failure screen:\n" + visible());
    assert.equal(jumped, true, `native question navigation ${index}`);
    if (questionList.length > 12 && [5, 12].includes(index)) assert.ok(visible().includes(`Fictional reply ${index}.`), "repeated prompts must land on their own response");
  }
  if (screen.buffer.active.type === "alternate") {
    send("\x1b[1;5H"); await delay(200);
    console.log("Transcript home:\n" + visible());
    send("}"); await delay(200);
    console.log("Next prompt:\n" + visible());
  }
  if (process.env.AGENT_WORKBENCH_BROWSER_CHECK) {
    const { execFile } = await import("node:child_process"), { promisify } = await import("node:util");
    const checked = await promisify(execFile)(process.execPath, [process.env.AGENT_WORKBENCH_BROWSER_CHECK, JSON.stringify({ base, token, home, project, task })], { timeout: 90000 });
    console.log(checked.stdout.trim());
  }
  const concurrent = await cli(["-p", "--resume", id, "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--output-format", "json", "Reply exactly CONCURRENT_CLAUDE_OK."]);
  assert.ok(concurrent.result.includes("CONCURRENT_CLAUDE_OK"));
  assert.equal(concurrent.session_id, id, "another native client must retain the original session ID");
  console.log("Concurrent native resume kept the original session ID.");
  createdTask = await api("/api/native-sessions/open", { backendId: "claude", cwd: project });
  const newScreen = new headless.Terminal({ cols: 110, rows: 35, allowProposedApi: true });
  const newText = () => Array.from({ length: 35 }, (_, row) => newScreen.buffer.active.getLine(newScreen.buffer.active.baseY + row)?.translateToString(true) ?? "").join("\n");
  createdSocket = new WebSocket(`${base.replace("http", "ws")}/ws?token=${token}`);
  let exited = false;
  createdSocket.on("message", (raw) => {
    const m = JSON.parse(raw);
    if (m.taskId !== createdTask.id) return;
    if (m.type === "terminal.output") newScreen.write(m.data);
    if (m.type === "terminal.status") exited = m.terminal.status === "exited";
  });
  await new Promise((r, j) => { createdSocket.once("open", r); createdSocket.once("error", j); });
  const openNew = () => createdSocket.send(JSON.stringify({ type: "terminal.open", taskId: createdTask.id, cols: 110, rows: 35 }));
  openNew(); await wait(() => newText().includes("Claude Code"), "new real Claude session");
  await server.app.inject({ method: "POST", url: `/api/sessions/${createdTask.id}/cancel?token=${token}` });
  await wait(() => exited, "empty new session stopped");
  newScreen.reset(); exited = false; openNew();
  await wait(() => newText().includes("Claude Code"), "empty new session reopened");
  createdSocket.send(JSON.stringify({ type: "terminal.input", taskId: createdTask.id, data: "Reply exactly NEW_CLAUDE_OK. Do not use tools.\r" }));
  await wait(() => /(?:●|⏺).*NEW_CLAUDE_OK/.test(newText()), "new real Claude conversation reply", 45000);
  const resumed = await api("/api/native-sessions/open", { backendId: "claude", sessionId: createdTask.agentSessionId });
  assert.equal(resumed.id, createdTask.id); assert.equal(resumed.agentSessionResumeMode, "resume");
  const deleted = await fetch(`${base}/api/native-sessions/claude/${createdTask.agentSessionId}?token=${token}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirmedSessionId: createdTask.agentSessionId }) });
  assert.equal(deleted.status, 200, await deleted.clone().text());
  createdSocket.close(); createdSocket = undefined; createdTask = undefined; newScreen.dispose();
  console.log("Real new session, empty restart, durable resume and confirmed deletion passed.");
  console.log("Claude local smoke passed: private native history, original ID/directory, real PTY resume, live Ollama reply, question persistence and unsent multiline input.");
} finally {
  if (server && task) { await server.app.inject({ method: "POST", url: `/api/sessions/${task.id}/cancel?token=${token}` }); await delay(200); }
  if (server && createdTask) { await server.app.inject({ method: "POST", url: `/api/sessions/${createdTask.id}/cancel?token=${token}` }); await delay(200); }
  createdSocket?.close();
  socket?.close(); screen.dispose(); await server?.app.close();
  if (originalHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = originalHome;
  await rm(root, { recursive: true, force: true });
}
