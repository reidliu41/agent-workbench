#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { constants } from "node:fs";
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import Fastify from "fastify";
import { EventBus, GitClient, LocalStore, WorkbenchOrchestrator, extractToken, mapSessionFileOpenError, readFilePrefix, redactGitCredentials, sanitizePathSegment, sanitizedChildEnv, stripWorkbenchToken, tokenMatches, validateAgentSessionId } from "@agent-workbench/core";
import { ClaudeTerminalBackend, CodexTerminalBackend, CopilotTerminalBackend, GeminiAcpBackend, GeminiBackend, HermesTerminalBackend, QwenTerminalBackend } from "@agent-workbench/adapters";
import { createWorkbenchServer, formatSocketError, isAllInterfaces, normalizeApiError, redactTokenFromUrl, rejectSocket, SERVER_VERSION, TerminalManager, workbenchLoggerOptions } from "@agent-workbench/server";

const execFileAsync = promisify(execFile);

async function rawRequest(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function wsCloseCode(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers });
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error(`WebSocket did not close in time for ${url}`));
    }, 5000);
    socket.on("close", (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString("utf8") });
    });
    socket.on("error", () => {
      // Wait for close event.
    });
  });
}

const ProbeBackends = [ClaudeTerminalBackend, CodexTerminalBackend, CopilotTerminalBackend, QwenTerminalBackend, GeminiAcpBackend, GeminiBackend, HermesTerminalBackend];

async function adapterSecuritySmoke(tempDir) {
  const command = join(tempDir, "security-probe-cli");
  await writeFile(command, `#!/usr/bin/env node
if (process.env.AW_SECURITY_PROBE_MODE === "large") {
  process.stdout.write("x".repeat(128 * 1024));
} else if (process.env.AW_SECURITY_PROBE_MODE === "hang") {
  setInterval(() => {}, 1000);
} else {
  console.log(JSON.stringify({
    upper: process.env.AGENT_WORKBENCH_TOKEN,
    lower: process.env.agent_workbench_token,
    mixed: process.env.AgEnT_WoRkBeNcH_ToKeN,
  }));
}
`, { mode: 0o700 });
  const previousMode = process.env.AW_SECURITY_PROBE_MODE;
  try {
    for (const Backend of ProbeBackends) {
      const status = await new Backend(command).detect();
      assert.equal(status.available, true, `${Backend.name}: ${status.details}`);
      const environment = JSON.parse(status.version);
      assert.deepEqual(environment, {}, `${Backend.name} leaked a workbench token into its probe`);
    }

    process.env.AW_SECURITY_PROBE_MODE = "large";
    for (const Backend of ProbeBackends) {
      const status = await new Backend(command).detect();
      assert.equal(status.available, false, `${Backend.name} must reject an oversized probe response`);
    }

    process.env.AW_SECURITY_PROBE_MODE = "hang";
    const startedAt = Date.now();
    const status = await new ClaudeTerminalBackend(command).detect();
    const elapsed = Date.now() - startedAt;
    assert.equal(status.available, false, "a hung probe must time out");
    assert(elapsed >= 8000 && elapsed < 15000, `probe timeout should be about 10s, got ${elapsed}ms`);
  } finally {
    if (previousMode === undefined) delete process.env.AW_SECURITY_PROBE_MODE;
    else process.env.AW_SECURITY_PROBE_MODE = previousMode;
  }
}

let nextFakeTerminalPid = 40000;

function fakeTerminalHandle(task, options = {}) {
  const handle = {
    activityDisposals: 0,
    buffer: [],
    channel: options.channel ?? "agent",
    cols: options.cols ?? 120,
    command: options.command ?? "sleep 1",
    cwd: options.cwd ?? "/tmp",
    disposals: 0,
    inputRevision: 0,
    kills: 0,
    mouseEncoding: () => "",
    process: {
      pid: nextFakeTerminalPid++,
      kill: () => { handle.kills += 1; },
      resize: () => undefined,
      write: () => undefined,
    },
    rows: options.rows ?? 32,
    screen: {
      clear: () => undefined,
      dispose: () => { handle.disposals += 1; },
      resize: () => undefined,
      write: (_data, callback) => callback?.(),
    },
    serializer: { serialize: () => "FAKE-REPLAY" },
    shellId: `shell-${task.id}`,
    subscribers: new Set(),
    task,
    activity: { dispose: () => { handle.activityDisposals += 1; } },
  };
  return handle;
}

