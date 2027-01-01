import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertSessionId, childEnvironment, redactSensitiveText, WorkbenchOrchestrator } from "@agent-workbench/core";
import { prepareGateway } from "@agent-workbench/server";
import { managedWorktreePath, sessionFilePath } from "../packages/core/src/security/worktree.ts";
import { mixEnvironment } from "../packages/core/src/mix/mixNetwork.ts";
import { listCodexProjectSessions } from "../packages/core/src/integrations/codexSessions.ts";
import { listQwenProjectSessions } from "../packages/core/src/integrations/qwenSessions.ts";
import { commandResult } from "../packages/adapters/src/commandResult.ts";

const token = randomUUID();
const previous = { AGENT_WORKBENCH_TOKEN: process.env.AGENT_WORKBENCH_TOKEN, CODEX_HOME: process.env.CODEX_HOME, QWEN_RUNTIME_DIR: process.env.QWEN_RUNTIME_DIR };
const root = await mkdtemp(join(tmpdir(), "aw-security-"));
let app;
try {
  process.env.AGENT_WORKBENCH_TOKEN = token;
  const parent = { AGENT_WORKBENCH_TOKEN: token, AGENT_WORKBENCH_MIX_https_proxy: "saved",
    HTTPS_PROXY: "proxy", CODEX_HOME: "profile", ANTHROPIC_AUTH_TOKEN: "fixture", AGENT_WORKBENCH_CAPTURE_DIR: "capture" };
  assert.deepEqual(childEnvironment(parent, { agent_workbench_token: token }), {
    HTTPS_PROXY: "proxy", CODEX_HOME: "profile", ANTHROPIC_AUTH_TOKEN: "fixture", AGENT_WORKBENCH_CAPTURE_DIR: "capture",
  });
  assert.equal(parent.AGENT_WORKBENCH_TOKEN, token);
  assert.equal(mixEnvironment("direct").HTTPS_PROXY, undefined);
  assert.equal(mixEnvironment("proxy", { https_proxy: "saved" }).HTTPS_PROXY, "saved");
  const probe = await commandResult(process.execPath, ["-e",
    'console.log("AGENT_WORKBENCH_TOKEN" in process.env ? "present" : "absent"); console.error("Bearer fixture-value")']);
  assert.equal(probe.exitCode, 0);
  assert.equal(probe.stdout.trim(), "absent");
  assert.equal(probe.stderr.trim(), "Bearer [redacted]");
  assert.equal(process.env.AGENT_WORKBENCH_TOKEN, token);

  const diagnostic = "https://test:fixture1@example.invalid/project?token=fixture2&limit=5\nAuthorization: Bearer fixture3\n" +
    'API_KEY=fixture4 {"password":"fixture5 with spaces"} ' + token;
  const safe = redactSensitiveText(diagnostic);
  assert.ok(!safe.includes("fixture") && !safe.includes(token));
  assert.ok(safe.includes("example.invalid/project") && safe.includes("&limit=5"));
  assert.equal(redactSensitiveText("git@example.invalid:org/repo.git"), "git@example.invalid:org/repo.git");
  assert.equal(redactSensitiveText("Token usage: 1024"), "Token usage: 1024");

  const project = join(root, "demo 项目"), external = join(root, "other");
  await mkdir(project);
  await mkdir(external);
  // Exercise project import separately from the native catalog and PTY history.
  process.env.CODEX_HOME = join(root, "codex");
  process.env.QWEN_RUNTIME_DIR = join(root, "qwen");
  const codex = join(process.env.CODEX_HOME, "sessions");
  const qwen = join(process.env.QWEN_RUNTIME_DIR, "projects", project.replace(/[^a-zA-Z0-9]/g, "-"), "chats");
  await mkdir(codex, { recursive: true });
  await mkdir(qwen, { recursive: true });
  const session = randomUUID(), timestamp = "2026-01-01T12:00:00Z";
  const question = "中文 🎨", padding = "x".repeat(300000);
  const first = JSON.stringify({ type: "session_meta", payload: { id: session, cwd: project, timestamp } });
  const last = JSON.stringify({ type: "message", role: "user", padding, content: question });
  await writeFile(join(codex, "rollout-demo.jsonl"), [first, "", "{", last].join("\r\n"));
  await writeFile(join(qwen, session + ".jsonl"), JSON.stringify({ type: "user", sessionId: session, cwd: project,
    padding, timestamp, message: { parts: [{ text: question }] } }) + "\n{");
  for (const list of [listCodexProjectSessions, listQwenProjectSessions]) {
    const entries = await list(project);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].firstUserMessage, question);
    assert.equal(entries[0].messageCount, 1);
    assert.equal(entries[0].lastUpdated, timestamp);
  }
  const task = { id: randomUUID(), backendId: "codex", projectId: "example", workspaceKind: "native", worktreePath: project };
  const store = { path: join(root, "store.json"), listProjects: async () => [{ id: task.projectId, path: project }],
    upsertTask: async item => item, getTask: async id => id === task.id ? task : undefined, listPrompts: async () => { throw new Error(diagnostic); } };
  const orchestrator = new WorkbenchOrchestrator({ store, eventBus: { publishTask() {} }, backends: [{ id: "codex" }], worktreeRoot: join(root, "worktrees") });
  for (const id of ["", "..", "test/path", "test\\path", "-flag", "id\n", 3, null]) assert.throws(() => assertSessionId(id));
  for (const backendId of ["codex", "claude", "opencode"]) {
    assertSessionId(backendId === "opencode" ? "ses_Ab123" : randomUUID(), backendId);
    await assert.rejects(orchestrator.openNativeSession({ backendId, sessionId: "invalid" }), /Invalid session ID/);
  }
  const worktrees = join(root, "worktrees");
  assert.equal(await managedWorktreePath(worktrees, "demo 项目", task.id), join(worktrees, "demo 项目", task.id));
  await assert.rejects(managedWorktreePath(worktrees, "..", task.id), /Invalid session/);
  await mkdir(worktrees);
  await symlink(external, join(worktrees, "redirect"), "dir");
  await assert.rejects(managedWorktreePath(worktrees, "redirect", task.id), /Invalid session/);
  const stored = { ...task, workspaceKind: "worktree", worktreePath: join(worktrees, "redirect", task.id) };
  const guarded = new WorkbenchOrchestrator({ store: { ...store, getTask: async () => stored },
    backends: [{ id: "codex" }], worktreeRoot: worktrees });
  await assert.rejects(guarded.sessionTerminalContext(task.id), /Invalid session/);
  await assert.rejects(guarded.deleteSession(task.id), /Invalid session/);
  await symlink(external, join(project, "outside"), "dir");
  await assert.rejects(sessionFilePath(project, "outside/new/file", true), /escapes/);
  await assert.rejects(sessionFilePath(project, "../other", true), /escapes/);
  await writeFile(join(external, "sample.txt"), "other");
  await assert.rejects(orchestrator.updateSessionFile(task.id, { path: "outside/sample.txt", content: "test" }), /escapes/);
  assert.equal(await readFile(join(external, "sample.txt"), "utf8"), "other");
  const text = "x".repeat(8191) + "中" + "y".repeat(512 * 1024 - 3) + "🎨\n" + diagnostic;
  await orchestrator.createSessionDirectory(task.id, { path: "notes/new" });
  const saved = await orchestrator.updateSessionFile(task.id, { path: "notes/new/demo.txt", content: text });
  assert.equal(saved.size, Buffer.byteLength(text));
  await orchestrator.updateSessionFile(task.id, { path: saved.path, content: "short" });
  assert.equal(await readFile(join(project, saved.path), "utf8"), "short");
  await writeFile(join(project, "text.txt"), text);
  await symlink("text.txt", join(project, "link.txt"));
  await writeFile(join(project, "empty"), "");
  assert.equal((await orchestrator.readSessionFile(task.id, "empty")).content, "");
  assert.equal((await orchestrator.readSessionFile(task.id, "link.txt")).content, text);
  for (const filename of ["large.txt", "large.bin", "large.png"]) {
    await writeFile(join(project, filename), Buffer.alloc(1));
    await truncate(join(project, filename), 64 * 1024 * 1024);
  }
  assert.equal((await orchestrator.readSessionFile(task.id, "large.bin")).kind, "binary");
  assert.equal((await orchestrator.readSessionFile(task.id, "large.png")).kind, "image");
  assert.equal((await orchestrator.sessionFileReadInfo(task.id, "large.txt")).size, 64 * 1024 * 1024);
  const file = await orchestrator.streamSessionFile(task.id, "large.txt");
  let bytes = 0;
  for await (const chunk of file.stream) bytes += chunk.length;
  assert.equal(bytes, 64 * 1024 * 1024);
  assert.ok(file.stream.closed);
  const cancelled = await orchestrator.streamSessionFile(task.id, "large.txt");
  const closed = new Promise(resolve => cancelled.stream.once("close", resolve));
  cancelled.stream.destroy();
  await closed;

  ({ app } = await prepareGateway({ store, orchestrator, terminals: {}, skills: {}, backups: {} },
    { host: "127.0.0.1", port: 0, token }, false));
  const get = url => app.inject({ url, headers: { authorization: "Bearer " + token } });
  const files = "/api/sessions/" + task.id + "/files";
  await assert.rejects(orchestrator.readSessionFile(task.id, "large.txt"), { statusCode: 413 });
  const largeText = "a".repeat(65535) + "🎨\\\"\n\t" + "中".repeat(3500000);
  await writeFile(join(project, "large.txt"), largeText);
  const large = await get(files + "?path=large.txt");
  assert.equal(large.statusCode, 200);
  assert.match(large.headers["content-type"], /^application\/json/);
  assert.ok(large.json().content === largeText, "large streamed text must round-trip without truncation");
  assert.equal((await get(files + "?path=missing")).statusCode, 404);
  assert.equal((await get(files + "/raw?path=outside/sample.txt")).statusCode, 400);
  assert.equal((await get(files + "?path=text.txt")).json().content, text);
  assert.equal((await get(files + "/raw?path=text.txt")).body, text);
  // A warm restart can keep a session host that only has the metadata API.
  orchestrator.streamSessionFile = undefined;
  assert.equal((await get(files + "/raw?path=text.txt")).body, text);
  assert.equal((await get("/api/prompts")).json().message, safe);
  assert.ok(!(await get("/api/missing?token=" + token)).body.includes(token));
  console.log("Child isolation, gateway diagnostics, session IDs, worktree paths, preview bounds and complete raw streams passed.");
} finally {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
