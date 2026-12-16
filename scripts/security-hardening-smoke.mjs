#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import { EventBus, GitClient, LocalStore, WorkbenchOrchestrator, extractToken, sanitizePathSegment, sanitizedChildEnv, tokenMatches } from "@agent-workbench/core";
import { createWorkbenchServer, rejectSocket } from "@agent-workbench/server";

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

  // 1b. sanitizedChildEnv scrubs AGENT_WORKBENCH_TOKEN
  const prevTokenEnv = process.env.AGENT_WORKBENCH_TOKEN;
  process.env.AGENT_WORKBENCH_TOKEN = "secret-env-token";
  try {
    const scrubbed = sanitizedChildEnv({ CUSTOM_VAR: "ok" });
    assert.equal(scrubbed.AGENT_WORKBENCH_TOKEN, undefined, "sanitizedChildEnv must strip AGENT_WORKBENCH_TOKEN");
    assert.equal(scrubbed.CUSTOM_VAR, "ok");
  } finally {
    if (prevTokenEnv === undefined) delete process.env.AGENT_WORKBENCH_TOKEN;
    else process.env.AGENT_WORKBENCH_TOKEN = prevTokenEnv;
  }

  // 2. Private storage directory & file permissions (0700 / 0600) + atomic backup
  const store = new LocalStore(storePath);
  await store.init();
  await store.createPrompt({ title: "Security test", content: "echo ok" });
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

    // 4b. Unauthenticated /api/health omits storagePath & sets security headers
    const health = await rawRequest(port, "/api/health");
    assert.equal(health.status, 200);
    const healthJson = JSON.parse(health.body);
    assert.equal(healthJson.ok, true);
    assert.equal("storagePath" in healthJson, false, "/api/health must not disclose host storagePath");
    assert.equal(health.headers["x-content-type-options"], "nosniff");
    assert.equal(health.headers["x-frame-options"], "DENY");
    assert.equal(health.headers["referrer-policy"], "no-referrer");
    assert(typeof health.headers["content-security-policy"] === "string" && health.headers["content-security-policy"].includes("frame-ancestors 'none'"));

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