async function terminalManagerSecuritySmoke() {
  const now = new Date().toISOString();
  const makeContext = (id, backendId = "generic-pty") => ({
    task: {
      id,
      projectId: "security-project",
      backendId,
      title: id,
      prompt: "",
      status: "created",
      createdAt: now,
      updatedAt: now,
      workspaceKind: "native",
      worktreePath: "/tmp",
      ...(backendId === "claude" ? { agentSessionId: "claude-native-target" } : {}),
    },
    worktreePath: "/tmp",
  });
  const openContext = makeContext("concurrent-open");
  const handoffContext = makeContext("concurrent-handoff", "claude");
  const terminalStarts = [];
  const recordedStarts = [];
  const orchestrator = {
    openNativeSession: async () => handoffContext.task,
    sessionTerminalContext: async (taskId) => {
      if (taskId === "missing-open") throw new Error("session lookup failed");
      await new Promise((resolve) => setTimeout(resolve, 20));
      return taskId === openContext.task.id ? openContext : handoffContext;
    },
    recordTerminalStarted: async (taskId) => { recordedStarts.push(taskId); },
  };
  const manager = new TerminalManager(orchestrator);
  manager.start = (key, channel, taskId, task, cwd, cols, rows, command) => {
    const handle = fakeTerminalHandle(task, { channel, cols, rows, command, cwd });
    manager.sessions.set(key, handle);
    terminalStarts.push({ key, handle });
    return handle;
  };
  const socketMessages = () => {
    const messages = [];
    return { messages, socket: { readyState: 1, send: (data) => messages.push(JSON.parse(data)) } };
  };
  const left = socketMessages(), right = socketMessages();
  await Promise.all([
    manager.open(openContext.task.id, left.socket, { command: "sleep 1", cols: 80, rows: 24 }),
    manager.open(openContext.task.id, right.socket, { command: "sleep 1", cols: 80, rows: 24 }),
  ]);
  assert.equal(terminalStarts.filter(({ key }) => key === openContext.task.id).length, 1, "concurrent opens must share one start");
  const openHandle = manager.sessions.get(openContext.task.id);
  assert.equal(openHandle.subscribers.size, 2, "both callers must still receive the shared terminal");
  assert(left.messages.some((message) => message.data === "FAKE-REPLAY"));
  assert(right.messages.some((message) => message.data === "FAKE-REPLAY"));

  const [handoffPid, duplicateHandoffPid] = await Promise.all([
    manager.ensureClaudeHandoffTarget("claude-native-target"),
    manager.ensureClaudeHandoffTarget("claude-native-target"),
  ]);
  assert.equal(handoffPid, duplicateHandoffPid);
  assert.equal(terminalStarts.filter(({ key }) => key === handoffContext.task.id).length, 1, "concurrent handoffs must share one start");
  assert.deepEqual(recordedStarts.sort(), [handoffContext.task.id, openContext.task.id].sort());

  const failed = await Promise.allSettled([
    manager.open("missing-open", left.socket),
    manager.open("missing-open", right.socket),
  ]);
  assert(failed.every((result) => result.status === "rejected"));
  assert.equal(manager.pendingAgentOpens.size, 0, "pending opens must be cleaned in finally");

  openHandle.diffRefresh = setTimeout(() => undefined, 60000);
  openHandle.sessionLinkRefresh = setInterval(() => undefined, 60000);
  await manager.close();
  assert.equal(manager.sessions.size, 0, "close must remove every terminal handle");
  for (const { handle } of terminalStarts) {
    assert.equal(handle.kills, 1, "close must kill each live PTY once");
    assert.equal(handle.disposals, 1, "close must dispose each screen once");
    assert.equal(handle.activityDisposals, 1, "close must dispose each activity tracker");
    assert.equal(handle.obsolete, true);
    assert.equal(handle.subscribers.size, 0);
  }
  assert.equal(openHandle.diffRefresh, undefined);
  assert.equal(openHandle.sessionLinkRefresh, undefined);

  const detachManager = new TerminalManager({});
  const exited = fakeTerminalHandle(openContext.task);
  exited.exited = { exitCode: 0 };
  exited.subscribers.add(left.socket);
  exited.subscribers.add(right.socket);
  detachManager.sessions.set(openContext.task.id, exited);
  detachManager.detach(left.socket);
  assert.equal(detachManager.sessions.get(openContext.task.id), exited, "remaining subscribers keep exited scrollback replayable");
  assert.equal(exited.disposals, 0);
  detachManager.detach(right.socket);
  assert.equal(detachManager.sessions.has(openContext.task.id), false, "last detach must evict an exited handle");
  assert.equal(exited.disposals, 1);
  assert.equal(exited.kills, 0, "an already exited PTY must not be killed again");
  await detachManager.close();

  const removeManager = new TerminalManager({});
  const agent = fakeTerminalHandle(openContext.task);
  const shell = fakeTerminalHandle(openContext.task, { channel: "project-shell" });
  agent.diffRefresh = setTimeout(() => undefined, 60000);
  shell.sessionLinkRefresh = setInterval(() => undefined, 60000);
  removeManager.sessions.set(openContext.task.id, agent);
  removeManager.sessions.set(`${openContext.task.id}:project-shell`, shell);
  removeManager.remove(openContext.task.id);
  assert.equal(removeManager.sessions.size, 0, "deletion must remove agent and project-shell handles");
  for (const handle of [agent, shell]) {
    assert.equal(handle.kills, 1);
    assert.equal(handle.disposals, 1);
    assert.equal(handle.obsolete, true);
  }
  assert.equal(agent.diffRefresh, undefined);
  assert.equal(shell.sessionLinkRefresh, undefined);
  await removeManager.close();

  const nodePty = createRequire(import.meta.url)("node-pty");
  const originalSpawn = nodePty.spawn;
  let orphanManager, orphanHandle, dataListener, spawnOptions, ptySpawnCalls = 0;
  const fakePty = {
    pid: nextFakeTerminalPid++,
    kill: () => undefined,
    resize: () => undefined,
    write: () => undefined,
    onData: (listener) => { dataListener = listener; return { dispose: () => undefined }; },
    onExit: () => ({ dispose: () => undefined }),
  };
  try {
    nodePty.spawn = (_executable, _args, options) => { ptySpawnCalls += 1; spawnOptions = options; return fakePty; };
    orphanManager = new TerminalManager({
      recordTerminalNativeSessionCandidate: async () => undefined,
      recordTerminalExited: async () => undefined,
      refreshSessionDiff: async () => undefined,
    });
    orphanHandle = orphanManager.start(
      openContext.task.id,
      "agent",
      openContext.task.id,
      openContext.task,
      "/tmp",
      80,
      24,
      "printf safe",
      undefined,
      {
        AGENT_WORKBENCH_TOKEN: "upper-secret",
        agent_workbench_token: "lower-secret",
        AgEnT_WoRkBeNcH_ToKeN: "mixed-secret",
      },
    );
    assert.equal(Object.keys(spawnOptions.env).some((key) => key.toLowerCase() === "agent_workbench_token"), false, "PTY environment must strip every token-key casing");
    const replacement = fakeTerminalHandle(openContext.task);
    const replacementMessages = [];
    replacement.subscribers.add({ send: (data) => replacementMessages.push(data) });
    orphanManager.sessions.set(openContext.task.id, replacement);
    assert.equal(orphanHandle.obsolete, undefined, "this test exercises identity rather than the obsolete flag");
    dataListener("ORPHANED-OUTPUT");
    assert.deepEqual(replacementMessages, [], "an orphaned PTY must not broadcast into its replacement");
    assert.equal(orphanHandle.buffer.join("").includes("ORPHANED-OUTPUT"), false);
    orphanManager.disposeHandle(openContext.task.id, replacement, true);
    orphanManager.disposeHandle(openContext.task.id, replacement, true);
    assert.equal(replacement.kills, 1, "disposeHandle must be idempotent");
    assert.equal(replacement.disposals, 1);
    assert.equal(replacement.activityDisposals, 1);

    for (const [backendId, sessionId] of [["opencode", "--resume=attacker-controlled"], ["hermes", "../attacker-controlled"]]) {
      const invalid = makeContext(`invalid-${backendId}`, backendId);
      invalid.task.agentSessionId = sessionId;
      const invalidManager = new TerminalManager({ sessionTerminalContext: async () => invalid });
      const callsBeforeInvalidOpen = ptySpawnCalls;
      try {
        await assert.rejects(() => invalidManager.open(invalid.task.id, socketMessages().socket), {
          statusCode: 400,
          code: "INVALID_AGENT_SESSION_ID",
        });
        assert.equal(ptySpawnCalls, callsBeforeInvalidOpen, `invalid ${backendId} IDs must never reach node-pty.spawn`);
      } finally {
        await invalidManager.close();
      }
    }
  } finally {
    if (orphanManager) {
      if (orphanHandle && !orphanHandle.obsolete) orphanManager.disposeHandle(openContext.task.id, orphanHandle, true);
      await orphanManager.close();
    }
    nodePty.spawn = originalSpawn;
  }

  // F-09 race guards: epoch bumps on remove/restart, closed flag, and stale attachSocket callback.
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
  {
    const gate = deferred();
    const ctx = makeContext("remove-mid-open");
    let starts = 0;
    const mgr = new TerminalManager({
      sessionTerminalContext: async () => gate.promise,
      recordTerminalStarted: async () => undefined,
    });
    mgr.start = () => { starts += 1; return fakeTerminalHandle(ctx.task); };
    const sock = socketMessages();
    const pending = mgr.open(ctx.task.id, sock.socket);
    mgr.remove(ctx.task.id);
    assert.equal(mgr.pendingAgentOpens.size, 0, "remove must drop pending agent open");
    gate.resolve(ctx);
    await pending;
    assert.equal(starts, 0, "stale open aborted by remove must not spawn a PTY");
    assert.equal(mgr.sessions.size, 0);
    assert.deepEqual(sock.messages, []);
    await mgr.close();
  }
  {
    const firstGate = deferred();
    const secondGate = deferred();
    const ctx = makeContext("restart-mid-open");
    let call = 0;
    const startedHandles = [];
    const mgr = new TerminalManager({
      sessionTerminalContext: async () => (++call === 1 ? firstGate.promise : secondGate.promise),
      recordTerminalStarted: async () => undefined,
    });
    mgr.start = (key, channel, _taskId, task) => {
      const h = fakeTerminalHandle(task, { channel });
      mgr.sessions.set(key, h);
      startedHandles.push(h);
      return h;
    };
    const oldSock = socketMessages(), newSock = socketMessages();
    const firstOpen = mgr.open(ctx.task.id, oldSock.socket);
    const restarted = mgr.restart(ctx.task.id, newSock.socket);
    const secondPending = mgr.pendingAgentOpens.get(ctx.task.id);
    assert(secondPending, "restart must register its own pending open");
    firstGate.resolve(ctx);
    await firstOpen;
    assert.equal(mgr.pendingAgentOpens.get(ctx.task.id), secondPending, "stale open finally must not wipe restart's pending entry");
    assert.equal(startedHandles.length, 0, "stale open must not spawn after restart");
    secondGate.resolve(ctx);
    await restarted;
    assert.equal(startedHandles.length, 1, "restart must spawn exactly one PTY");
    assert.equal(startedHandles[0].subscribers.has(newSock.socket), true);
    assert.equal(startedHandles[0].subscribers.has(oldSock.socket), false);
    await mgr.close();
  }
  {
    const openGate = deferred();
    const handoffGate = deferred();
    const shellGate = deferred();
    const openCtx = makeContext("close-open");
    const handoffCtx = makeContext("close-handoff", "claude");
    const shellCtx = makeContext("close-shell");
    let starts = 0;
    const mgr = new TerminalManager({
      openNativeSession: async () => handoffGate.promise,
      sessionTerminalContext: async (id) => (id === openCtx.task.id ? openGate.promise : shellGate.promise),
      recordTerminalStarted: async () => undefined,
    });
    const origStart = mgr.start.bind(mgr);
    mgr.start = () => { starts += 1; return fakeTerminalHandle(openCtx.task); };
    const pOpen = mgr.open(openCtx.task.id, socketMessages().socket);
    const pHandoff = mgr.ensureClaudeHandoffTarget("claude-close");
    const pShell = mgr.openProjectShell(shellCtx.task.id, socketMessages().socket);
    const closing = mgr.close();
    assert.equal(mgr.pendingAgentOpens.size, 0, "close must clear pending agent opens");
    openGate.resolve(openCtx);
    handoffGate.resolve(handoffCtx.task);
    shellGate.resolve(shellCtx);
    const [, handoffResult] = await Promise.allSettled([pOpen, pHandoff, pShell, closing]);
    assert.equal(handoffResult.status, "rejected");
    assert.equal(handoffResult.reason?.name, "TerminalOpenAbortedError");
    await Promise.all([pOpen, pShell, closing]);
    assert.equal(starts, 0, "in-flight opens must not spawn after close");
    await assert.rejects(() => mgr.sharedAgentOpen("after-close", async () => fakeTerminalHandle(openCtx.task)), { name: "TerminalOpenAbortedError" });
    assert.throws(() => origStart("after-close", "agent", "after-close", openCtx.task, "/tmp", 80, 24, "true"), { name: "TerminalOpenAbortedError" });
  }
  {
    const mgr = new TerminalManager({});
    let writeCb;
    const handle = fakeTerminalHandle(openContext.task);
    handle.screen.write = (_data, cb) => { writeCb = cb; };
    mgr.sessions.set(openContext.task.id, handle);
    const sock = socketMessages();
    const attaching = mgr.attachSocket(openContext.task.id, handle, sock.socket);
    mgr.sessions.delete(openContext.task.id);
    writeCb();
    await attaching;
    assert.equal(handle.subscribers.size, 0, "stale attachSocket callback must not subscribe after replacement");
    assert.deepEqual(sock.messages, []);
    await mgr.close();
  }
}

