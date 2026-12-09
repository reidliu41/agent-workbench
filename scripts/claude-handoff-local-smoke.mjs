// Opt-in end-to-end check using installed Claude Code and an existing Ollama model.
// All histories, settings, prompts and Workbench records are temporary and fictional.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import headless from "@xterm/headless";
import { formatHandoff } from "../packages/protocol/src/handoffs.ts";
const model = process.env.AGENT_WORKBENCH_TEST_CLAUDE_MODEL;
if (!model) throw new Error("Set AGENT_WORKBENCH_TEST_CLAUDE_MODEL to an already installed local Ollama model.");
const root = await mkdtemp(join(tmpdir(), "aw-claude-handoff-local-")), home = join(root, "claude"), project = join(root, "sample project");
const ids = [randomUUID(), randomUUID()], token = "local-handoff-test-token", originalHome = process.env.CLAUDE_CONFIG_DIR;
const screen = new headless.Terminal({ cols: 120, rows: 40, allowProposedApi: true, scrollback: 5000 });
const env = { ...process.env, CLAUDE_CONFIG_DIR: home, ANTHROPIC_BASE_URL: process.env.AGENT_WORKBENCH_TEST_OLLAMA_URL ?? "http://127.0.0.1:11434", ANTHROPIC_AUTH_TOKEN: "ollama", ANTHROPIC_API_KEY: "", ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "512", CLAUDE_CODE_MAX_CONTEXT_TOKENS: "32768", MAX_THINKING_TOKENS: "0", NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1" };
for (const key of ["CLAUDECODE", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) delete env[key];
const command = process.env.CLAUDE_CODE_COMMAND ?? "claude";
const cli = async (args) => JSON.parse((await promisify(execFile)(command, args, { cwd: project, env, timeout: 60000, maxBuffer: 1024 * 1024 })).stdout);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function wait(check, label, timeout = 60000) { const until = Date.now() + timeout; while (Date.now() < until) { if (await check()) return; await delay(100); } throw new Error("Timed out: " + label); }
const visible = () => Array.from({ length: 40 }, (_, row) => screen.buffer.active.getLine(screen.buffer.active.baseY + row)?.translateToString(true) ?? "").join("\n");
let server, socket, targetTask;
try {
  await mkdir(home); await mkdir(project); await mkdir(join(project, ".claude"));
  const localEnv = Object.fromEntries(Object.entries(env).filter(([key]) => /^(ANTHROPIC_|CLAUDE_CODE_(DISABLE_NONESSENTIAL|MAX_)|MAX_THINKING|NO_PROXY|no_proxy)/.test(key)));
  await writeFile(join(home, "settings.json"), JSON.stringify({ model, alwaysThinkingEnabled: false, env: localEnv }), { mode: 0o600 });
  await writeFile(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, lastOnboardingVersion: "2.1.339", projects: { [project]: { hasTrustDialogAccepted: true } } }), { mode: 0o600 });
  // Local test settings disable tools without using --bare or bypass permissions.
  await writeFile(join(project, ".claude", "settings.local.json"), JSON.stringify({ permissions: { deny: ["Bash", "Edit", "Write", "WebFetch", "Agent"] } }), { mode: 0o600 });
  for (let n = 0; n < ids.length; n++) {
    const seeded = await cli(["-p", "--session-id", ids[n], "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--output-format", "json", `Reply exactly ${n ? "TARGET_SEED" : "SOURCE_SEED"}.`]);
    assert.equal(seeded.session_id, ids[n]);
  }
  process.env.CLAUDE_CONFIG_DIR = home;
  const { createWorkbenchServer } = await import("../apps/server/src/index.ts");
  server = await createWorkbenchServer({ host: "127.0.0.1", port: 0, token, storePath: join(root, "store.json"), worktreeRoot: join(root, "worktrees") });
  const base = `http://127.0.0.1:${server.app.server.address().port}`;
  const api = async (method, path, body) => { const response = await server.app.inject({ method, url: path + (path.includes("?") ? "&" : "?") + `token=${token}`, payload: body }); assert.equal(response.statusCode, 200, response.body); return response.json(); };
  let graph = await api("GET", "/api/session-graph?backendId=claude");
  graph = await api("PATCH", "/api/session-graph", { backendId: "claude", revision: graph.revision, operation: { type: "stack.create", name: "Local test delivery", sessionIds: ids } });
  const draft = await api("POST", "/api/handoffs", { backendId: "claude", source: ids[0], target: ids[1] });
  assert.equal((await cli(["agents", "--json"])).length, 0, "draft preparation must not launch a native agent");
  const fields = { ...draft.fields, goal: "Understand a fictional sample boundary review.", conclusions: "The source reviewed a fictional boundary. No project files were changed.", tests: "Fictional local integration check.", nextSteps: "Wait for the user's next instruction." };
  const text = formatHandoff(fields, draft);
  const sent = await api("PATCH", `/api/handoffs/${draft.id}`, { revision: draft.revision, action: "send", fields, reviewedText: text });
  assert.equal(sent.status, "queued", sent.warning);
  const records = () => api("GET", "/api/handoffs?backendId=claude");
  await wait(async () => (await records()).find((item) => item.id === draft.id)?.status === "replied", "real Claude native inbox acknowledgment");
  assert.match((await records()).find((item) => item.id === draft.id).reply, /Yes, I understand/i);
  const native = (await cli(["agents", "--json"])).filter((item) => item.sessionId === ids[1]); assert.equal(native.length, 1);
  targetTask = await api("POST", "/api/native-sessions/open", { backendId: "claude", sessionId: ids[1] });
  socket = new WebSocket(base.replace("http", "ws") + `/ws?token=${token}`);
  socket.on("message", (raw) => { const message = JSON.parse(raw); if (message.type === "terminal.output" && message.taskId === targetTask.id) screen.write(message.data); });
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  socket.send(JSON.stringify({ type: "terminal.open", taskId: targetTask.id, cols: 120, rows: 40 }));
  await wait(() => /Yes, I understand/i.test(visible()), "reply visible in the original native terminal");
  socket.send(JSON.stringify({ type: "terminal.input", taskId: targetTask.id, data: "KEEP_UNSENT_DRAFT" }));
  await wait(() => visible().includes("KEEP_UNSENT_DRAFT"), "native unsent draft");
  graph = await api("PATCH", "/api/session-graph", { backendId: "claude", revision: graph.revision, operation: { type: "handoff.mode", source: ids[0], target: ids[1], mode: "auto" } });
  const queued = await api("POST", "/api/handoffs", { backendId: "claude", source: ids[0], target: ids[1], mode: "auto" });
  assert.equal(queued.status, "queued", queued.warning);
  await wait(async () => (await records()).find((item) => item.id === queued.id)?.status === "replied", "real immediate Auto acknowledgment");
  assert.ok(visible().includes("KEEP_UNSENT_DRAFT"), "native inbox delivery must preserve the target's unsent draft");
  const questions = await api("GET", `/api/sessions/${targetTask.id}/questions`);
  assert.equal(questions.questions.some((item) => item.text.includes("KEEP_UNSENT_DRAFT")), false, "the draft was never submitted");
  assert.equal((await cli(["agents", "--json"])).filter((item) => item.sessionId === ids[1]).length, 1, "delivery must reuse the same native process and session UUID");
  console.log("Real Claude handoff passed: isolated Ollama only, Review approval, exact native inbox delivery, lazy target resume, observed reply in native terminal, immediate Auto, original UUID/directory and preserved unsent draft.");
} finally {
  if (server) {
    if (!targetTask) try { const data = JSON.parse(await readFile(join(root, "store.json"), "utf8")); targetTask = data.tasks.find((item) => item.backendId === "claude"); } catch {}
    if (targetTask) await server.app.inject({ method: "POST", url: `/api/sessions/${targetTask.id}/cancel?token=${token}` });
    await delay(300); socket?.close(); await server.app.close();
  }
  screen.dispose();
  if (originalHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = originalHome;
  await rm(root, { recursive: true, force: true });
}