async function loggerSecuritySmoke() {
  assert.equal(
    redactTokenFromUrl("/api/prompts?token=first-secret&view=graph&TOKEN=second-secret#details"),
    "/api/prompts?token=[REDACTED]&view=graph&TOKEN=[REDACTED]#details",
  );
  const chunks = [];
  const app = Fastify({
    logger: {
      ...workbenchLoggerOptions,
      stream: { write: (line) => { chunks.push(line); } },
    },
  });
  try {
    app.log.info({
      req: {
        id: "redaction-request",
        method: "GET",
        url: "/api/prompts?token=first-secret&view=graph&TOKEN=second-secret&token=third-secret#details",
        headers: {
          authorization: "Bearer header-secret",
          cookie: "session=cookie-secret",
          referer: "http://localhost/?token=referer-secret",
          "proxy-authorization": "Basic proxy-secret",
          "x-api-key": "apikey-secret",
          "x-auth-request-access-token": "proxy-access-secret",
          host: "localhost",
        },
        ip: "127.0.0.1",
        socket: { remotePort: 4321 },
      },
    }, "redaction probe");
    app.log.info({
      req: {
        id: "missing-socket-request",
        method: "GET",
        url: "/api/prompts?token=nosocket-secret",
        headers: {
          authorization: "Bearer nosocket-header-secret",
          host: "localhost",
        },
        ip: "127.0.0.1",
      },
    }, "missing socket probe");
  } finally {
    await app.close();
  }

  const raw = chunks.join("");
  const entries = chunks.map((line) => JSON.parse(line));
  const entry = entries.find((line) => line.msg === "redaction probe");
  assert(entry, "expected a serialized redaction probe log entry");
  assert.equal(entry.req.url, "/api/prompts?token=[REDACTED]&view=graph&TOKEN=[REDACTED]&token=[REDACTED]#details");
  assert.equal("headers" in entry.req, false, "req serializer must omit headers");
  assert.equal(entry.req.host, "localhost");
  assert.equal(entry.req.remotePort, 4321);

  const noSocketEntry = entries.find((line) => line.msg === "missing socket probe");
  assert(noSocketEntry, "expected a serialized missing-socket log entry");
  assert.equal(noSocketEntry.req.url, "/api/prompts?token=[REDACTED]");
  assert.equal("headers" in noSocketEntry.req, false, "req serializer must omit headers when socket is absent");
  assert.equal(noSocketEntry.req.remotePort, undefined);

  for (const secret of [
    "first-secret",
    "second-secret",
    "third-secret",
    "header-secret",
    "cookie-secret",
    "referer-secret",
    "proxy-secret",
    "apikey-secret",
    "proxy-access-secret",
    "nosocket-secret",
    "nosocket-header-secret",
  ]) {
    assert(!raw.includes(secret), `logger output leaked ${secret}`);
  }

  // Defense-in-depth: redact.paths must still mask explicit req/res header logs.
  const redactChunks = [];
  const redactApp = Fastify({
    logger: {
      redact: workbenchLoggerOptions.redact,
      serializers: { req: (value) => value, res: (value) => value },
      stream: { write: (line) => { redactChunks.push(line); } },
    },
  });
  try {
    redactApp.log.info({
      req: {
        headers: {
          authorization: "Bearer explicit-auth-secret",
          cookie: "sid=explicit-cookie-secret",
          referer: "http://localhost/?token=explicit-referer-secret",
          "proxy-authorization": "Basic explicit-proxy-secret",
        },
      },
      res: {
        headers: {
          "set-cookie": "sid=explicit-setcookie-secret; HttpOnly",
        },
      },
    }, "explicit header redact probe");
  } finally {
    await redactApp.close();
  }
  const redactRaw = redactChunks.join("");
  const redactEntry = redactChunks.map((line) => JSON.parse(line)).find((line) => line.msg === "explicit header redact probe");
  assert(redactEntry, "expected explicit header redact probe entry");
  assert.equal(redactEntry.req.headers.authorization, "[REDACTED]");
  assert.equal(redactEntry.req.headers.cookie, "[REDACTED]");
  assert.equal(redactEntry.req.headers.referer, "[REDACTED]");
  assert.equal(redactEntry.req.headers["proxy-authorization"], "[REDACTED]");
  assert.equal(redactEntry.res.headers["set-cookie"], "[REDACTED]");
  for (const secret of [
    "explicit-auth-secret",
    "explicit-cookie-secret",
    "explicit-referer-secret",
    "explicit-proxy-secret",
    "explicit-setcookie-secret",
  ]) {
    assert(!redactRaw.includes(secret), `redact.paths leaked ${secret}`);
  }
}

async function main() {
  const tempDir = await mkdtemp(join(tmpdir(), "aw-security-smoke-"));
  const storePath = join(tempDir, "state", "store.json");
  const worktreeRoot = join(tempDir, "worktrees");
  const repoDir = join(tempDir, "repo");
  const outsideSecret = join(tempDir, "outside-secret.txt");
  await writeFile(outsideSecret, "TOP-SECRET-OUTSIDE-DATA\n", "utf8");

  // 1. Constant-time tokenMatches & extractToken precedence
  assert.equal(tokenMatches("local_abc123", "local_abc123"), true);
  assert.equal(tokenMatches("local_abc124", "local_abc123"), false);
  assert.equal(tokenMatches("short", "local_abc123"), false);
  assert.equal(tokenMatches(undefined, "local_abc123"), false);
  assert.equal(tokenMatches("", ""), false);
  assert.equal(
    extractToken({ authorization: "Bearer header-tok", queryToken: "query-tok" }),
    "header-tok",
    "Authorization Bearer header must take precedence over query token",
  );
  assert.equal(extractToken({ authorization: "Bearer header-tok   " }), "header-tok");
  assert.equal(extractToken({ queryToken: "query-tok" }), "query-tok");

  // 1a. F-07: non-string / duplicate query tokens return undefined / false instead of throwing
  for (const badToken of [["a", "b"], ["local_abc123"], ["local_abc123", "other"], 123, null, { toString: () => "local_abc123" }]) {
    assert.equal(extractToken({ queryToken: badToken }), undefined);
    assert.equal(tokenMatches(badToken, "local_abc123"), false);
  }
  assert.equal(extractToken({ authorization: "Bearer header-tok", queryToken: ["a", "b"] }), "header-tok");

  // 1b. F-04: child environments strip every casing of AGENT_WORKBENCH_TOKEN.
  const tokenKeys = ["AGENT_WORKBENCH_TOKEN", "agent_workbench_token", "AgEnT_WoRkBeNcH_ToKeN"];
  const previousTokenEnvironment = Object.fromEntries(tokenKeys.map((key) => [key, process.env[key]]));
  for (const key of tokenKeys) process.env[key] = `secret-${key}`;
  try {
    const source = { ...Object.fromEntries(tokenKeys.map((key) => [key, `secret-${key}`])), CUSTOM_VAR: "unchanged" };
    const original = { ...source };
    const stripped = stripWorkbenchToken(source);
    assert.deepEqual(source, original, "stripWorkbenchToken must not mutate its input");
    assert.equal(stripped.CUSTOM_VAR, "unchanged");
    const scrubbed = sanitizedChildEnv({ CUSTOM_VAR: "ok" });
    for (const key of tokenKeys) {
      assert.equal(stripped[key], undefined, `stripWorkbenchToken missed ${key}`);
      assert.equal(scrubbed[key], undefined, `sanitizedChildEnv missed ${key}`);
    }
    assert.equal(scrubbed.CUSTOM_VAR, "ok");
    await adapterSecuritySmoke(tempDir);
  } finally {
    for (const key of tokenKeys) {
      if (previousTokenEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = previousTokenEnvironment[key];
    }
  }
  await terminalManagerSecuritySmoke();
  await loggerSecuritySmoke();

  // F-11: every wildcard spelling shares the runtime/doctor/CLI warning predicate.
  for (const host of ["0.0.0.0", "::", "[::]"]) assert.equal(isAllInterfaces(host), true);
  for (const host of ["127.0.0.1", "::1", "[::1]", "localhost"]) assert.equal(isAllInterfaces(host), false);

  // F-12: credentials are stripped from raw git diagnostics and unsupported remote output.
  const redactedUrl = redactGitCredentials("fatal: https://user:password@example.invalid/repo //token@example.invalid/other");
  assert.equal(redactedUrl, "fatal: https://[REDACTED]@example.invalid/repo //[REDACTED]@example.invalid/other");
  for (const [url, expected] of [
    ["https://user:p@ss@host/repo", "https://[REDACTED]@host/repo"],
    ["ssh://user:pass@host/repo", "ssh://[REDACTED]@host/repo"],
    ["git://user:token@host/repo", "git://[REDACTED]@host/repo"],
    ["git@github.com:org/repo.git", "git@github.com:org/repo.git"],
  ]) assert.equal(redactGitCredentials(url), expected);
  const credentialGit = new GitClient();
  credentialGit.run = async (args) => args[0] === "push"
    ? { stdout: "", stderr: "fatal: https://push-user:push-password@example.invalid/repo", exitCode: 128 }
    : { stdout: "https://remote-user:remote-password@example.invalid/repo.git", stderr: "", exitCode: 0 };
  await assert.rejects(() => credentialGit.pushBranch(repoDir, "main"), (error) => {
    assert(error.message.includes("https://[REDACTED]@example.invalid/repo"));
    assert(!error.message.includes("push-user") && !error.message.includes("push-password"));
    return true;
  });
  await assert.rejects(() => credentialGit.createPullRequest(repoDir, { body: "", draft: true, head: "main", title: "test" }), (error) => {
    assert(error.message.includes("https://[REDACTED]@example.invalid/repo.git"));
    assert(!error.message.includes("remote-user") && !error.message.includes("remote-password"));
    return true;
  });
  assert.equal(normalizeApiError(new Error("gh executable not found")).statusCode, 424);
  assert.equal(normalizeApiError(new Error("Project not found")).statusCode, 404);
  assert.equal(normalizeApiError(new Error("No such remote 'origin'")).code, "GIT_REMOTE_UNAVAILABLE");
  assert.notEqual(normalizeApiError(new Error("Could not parse origin metadata")).code, "GIT_REMOTE_UNAVAILABLE");
  const internal = normalizeApiError(new Error("raw database credentials must stay server-side"));
  assert.equal(internal.statusCode, 500);
  assert.equal(internal.message, "Internal server error");
  assert(!JSON.stringify(internal).includes("raw database credentials"));

  // F-13: native IDs are backend-specific and never become CLI options.
  const uuid = "01234567-89ab-cdef-8123-456789abcdef";
  for (const backendId of ["codex", "claude", "gemini", "gemini-acp", "qwen", "copilot"]) {
    assert.doesNotThrow(() => validateAgentSessionId(backendId, uuid));
    assert.throws(() => validateAgentSessionId(backendId, "not-a-uuid"), { statusCode: 400, code: "INVALID_AGENT_SESSION_ID" });
  }
  assert.doesNotThrow(() => validateAgentSessionId("opencode", "ses_Abcd1234"));
  assert.throws(() => validateAgentSessionId("opencode", uuid), { statusCode: 400, code: "INVALID_AGENT_SESSION_ID" });
  assert.doesNotThrow(() => validateAgentSessionId("hermes", "Session.v1:alpha-123"));
  for (const invalid of ["../session", "two words", "-option", "x".repeat(129)]) {
    assert.throws(() => validateAgentSessionId("hermes", invalid), { statusCode: 400, code: "INVALID_AGENT_SESSION_ID" });
  }
  for (const invalid of ["", "   ", "-resume", 42, null]) {
    assert.throws(() => validateAgentSessionId("codex", invalid), { statusCode: 400, code: "INVALID_AGENT_SESSION_ID" });
  }
  assert.doesNotThrow(() => validateAgentSessionId("generic-pty", "native-session"));
  for (const invalid of ["two words", "line\nbreak", "tab\tseparated", "nul\0byte", "delete\x7fchar"]) {
    assert.throws(() => validateAgentSessionId("generic-pty", invalid), { statusCode: 400, code: "INVALID_AGENT_SESSION_ID" });
  }

  // 2. Private storage directory & file permissions (0700 / 0600) + atomic backup
  const store = new LocalStore(storePath);
  await store.init();
  await store.createPrompt({ title: "Security test", content: "echo ok" });
  for (const key of ["constructor", "toString", "__proto__"]) {
    assert.deepEqual(await store.listEvents(key), [], `prototype lookup leaked into events for ${key}`);
    assert.deepEqual(await store.getSessionCustomizations(key), {}, `prototype lookup leaked into customizations for ${key}`);
    assert.deepEqual(await store.getSessionBoard(key), { todo: [], doing: [], done: [] });
  }
  const dirMode = (await stat(join(tempDir, "state"))).mode & 0o777;
  const fileMode = (await stat(storePath)).mode & 0o777;
  const bakMode = (await stat(`${storePath}.bak`)).mode & 0o777;
  assert.equal(dirMode & 0o077, 0, `store directory should be 0700, got ${dirMode.toString(8)}`);
  assert.equal(fileMode & 0o077, 0, `store.json should be 0600, got ${fileMode.toString(8)}`);
  assert.equal(bakMode & 0o077, 0, `store.json.bak should be 0600, got ${bakMode.toString(8)}`);

  // 3. GitClient option injection rejection
  await execFileAsync("git", ["init", "-q", repoDir]);
  await execFileAsync("git", ["-C", repoDir, "-c", "user.name=Test", "-c", "user.email=test@local", "commit", "--allow-empty", "-qm", "init"]);
  const git = new GitClient();
  await assert.rejects(() => git.pushBranch(repoDir, "main", "--receive-pack=evil"), /Invalid git remote/);
  await assert.rejects(() => git.patchFromBase(repoDir, "--output=/tmp/pwn"), /Invalid git base ref/);
  await assert.rejects(() => git.createBranch(repoDir, "--track"), /Invalid git branch/);
  await assert.rejects(() => git.deleteBranch(repoDir, "--all"), /Invalid git branch/);
  await assert.rejects(() => git.fileAtRef(repoDir, "--format=%H", "README.md"), /Invalid git ref/);

  // 3b. F-05: sanitizePathSegment & worktreeRoot containment in createTask / createSession
  for (const emptyOrDot of ["", "   ", ".", "..", "--..--", "--.--", "/../", "///---"]) {
    assert.equal(sanitizePathSegment(emptyOrDot), "session", `expected ${JSON.stringify(emptyOrDot)} to sanitize to "session"`);
  }
  assert.equal(sanitizePathSegment("../../etc/passwd"), "..-..-etc-passwd");
  assert.equal(sanitizePathSegment("my-project_1.0"), "my-project_1.0");

  const resolvedWorktreeRoot = resolve(worktreeRoot);
  const stopAfterCheck = new Error("STOP_AFTER_WORKTREE_CHECK");
  const capturedWorktrees = [];
  const stubStore = new LocalStore(join(tempDir, "orch-store.json"));
  await stubStore.init();
  const stubBackend = {
    id: "stub",
    name: "Stub",
    detect: async () => ({ id: "stub", name: "Stub", kind: "generic", available: true, command: "stub", capabilities: [] }),
    startTask: async () => undefined,
    startSession: async () => undefined,
    sendMessage: async () => undefined,
  };
  const stubGit = {
    branchExists: async () => false,
    currentBranch: async () => "main",
    createWorktree: async (_repo, targetPath) => {
      capturedWorktrees.push(targetPath);
      throw stopAfterCheck;
    },
  };
  const orchestrator = new WorkbenchOrchestrator({
    store: stubStore,
    git: stubGit,
    eventBus: new EventBus(),
    backends: [stubBackend],
    worktreeRoot,
  });
  for (const [index, maliciousName] of ["..", "--..--", "../../escape", "../sibling", "/etc", "   "].entries()) {
    const now = new Date().toISOString();
    const projectId = `proj-${index}`;
    await stubStore.upsertProject({ id: projectId, name: maliciousName, path: repoDir, defaultBranch: "main", createdAt: now, updatedAt: now });
    capturedWorktrees.length = 0;
    await assert.rejects(() => orchestrator.createTask({ projectId, prompt: "test", backendId: "stub", baseBranch: "main" }), (err) => err === stopAfterCheck);
    await assert.rejects(() => orchestrator.createSession({ projectId, backendId: "stub", baseBranch: "main" }), (err) => err === stopAfterCheck);
    assert.equal(capturedWorktrees.length, 2);
    for (const candidate of capturedWorktrees) {
      const rel = relative(resolvedWorktreeRoot, resolve(candidate));
      assert(rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel), `worktree escaped root for ${JSON.stringify(maliciousName)}: ${candidate}`);
      if (maliciousName === ".." || maliciousName === "--..--" || maliciousName === "   ") {
        assert.equal(rel.split(sep)[0], "session");
      }
    }
  }

  // 3c. F-01 unit: rejectSocket pauses, closes with 1008, unrefs timer, terminates on stall, cancels on close/error
  const makeFakeSocket = (syncClose = false) => {
    const emitter = new EventEmitter();
    const events = [];
    emitter.pause = () => { events.push("pause"); };
    emitter.close = (code, reason) => {
      events.push(`close:${code}:${reason}`);
      if (syncClose) emitter.emit("close");
    };
    emitter.terminate = () => { events.push("terminate"); };
    emitter.events = events;
    return emitter;
  };
  {
    const fake = makeFakeSocket();
    rejectSocket(fake, "Unauthorized", 30);
    assert.deepEqual(fake.events, ["pause", "close:1008:Unauthorized"]);
    await new Promise((r) => setTimeout(r, 70));
    assert.deepEqual(fake.events, ["pause", "close:1008:Unauthorized", "terminate"]);
  }
  for (const cancelEvent of ["close", "error"]) {
    const fake = makeFakeSocket();
    rejectSocket(fake, "Forbidden origin", 30);
    fake.emit(cancelEvent, new Error("boom"));
    await new Promise((r) => setTimeout(r, 70));
    assert.deepEqual(fake.events, ["pause", "close:1008:Forbidden origin"], `timer must clear on ${cancelEvent}`);
  }
  {
    const fake = makeFakeSocket(true);
    let unrefCalled = false;
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn, ms, ...args) => {
      const handle = origSetTimeout(fn, ms, ...args);
      const origUnref = handle.unref.bind(handle);
      handle.unref = () => { unrefCalled = true; return origUnref(); };
      return handle;
    });
    try {
      rejectSocket(fake, "Forbidden host", 30);
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }
    assert.equal(unrefCalled, true, "rejectSocket timer must be unref'd");
    await new Promise((r) => setTimeout(r, 70));
    assert.deepEqual(fake.events, ["pause", "close:1008:Forbidden host"]);
  }

  // 4. Server HTTP & WebSocket security hardening
  const token = "local_security_smoke_token_1234567890";
  const started = await createWorkbenchServer({
    host: "127.0.0.1",
    port: 0,
    storePath,
    token,
    worktreeRoot,
  });

  try {
    const address = started.app.server.address();
    assert(address && typeof address === "object");
    const port = address.port;

    // 4a. Unauthenticated /assets/* path traversal blocked (encoded & raw)
    for (const traversalPath of [
      "/assets/..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd",
      "/assets/..%2findex.html",
      "/assets/",
    ]) {
      const res = await rawRequest(port, traversalPath);
      assert.equal(res.status, 404, `expected 404 for ${traversalPath}, got ${res.status}`);
      assert(!res.body.includes("root:x:0:0"), `traversal leaked /etc/passwd on ${traversalPath}`);
    }

    // 4b. Unauthenticated /api/health omits storagePath, reports actual package version & sets security headers
    const rootManifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    const health = await rawRequest(port, "/api/health");
    assert.equal(health.status, 200);
    const healthJson = JSON.parse(health.body);
    assert.equal(healthJson.ok, true);
    assert.equal(SERVER_VERSION, rootManifest.version, "SERVER_VERSION must match root package.json version");
    assert.equal(healthJson.version, rootManifest.version, "/api/health version must match package.json");
    assert.notEqual(healthJson.version, "0.1.0", "/api/health must not report hardcoded 0.1.0");
    assert.equal("storagePath" in healthJson, false, "/api/health must not disclose host storagePath");
    assert.equal(health.headers["x-content-type-options"], "nosniff");
    assert.equal(health.headers["x-frame-options"], "DENY");
    assert.equal(health.headers["referrer-policy"], "no-referrer");
    assert(typeof health.headers["content-security-policy"] === "string" && health.headers["content-security-policy"].includes("frame-ancestors 'none'"));
    const csp = health.headers["content-security-policy"];
    const connectSrc = csp.split(";").map((directive) => directive.trim()).find((directive) => directive.startsWith("connect-src"));
    assert.equal(connectSrc, "connect-src 'self' ws: wss:", "CSP must not permit arbitrary HTTP(S) connections");

    const activityUnauthenticated = await fetch(`http://127.0.0.1:${port}/api/activity`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "readAll" }),
    });
    assert.equal(activityUnauthenticated.status, 401, "Activity state must require the Bearer token");
    const activityInvalid = await fetch(`http://127.0.0.1:${port}/api/activity`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "read", id: "../../other" }),
    });
    assert.equal(activityInvalid.status, 400, "Activity actions must use a strict UUID");
    const activityInvalidExtra = await fetch(`http://127.0.0.1:${port}/api/activity`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "readAll", path: "/etc/passwd" }),
    });
    assert.equal(activityInvalidExtra.status, 400, "Activity actions must reject unknown fields");
    const activityReadAll = await fetch(`http://127.0.0.1:${port}/api/activity`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "readAll" }),
    });
    assert.equal(activityReadAll.status, 200);

    // F-14: prototype keys and JSON null bodies are data, never inherited objects or 500s.
    const prototypeEvents = await fetch(`http://127.0.0.1:${port}/api/tasks/constructor/events`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(prototypeEvents.status, 200);
    assert.deepEqual(await prototypeEvents.json(), []);
    const invalidNativeBackend = await fetch(`http://127.0.0.1:${port}/api/native-sessions?backendId=constructor`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(invalidNativeBackend.status, 400);
    for (const backendQuery of ["constructor", "codex&backendId=claude"]) {
      const invalidProjectNativeBackend = await fetch(`http://127.0.0.1:${port}/api/projects/missing/native-sessions?backendId=${backendQuery}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(invalidProjectNativeBackend.status, 400);
    }
    for (const path of ["/api/projects", "/api/sessions", "/api/tasks", "/api/sessions/missing/messages", "/api/sessions/missing/mode", "/api/approvals/missing/respond"]) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: "null",
      });
      assert.equal(response.status, 400, `${path} must reject a JSON null body without a 500`);
      assert.equal((await response.json()).code, "BAD_REQUEST");
    }

    // F-13: route validation runs before project lookup or process creation.
    for (const [backendId, agentSessionId] of [["codex", "not-a-uuid"], ["claude", "--resume=other"], ["opencode", uuid], ["hermes", "../other"]]) {
      const response = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ projectId: "missing-project", backendId, agentSessionId }),
      });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, "INVALID_AGENT_SESSION_ID");
    }

    const boardPatch = async (path, payload, expectedStatus = 200) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      const text = await response.text();
      assert.equal(response.status, expectedStatus, `${path} returned ${response.status}: ${text}`);
      return JSON.parse(text);
    };
    const boardNow = new Date().toISOString();
    const hermesBoardId = "Session.v1:board-main";
    const qwenBoardId = "22000000-0000-4000-8000-000000000001";
    const boardCards = [["hermes", hermesBoardId], ["qwen", qwenBoardId], ["opencode", uuid]];
    for (const task of [
      { id: "11000000-0000-4000-8000-000000000001", backendId: "hermes", agentSessionId: hermesBoardId },
      { id: "11000000-0000-4000-8000-000000000002", backendId: "qwen", agentSessionId: qwenBoardId },
      { id: uuid, backendId: "opencode" },
    ]) {
      await store.upsertTask({
        ...task,
        projectId: "board-project",
        title: `${task.backendId} worktree card`,
        prompt: "",
        status: "created",
        workspaceKind: "worktree",
        worktreePath: repoDir,
        createdAt: boardNow,
        updatedAt: boardNow,
      });
    }
    const boardEnvironment = Object.fromEntries(["HERMES_HOME", "OPENCODE_DB"].map((key) => [key, process.env[key]]));
    process.env.HERMES_HOME = join(tempDir, "missing-hermes-home");
    process.env.OPENCODE_DB = join(tempDir, "missing-opencode.sqlite");
    try {
      for (const [backendId, sessionId] of boardCards) {
        const board = await boardPatch("/api/session-board", { backendId, sessionId, column: "doing", beforeSessionId: undefined });
        assert(board.doing.includes(sessionId), `${backendId} move to end of column must succeed without beforeSessionId`);
        for (const beforeSessionId of ["../bad", "--flag"]) {
          const invalid = await boardPatch("/api/session-board", { backendId, sessionId, column: "todo", beforeSessionId }, 400);
          assert.equal(invalid.code, "INVALID_AGENT_SESSION_ID");
        }
      }
      const invalidGeneric = await boardPatch("/api/session-board", { backendId: "brainstorm-mix", sessionId: "../bad", column: "todo" }, 400);
      assert.equal(invalidGeneric.code, "INVALID_AGENT_SESSION_ID");
      await boardPatch("/api/native-sessions/customization", { backendId: "opencode", sessionId: uuid, name: "Worktree card alias" });
      for (const sessionId of ["../bad", "--flag", "line\nbreak", "not-a-uuid"]) {
        const invalidMove = await boardPatch("/api/session-board", { backendId: "opencode", sessionId, column: "todo" }, 400);
        assert.equal(invalidMove.code, "INVALID_AGENT_SESSION_ID");
        const invalidCustomization = await boardPatch("/api/native-sessions/customization", { backendId: "opencode", sessionId, name: "Invalid" }, 400);
        assert.equal(invalidCustomization.code, "INVALID_AGENT_SESSION_ID");
      }
      const strictNativeOpen = await fetch(`http://127.0.0.1:${port}/api/native-sessions/open`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ backendId: "opencode", sessionId: uuid, cwd: repoDir }),
      });
      assert.equal(strictNativeOpen.status, 400, "board UUID support must not relax native OpenCode resume validation");
      assert.equal((await strictNativeOpen.json()).code, "INVALID_AGENT_SESSION_ID");

      // Invalid /api/native-sessions/open inputs must return HTTP 400 (never 500 or silently coerce).
      for (const [payload, expectedMessage] of [
        [{ backendId: "codex", cwd: 123 }, "Invalid cwd."],
        [{ backendId: "codex", cwd: null }, "Invalid cwd."],
        [{ backendId: "codex", sessionId: 123 }, "Invalid sessionId."],
        [{ backendId: "codex", taskId: 123 }, "Invalid taskId."],
        [{ backendId: "codex", createCwd: "true" }, "Invalid session folder creation flag."],
        [{ backendId: "codex", createCwd: 1 }, "Invalid session folder creation flag."],
        [{ backendId: "codex", extraProperty: true }, undefined],
      ]) {
        const res = await fetch(`http://127.0.0.1:${port}/api/native-sessions/open`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        });
        assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(payload)}, got ${res.status}`);
        const body = await res.json();
        assert.equal(body.code, "BAD_REQUEST");
        if (expectedMessage) assert.equal(body.message, expectedMessage);
      }

      // Legacy mutation routes must reject unknown properties (400) and oversized bodies (413).
      for (const [method, route, payload] of [
        ["POST", "/api/sessions", { projectId: "missing-project", extra: 1 }],
        ["PATCH", "/api/sessions/missing", { title: "ok", extra: 1 }],
        ["POST", "/api/sessions/missing/messages", { prompt: "hi", extra: 1 }],
        ["POST", "/api/sessions/missing/mode", { modeId: "default", extra: 1 }],
        ["PUT", "/api/sessions/missing/files", { path: "a.txt", content: "hi", extra: 1 }],
        ["POST", "/api/sessions/missing/directories", { path: "sub", extra: 1 }],
        ["POST", "/api/sessions/missing/delivery/commit", { message: "msg", extra: 1 }],
        ["POST", "/api/sessions/missing/push", { remote: "origin", extra: 1 }],
        ["POST", "/api/sessions/missing/pr", { title: "t", extra: 1 }],
      ]) {
        const res = await fetch(`http://127.0.0.1:${port}${route}`, {
          method,
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        });
        assert.equal(res.status, 400, `${method} ${route} must reject unknown fields`);
        assert.equal((await res.json()).code, "BAD_REQUEST");
      }
      const modeTooLarge = await fetch(`http://127.0.0.1:${port}/api/sessions/missing/mode`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ modeId: "x".repeat(8192) }),
      });
      assert.equal(modeTooLarge.status, 413, "oversized /mode body must be rejected with 413");
      const emptyPush = await fetch(`http://127.0.0.1:${port}/api/sessions/missing/push`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(emptyPush.status, 404, "bodyless POST /push must still pass schema validation");
    } finally {
      for (const [key, value] of Object.entries(boardEnvironment)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    const duplicateHermesId = "Session.v1:duplicate-profile";
    const profileTaskIds = ["33000000-0000-4000-8000-000000000001", "33000000-0000-4000-8000-000000000002"];
    for (const [index, profile] of [undefined, "research"].entries()) {
      await store.upsertTask({
        id: profileTaskIds[index],
        projectId: "board-project",
        backendId: "hermes",
        title: "Profile cleanup card",
        prompt: "",
        status: "created",
        agentSessionId: duplicateHermesId,
        agentSessionProfile: profile,
        workspaceKind: "worktree",
        worktreePath: repoDir,
        createdAt: boardNow,
        updatedAt: boardNow,
      });
    }
    assert.deepEqual(await store.deleteNativeSessions("hermes", [duplicateHermesId], "research"), [profileTaskIds[1]]);
    const remainingTaskIds = new Set((await store.listTasks()).map((task) => task.id));
    assert.equal(remainingTaskIds.has(profileTaskIds[0]), true, "deletion must preserve the same native ID in other profiles");
    assert.equal(remainingTaskIds.has(profileTaskIds[1]), false);

    // Prefix bypass /api/health-extra must require auth (401)
    const healthPrefix = await rawRequest(port, "/api/health-extra");
    assert.equal(healthPrefix.status, 401, "/api/health-extra must require auth");

    // F-07 HTTP: duplicate ?token= query parameter must return 401, never 500
    const dupTokenRes = await rawRequest(port, `/api/prompts?token=a&token=b`);
    assert.equal(dupTokenRes.status, 401, `duplicate ?token= must return 401, got ${dupTokenRes.status}`);
    const dupValidTokenRes = await rawRequest(port, `/api/prompts?token=${encodeURIComponent(token)}&token=b`);
    assert.equal(dupValidTokenRes.status, 401, `duplicate ?token= containing valid token must return 401, got ${dupValidTokenRes.status}`);

    // 4c. Unauthenticated GET / never leaks bearer token
    const rootRes = await rawRequest(port, "/");
    assert.equal(rootRes.status, 200);
    assert(!rootRes.body.includes(token), "GET / must never expose the gateway auth token");

    // 4d. DNS rebinding Host header & cross-origin Origin rejected on HTTP API
    const rebindApi = await rawRequest(port, "/api/prompts", {
      host: "attacker.example:3030",
      authorization: `Bearer ${token}`,
    });
    assert.equal(rebindApi.status, 403, "DNS rebinding Host header must be rejected on /api/*");

    const evilOriginApi = await rawRequest(port, "/api/prompts", {
      host: `127.0.0.1:${port}`,
      origin: "https://evil.example",
      authorization: `Bearer ${token}`,
    });
    assert.equal(evilOriginApi.status, 403, "Cross-origin Origin header must be rejected on /api/*");

    // IPv6 loopback origin [::1] and uppercase localhost origin must be accepted
    const ipv6OriginApi = await rawRequest(port, "/api/prompts", {
      host: `[::1]:${port}`,
      origin: `http://[::1]:${port}`,
      authorization: `Bearer ${token}`,
    });
    assert.equal(ipv6OriginApi.status, 200, "IPv6 loopback [::1] origin must be allowed");

    const upperOriginApi = await rawRequest(port, "/api/prompts", {
      host: `LOCALHOST:${port}`,
      origin: `http://LOCALHOST:${port}`,
      authorization: `Bearer ${token}`,
    });
    assert.equal(upperOriginApi.status, 200, "Uppercase localhost origin must be allowed");

    // Reverse-proxy default ports (:80 / :443) and uppercase host on 0.0.0.0 bind
    const lanServer = await createWorkbenchServer({
      host: "0.0.0.0",
      port: 0,
      storePath,
      token,
      worktreeRoot,
    });
    try {
      const lanAddr = lanServer.app.server.address();
      assert(lanAddr && typeof lanAddr === "object");
      const lanPort = lanAddr.port;
      for (const [hostHdr, originHdr] of [
        ["mybox.lan:80", "http://mybox.lan"],
        ["mybox.lan:443", "https://mybox.lan"],
        ["MyBox.lan:3031", "http://MyBox.lan:3031"],
      ]) {
        const res = await rawRequest(lanPort, "/api/prompts", {
          host: hostHdr,
          origin: originHdr,
          authorization: `Bearer ${token}`,
        });
        assert.equal(res.status, 200, `Expected 200 for Host=${hostHdr} Origin=${originHdr}, got ${res.status}`);
      }
      const lanEvil = await rawRequest(lanPort, "/api/prompts", {
        host: "mybox.lan:443",
        origin: "https://evil.example",
        authorization: `Bearer ${token}`,
      });
      assert.equal(lanEvil.status, 403, "Cross-origin must still be rejected on 0.0.0.0");
    } finally {
      await lanServer.app.close();
    }

    const ipv6Server = await createWorkbenchServer({ host: "::", port: 0, storePath, token, worktreeRoot });
    try {
      const configResponse = await ipv6Server.app.inject({
        method: "GET",
        url: "/api/runtime/config",
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(configResponse.statusCode, 200);
      assert.equal(configResponse.json().security.allInterfaces, true, "IPv6 wildcard must report allInterfaces");
      const doctorResponse = await ipv6Server.app.inject({
        method: "GET",
        url: "/api/system/doctor",
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(doctorResponse.statusCode, 200);
      assert(doctorResponse.json().warnings.some((warning) => warning.includes("listening on all interfaces")), "IPv6 wildcard must emit the doctor warning");
    } finally {
      await ipv6Server.app.close();
    }

    // 4e. WebSocket Origin, Host, and token enforcement
    const wsBadOrigin = await wsCloseCode(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`, {
      Origin: "https://evil.example",
    });
    assert.equal(wsBadOrigin.code, 1008);
    assert.equal(wsBadOrigin.reason, "Forbidden origin");

    const wsBadHost = await wsCloseCode(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`, {
      Host: "attacker.example:3030",
    });
    assert.equal(wsBadHost.code, 1008);
    assert.equal(wsBadHost.reason, "Forbidden host");

    const wsBadToken = await wsCloseCode(`ws://127.0.0.1:${port}/ws?token=wrong`);
    assert.equal(wsBadToken.code, 1008);
    assert.equal(wsBadToken.reason, "Unauthorized");

    // F-07 WS: duplicate ?token= must close with 1008 Unauthorized
    const wsDupToken = await wsCloseCode(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}&token=b`);
    assert.equal(wsDupToken.code, 1008);
    assert.equal(wsDupToken.reason, "Unauthorized");

    // F-01 WS: maxPayload (256 KiB) & perMessageDeflate disabled
    assert.equal(started.app.websocketServer.options.maxPayload, 256 * 1024);
    assert.equal(started.app.websocketServer.options.perMessageDeflate, false);
    const wsOversized = await new Promise((resolveWs, rejectWs) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`, {
        perMessageDeflate: true,
      });
      let upgradeExtensions;
      const timer = setTimeout(() => {
        socket.terminate();
        rejectWs(new Error("Oversized WebSocket did not close in time"));
      }, 5000);
      socket.on("upgrade", (res) => {
        upgradeExtensions = res.headers["sec-websocket-extensions"];
      });
      socket.on("open", () => {
        socket.send("x".repeat(256 * 1024 + 64));
      });
      socket.on("close", (code) => {
        clearTimeout(timer);
        resolveWs({ code, upgradeExtensions });
      });
      socket.on("error", () => {
        // Wait for close event.
      });
    });
    assert.equal(wsOversized.upgradeExtensions, undefined, "perMessageDeflate must not be negotiated");
    assert.equal(wsOversized.code, 1009, `expected 1009 for oversized WS frame, got ${wsOversized.code}`);

    // WebSocket error redaction: never leak internal filesystem paths or stack traces over WS.
    assert.equal(
      formatSocketError(new Error("ENOENT: no such file or directory, open '/home/secret/.env'\n    at Object.openSync (/app/server/index.ts:10:2)")),
      "Internal server error",
    );
    const redactedNotFound = formatSocketError(new Error("Config '/home/secret/private/key.pem' not found\n    at load (/workspace/src/index.ts:42:5)"));
    assert(!redactedNotFound.includes("/home/secret"), `WS error leaked POSIX path: ${redactedNotFound}`);
    assert(!redactedNotFound.includes("at load"), `WS error leaked stack frame: ${redactedNotFound}`);
    assert.equal(
      formatSocketError(new Error("Permission denied: C:\\Users\\alice\\.ssh\\id_rsa")),
      "Permission denied: [REDACTED_PATH]",
    );
    assert.equal(
      formatSocketError(Object.assign(new Error("Permission denied: /secret"), { statusCode: 403 })),
      "Permission denied: [REDACTED_PATH]",
    );
    assert.equal(
      formatSocketError(Object.assign(new Error("Invalid cwd=/host/private/repo"), { statusCode: 400 })),
      "Invalid cwd=[REDACTED_PATH]",
    );
    assert.equal(
      formatSocketError(Object.assign(new Error("Blocked \\\\fileserver\\share\\secret.txt and file:///etc/passwd"), { statusCode: 400 })),
      "Blocked [REDACTED_PATH] and [REDACTED_PATH]",
    );
    assert.equal(formatSocketError(new Error("Task not found.")), "Task not found.");
    assert.equal(
      formatSocketError(Object.assign(new Error("Invalid agentSessionId."), { statusCode: 400, code: "INVALID_AGENT_SESSION_ID" })),
      "Invalid agentSessionId.",
    );

    const secretWsDir = join(tempDir, "ws-internal-secret-dir-sentinel");
    const brokenWsProjectId = "44000000-0000-4000-8000-000000000000";
    const brokenWsTaskId = "44000000-0000-4000-8000-000000000001";
    await store.upsertProject({
      id: brokenWsProjectId,
      name: "ws-redaction-probe",
      path: secretWsDir,
      defaultBranch: "main",
      createdAt: boardNow,
      updatedAt: boardNow,
    });
    await store.upsertTask({
      id: brokenWsTaskId,
      projectId: brokenWsProjectId,
      backendId: "codex",
      title: "WS error redaction probe",
      prompt: "",
      status: "created",
      workspaceKind: "native",
      worktreePath: secretWsDir,
      createdAt: boardNow,
      updatedAt: boardNow,
    });
    const wsErrorMessages = await new Promise((resolveWs, rejectWs) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
      const requests = [
        { type: "approval.respond", taskId: brokenWsTaskId, approvalId: "a1", decision: "deny" },
        { type: "terminal.open", taskId: brokenWsTaskId },
        { type: "terminal.restart", taskId: brokenWsTaskId },
      ];
      const errors = [];
      const timer = setTimeout(() => {
        socket.terminate();
        rejectWs(new Error(`Timed out waiting for WS error frames (got ${errors.length}: ${JSON.stringify(errors)})`));
      }, 8000);
      socket.on("open", () => {
        socket.send(JSON.stringify(requests[0]));
      });
      socket.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "error") {
          errors.push(msg.error);
          if (errors.length < requests.length) {
            socket.send(JSON.stringify(requests[errors.length]));
          } else {
            clearTimeout(timer);
            socket.close();
            resolveWs(errors);
          }
        }
      });
      socket.on("error", (err) => {
        clearTimeout(timer);
        rejectWs(err);
      });
    });
    assert.equal(wsErrorMessages.length, 3);
    for (const msg of wsErrorMessages) {
      assert.equal(typeof msg, "string");
      assert.equal(msg, "Internal server error", `expected redacted WS error, got ${JSON.stringify(msg)}`);
      assert(!msg.includes(secretWsDir), `WS error leaked internal path: ${msg}`);
      assert(!msg.includes(tempDir), `WS error leaked tempDir: ${msg}`);
      assert(!msg.includes("does not support approvals"), `WS error leaked internal backend detail: ${msg}`);
    }

    // 4f. Session file symlink escape & sandboxed raw file CSP
    await writeFile(join(repoDir, "preview.html"), "<script>alert(1)</script>", "utf8");
    await symlink(outsideSecret, join(repoDir, "escape-link.txt"));
    await symlink(join(tempDir, "nonexistent-outside.txt"), join(repoDir, "dangling-link.txt"));
    const projectRes = await fetch(`http://127.0.0.1:${port}/api/projects`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ path: repoDir }),
    });
    assert.equal(projectRes.status, 200);
    const project = await projectRes.json();

    const sessionRes = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ projectId: project.id, title: "Security symlink check", backendId: "codex" }),
    });
    assert.equal(sessionRes.status, 200);
    const session = await sessionRes.json();

    // Copy/create symlinks inside the newly created session worktree to test escape prevention
    await writeFile(join(session.worktreePath, "preview.html"), "<script>alert(1)</script>", "utf8");
    await symlink(outsideSecret, join(session.worktreePath, "escape-link.txt"));
    await symlink(join(tempDir, "nonexistent-outside.txt"), join(session.worktreePath, "dangling-link.txt"));
    await symlink(tempDir, join(session.worktreePath, "escape-dir"));

    const rawHtml = await rawRequest(port, `/api/sessions/${session.id}/files/raw?path=preview.html`, {
      authorization: `Bearer ${token}`,
    });
    assert.equal(rawHtml.status, 200);
    assert.equal(rawHtml.headers["content-security-policy"], "default-src 'none'; sandbox");
    assert.equal(rawHtml.headers["x-content-type-options"], "nosniff");

    // F-06: previews/raw streams reject special files, cap buffered reads, and sniff only 8 KiB.
    const nonRegularPaths = ["not-regular.txt"];
    await mkdir(join(session.worktreePath, "not-regular.txt"));
    if (process.platform !== "win32") {
      await execFileAsync("mkfifo", [join(session.worktreePath, "named-pipe.txt")]);
      nonRegularPaths.push("named-pipe.txt");
    }
    for (const path of nonRegularPaths) {
      for (const endpoint of ["files", "files/raw"]) {
        const response = await fetch(`http://127.0.0.1:${port}/api/sessions/${session.id}/${endpoint}?path=${path}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(3000),
        });
        const body = await response.text();
        assert.equal(response.status, 400, `${endpoint} must reject ${path}: ${body}`);
        assert(body.includes("not a regular file"), body);
      }
    }

    const oversized = Buffer.alloc(5 * 1024 * 1024 + 1, 65);
    await writeFile(join(session.worktreePath, "oversized.txt"), oversized);
    const oversizedPreview = await fetch(`http://127.0.0.1:${port}/api/sessions/${session.id}/files?path=oversized.txt`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const oversizedError = await oversizedPreview.text();
    assert.equal(oversizedPreview.status, 400, oversizedError);
    assert(oversizedError.includes("Limit is 5 MiB"), oversizedError);
    const oversizedRaw = await rawRequest(port, `/api/sessions/${session.id}/files/raw?path=oversized.txt`, {
      authorization: `Bearer ${token}`,
    });
    assert.equal(oversizedRaw.status, 200, "raw downloads must remain streamed rather than capped");
    assert.equal(oversizedRaw.body.length, oversized.length);

    await writeFile(join(session.worktreePath, "prefix.dat"), Buffer.concat([Buffer.alloc(8192, 65), Buffer.from([0])]));
    const fileProbeStore = new LocalStore(storePath);
    await fileProbeStore.init();
    const fileProbeOrchestrator = new WorkbenchOrchestrator({
      store: fileProbeStore,
      git: new GitClient(),
      eventBus: new EventBus(),
      backends: [new CodexTerminalBackend()],
    });
    const prefixInfo = await fileProbeOrchestrator.sessionFileReadInfo(session.id, "prefix.dat");
    assert.equal(prefixInfo.kind, "text", "raw metadata must classify from only the first 8 KiB");
    const rawPrefix = await rawRequest(port, `/api/sessions/${session.id}/files/raw?path=prefix.dat`, {
      authorization: `Bearer ${token}`,
    });
    assert.equal(rawPrefix.status, 200);
    assert.equal(rawPrefix.body.length, 8193, "the raw descriptor must stream the complete file from offset zero");

    // F-06: errno mapping hides absolute paths & preserves HTTP status/code; readFilePrefix reads bounded chunks.
    const fakeAbs = "/secret/abs/host/path/file.txt";
    for (const [errno, expectedStatus, expectedCode] of [
      ["ENOENT", 404, "NOT_FOUND"],
      ["ELOOP", 403, "PATH_ESCAPE"],
      ["EISDIR", 400, "INVALID_SESSION_FILE"],
      ["ENXIO", 400, "INVALID_SESSION_FILE"],
      ["ENOTDIR", 400, "INVALID_SESSION_FILE"],
    ]) {
      const mapped = mapSessionFileOpenError(Object.assign(new Error(`${errno}: open '${fakeAbs}'`), { code: errno }), "rel/file.txt");
      assert.equal(mapped.statusCode, expectedStatus, errno);
      assert.equal(mapped.code, expectedCode, errno);
      assert(mapped.message.includes("rel/file.txt"), mapped.message);
      assert(!mapped.message.includes(fakeAbs), `must not leak abs path for ${errno}: ${mapped.message}`);
    }
    if (process.platform !== "win32" && constants.O_NOFOLLOW) {
      await assert.rejects(
        () => open(join(session.worktreePath, "escape-link.txt"), constants.O_RDONLY | constants.O_NOFOLLOW),
        (err) => {
          const mapped = mapSessionFileOpenError(err, "escape-link.txt");
          assert.equal(mapped.statusCode, 403);
          assert.equal(mapped.code, "PATH_ESCAPE");
          assert(mapped.message.includes("escape-link.txt"));
          assert(!mapped.message.includes(tempDir), `ELOOP leaked tempDir: ${mapped.message}`);
          return true;
        },
      );
    }
    await mkdir(join(session.worktreePath, "origin-dir.txt"));
    await symlink("loop-b.txt", join(session.worktreePath, "loop-a.txt"));
    await symlink("loop-a.txt", join(session.worktreePath, "loop-b.txt"));
    for (const [relPath, expectedStatus, expectedCode] of [
      ["does-not-exist.txt", 404, "NOT_FOUND"],
      ["preview.html/child", 400, "INVALID_SESSION_FILE"],
      ["origin-dir.txt", 400, "INVALID_SESSION_FILE"],
      ["loop-a.txt", 403, "PATH_ESCAPE"],
    ]) {
      for (const endpoint of ["files", "files/raw"]) {
        const res = await fetch(`http://127.0.0.1:${port}/api/sessions/${session.id}/${endpoint}?path=${encodeURIComponent(relPath)}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const text = await res.text();
        assert.equal(res.status, expectedStatus, `${endpoint} ${relPath}: ${text}`);
        assert.equal(JSON.parse(text).code, expectedCode, `${endpoint} ${relPath}: ${text}`);
        assert(!text.includes(tempDir), `${endpoint} ${relPath} leaked tempDir: ${text}`);
        assert(!text.includes(session.worktreePath), `${endpoint} ${relPath} leaked worktreePath: ${text}`);
      }
    }
    const maxBytes = 5 * 1024 * 1024;
    let maxChunkRequested = 0;
    const streamingHandle = {
      read: async (buf, offset, length, position) => {
        maxChunkRequested = Math.max(maxChunkRequested, length);
        const remaining = maxBytes + 100 - position;
        if (remaining <= 0) return { bytesRead: 0, buffer: buf };
        const n = Math.min(length, 32 * 1024, remaining);
        buf.fill(66, offset, offset + n);
        return { bytesRead: n, buffer: buf };
      },
    };
    const capped = await readFilePrefix(streamingHandle, maxBytes + 1);
    assert.equal(capped.length, maxBytes + 1, "readFilePrefix must stop at maxBytes");
    assert(maxChunkRequested <= 64 * 1024, `readFilePrefix must read in bounded chunks, got ${maxChunkRequested}`);
    await writeFile(join(session.worktreePath, "empty.txt"), "");
    const emptyPreview = await fileProbeOrchestrator.readSessionFile(session.id, "empty.txt");
    assert.equal(emptyPreview.size, 0);

    const symlinkRead = await fetch(`http://127.0.0.1:${port}/api/sessions/${session.id}/files?path=escape-link.txt`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(symlinkRead.status, 403, `symlink read escape must return 403, got ${symlinkRead.status}`);

    const nestedSymlinkRead = await fetch(`http://127.0.0.1:${port}/api/sessions/${session.id}/files?path=escape-dir/outside-secret.txt`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(nestedSymlinkRead.status, 403, `intermediate dir symlink read escape must return 403, got ${nestedSymlinkRead.status}`);

    const danglingWrite = await fetch(`http://127.0.0.1:${port}/api/sessions/${session.id}/files`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ path: "dangling-link.txt", content: "pwned" }),
    });
    assert.equal(danglingWrite.status, 403, `dangling symlink write escape must return 403, got ${danglingWrite.status}`);

    const symlinkDirCreate = await fetch(`http://127.0.0.1:${port}/api/sessions/${session.id}/directories`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ path: "escape-dir/pwned-subdir" }),
    });
    assert.equal(symlinkDirCreate.status, 403, `symlink directory create escape must return 403, got ${symlinkDirCreate.status}`);

    // 5. F-08: Gemini ACP fallback uses private 0700 mkdtemp dir + 0600 file, cached per process, cleaned up on exit
    const repoRoot = new URL("..", import.meta.url);
    const blockedHomeFile = join(tempDir, "home-is-a-file");
    await writeFile(blockedHomeFile, "not a directory\n", "utf8");
    const fallbackTmp = join(tempDir, "gemini-tmp");
    await mkdir(fallbackTmp, { recursive: true });
    const childEnv = { ...process.env, HOME: blockedHomeFile, TMPDIR: fallbackTmp };
    delete childEnv.AGENT_WORKBENCH_GEMINI_SYSTEM_SETTINGS_PATH;
    const probeScript = [
      'import assert from "node:assert/strict";',
      'import { readFileSync, statSync } from "node:fs";',
      'import { dirname } from "node:path";',
      'import { writeGeminiAcpSystemSettings } from "@agent-workbench/adapters";',
      'const [a, b] = await Promise.all([writeGeminiAcpSystemSettings(), writeGeminiAcpSystemSettings()]);',
      'const c = await writeGeminiAcpSystemSettings();',
      'assert.equal(a, b);',
      'assert.equal(b, c);',
      'const dir = dirname(a);',
      'const dirMode = statSync(dir).mode & 0o777;',
      'const fileMode = statSync(a).mode & 0o777;',
      'const content = JSON.parse(readFileSync(a, "utf8"));',
      'console.log(JSON.stringify({ dir, path: a, dirMode, fileMode, content }));',
    ].join(" ");
    const { stdout: probeOut } = await execFileAsync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", probeScript], {
      cwd: repoRoot,
      env: childEnv,
    });
    const probe = JSON.parse(probeOut.trim());
    assert.notEqual(probe.path, join(fallbackTmp, "agent-workbench-gemini-acp-system-settings.json"));
    assert.equal(dirname(probe.dir), fallbackTmp);
    assert(basename(probe.dir).startsWith("agent-workbench-gemini-"), `unexpected fallback dir: ${probe.dir}`);
    assert.equal(probe.dirMode, 0o700, `expected 0700 fallback dir, got ${probe.dirMode.toString(8)}`);
    assert.equal(probe.fileMode, 0o600, `expected 0600 fallback file, got ${probe.fileMode.toString(8)}`);
    assert.deepEqual(probe.content, { general: { checkpointing: { enabled: false } } });
    await assert.rejects(() => stat(probe.dir), { code: "ENOENT" }, "fallback temp dir must be removed on process exit");
    assert.deepEqual(
      (await readdir(fallbackTmp)).filter((entry) => entry.startsWith("agent-workbench-gemini")),
      [],
      "no leftover gemini temp entries after process exit",
    );

    console.log("PASS security-hardening-smoke");
  } finally {
    await started.app.close();
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
