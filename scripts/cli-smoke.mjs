import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { execFile } from "node:child_process";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { get } from "node:https";
import { X509Certificate } from "node:crypto";
import WebSocket from "ws";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
const exec = promisify(execFile);
const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const built = join(repository, "dist/cli/index.js");
const manifest = JSON.parse(await readFile(join(repository, "package.json"), "utf8"));
const root = await mkdtemp(join(tmpdir(), "aw-cli-smoke-")), home = join(root, "home"), bin = join(root, "bin"), config = join(root, "user config % sample");
const entry = join(root, "dist/cli/index.js");
const statePath = join(root, "systemctl-state.json"), envPath = join(home, ".agent-workbench/gateway-service.env"), unitPath = join(config, "systemd/user/agent-workbench.service");
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: config, PATH: bin + ":" + process.env.PATH, CLAUDE_CONFIG_DIR: join(root, "claude-profile"), CODEX_HOME: join(root, "codex-profile"), AGENT_WORKBENCH_STORE_PATH: join(root, "private-data/store.json"), AGENT_WORKBENCH_TEST_SYSTEMCTL_STATE: statePath };
env.OPENCODE_DB = join(root, "opencode.db"); env.OPENCODE_CLI_COMMAND = join(bin, "unavailable-opencode");
for (const key of Object.keys(env)) if (/^(http|https|all|no)_proxy$/i.test(key)) delete env[key];
env.https_proxy = "http://proxy.invalid:7777";
env.NO_PROXY = "localhost,127.0.0.1";
delete env.AGENT_WORKBENCH_TOKEN; delete env.AGENT_WORKBENCH_HOST; delete env.AGENT_WORKBENCH_PORT;
const command = async (args, success = true, name = "aw") => {
  try {
    const result = await exec(join(bin, name), args, { env, timeout: 30000, maxBuffer: 1024 * 1024 });
    assert.ok(success, "The command unexpectedly succeeded"); return result;
  } catch (error) {
    if (success) throw error;
    assert.equal(typeof error.code, "number"); assert.notEqual(error.code, 0); return error;
  }
};
const state = async () => JSON.parse(await readFile(statePath, "utf8"));
const variables = async () => Object.fromEntries((await readFile(envPath, "utf8")).trim().split("\n").map((line) => { const i = line.indexOf("="); return [line.slice(0, i), JSON.parse(line.slice(i + 1))]; }));
async function freePort() {
  const socket = net.createServer(); await new Promise((done) => socket.listen(0, "127.0.0.1", done));
  const port = socket.address().port; await new Promise((done) => socket.close(done)); return port;
}
let foreign;
try {
  await mkdir(home); await mkdir(bin);
  await mkdir(dirname(entry), { recursive: true });
  await copyFile(built, entry);
  await copyFile(join(repository, "package.json"), join(root, "package.json"));
  await symlink(join(repository, "node_modules"), join(root, "node_modules"), "junction");
  env.SHELL = "/bin/bash";
  env.CODEX_CLI_COMMAND = join(bin, "test codex");
  env.AGENT_WORKBENCH_TEST_CODEX_STATE = join(root, "test-codex.json");
  await copyFile(new URL("./fixtures/codex-cli.mjs", import.meta.url), env.CODEX_CLI_COMMAND);
  await chmod(env.CODEX_CLI_COMMAND, 0o755);
  await writeFile(env.AGENT_WORKBENCH_TEST_CODEX_STATE, JSON.stringify({ threads: [] }));
  // Exercise the native SQLite binding from the packaged CLI, not just tsx.
  assert.equal(manifest.dependencies["better-sqlite3"], "^12.9.0");
  const native = new Database(env.OPENCODE_DB);
  native.exec("CREATE TABLE session_v2(id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER)");
  native.prepare("INSERT INTO session_v2 VALUES(?,?,?,?,?)").run("ses_packagedsample", root, "Fictional packaged session", 1700000000000, 1700000000000);
  native.close();
  await copyFile(new URL("./fixtures/systemctl.mjs", import.meta.url), join(bin, "systemctl")); await chmod(join(bin, "systemctl"), 0o755);
  for (const name of ["aw", "agent-workbench"]) {
    assert.equal(manifest.bin[name], "dist/cli/index.js");
    await symlink(entry, join(bin, name));
    assert.equal((await command(["--version"], true, name)).stdout.trim(), manifest.version);
    const help = (await command(["--help"], true, name)).stdout;
    for (const sub of ["start", "stop", "restart", "status", "url", "serve", "doctor", "https", "mobile", "completion"]) assert.ok(help.includes(sub));
  }
  await checkCompletions();
  if (process.platform !== "linux") { console.log("CLI aliases passed; Linux user-service lifecycle skipped on this platform."); }
  else {
    assert.match((await command(["status"])).stdout, /not installed/);
    assert.match((await command(["https", "on", "--address", "127.0.0.1"], false)).stderr, /Start the managed Workbench/);
    assert.match((await command(["start", "--port", "3031x"], false)).stderr, /Port must be an integer/);
    assert.match((await command(["start", "--port", "0"], false)).stderr, /Port must be an integer/);
    const port = await freePort();
    assert.match((await command(["start", "--host", "127.0.0.1", "--port", String(port)])).stdout, /active/);
    const first = await state(), saved = await variables();
    assert.equal(saved.AGENT_WORKBENCH_MIX_https_proxy, env.https_proxy);
    assert.equal(saved.AGENT_WORKBENCH_MIX_NO_PROXY, env.NO_PROXY);
    assert.equal(saved.https_proxy, undefined);
    const runtime = await fetch(`http://127.0.0.1:${port}/api/runtime/config`, { headers: { authorization: `Bearer ${saved.AGENT_WORKBENCH_TOKEN}` } });
    assert.ok(runtime.ok);
    assert.doesNotMatch(await runtime.text(), /proxy\.invalid/);
    const nativeCatalog = await fetch(`http://127.0.0.1:${port}/api/native-sessions?backendId=opencode`, { headers: { authorization: `Bearer ${saved.AGENT_WORKBENCH_TOKEN}` } });
    assert.equal(nativeCatalog.status, 200, await nativeCatalog.clone().text());
    assert.equal((await nativeCatalog.json()).sessions[0].id, "ses_packagedsample");
    assert.ok(first.pid > 0); assert.equal(first.starts, 1);
    assert.ok(saved.AGENT_WORKBENCH_TOKEN); assert.equal(saved.AGENT_WORKBENCH_PORT, String(port));
    assert.equal((await lstat(envPath)).mode & 0o077, 0);
    assert.equal((await lstat(dirname(envPath))).mode & 0o077, 0);
    const unit = await readFile(unitPath, "utf8");
    assert.ok(unit.includes("StandardOutput=null")); assert.equal(unit.includes("npm"), false); assert.equal(unit.includes(saved.AGENT_WORKBENCH_TOKEN), false);
    await writeFile(unitPath, unit.replace("serve --managed", "serve"));
    assert.match((await command(["restart"], false)).stderr, /restart --cold/, "a legacy service must not be interrupted without explicit consent");
    assert.equal((await state()).pid, first.pid);
    await writeFile(unitPath, unit);
    const status = (await command(["status"])).stdout;
    assert.doesNotMatch(unit + status, /proxy\.invalid/);
    assert.ok(status.includes(String(first.pid))); assert.equal(status.includes(saved.AGENT_WORKBENCH_TOKEN), false);
    const urls = (await command(["url"])).stdout;
    assert.ok(urls.includes(`127.0.0.1:${port}`)); assert.ok(urls.includes(encodeURIComponent(saved.AGENT_WORKBENCH_TOKEN)));
    await checkHttps(port, saved.AGENT_WORKBENCH_TOKEN);
    assert.equal((await state()).pid, first.pid);
    assert.equal(await readFile(unitPath, "utf8"), unit);
    await command(["start"]); await Promise.all([command(["start"]), command(["start"])]);
    assert.equal((await state()).pid, first.pid); assert.equal((await state()).starts, 1, "repeated and concurrent starts must reuse the running service");
    const otherPort = await freePort();
    assert.match((await command(["start", "--port", String(otherPort)], false)).stderr, /already running with a different address/);
    assert.equal((await state()).pid, first.pid);
    const response = await fetch(`http://127.0.0.1:${port}/api/prompts`, { method: "POST", headers: { authorization: `Bearer ${saved.AGENT_WORKBENCH_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ title: "Fictional CLI test", content: "Keep this private test prompt across service restarts." }) });
    assert.equal(response.status, 200, await response.text());
    const closeSessions = await checkRestart(port, saved.AGENT_WORKBENCH_TOKEN, first.pid);
    env.https_proxy = "http://other-proxy.invalid:7778";
    delete env.NO_PROXY;
    await command(["restart", "--port", String(otherPort)]);
    const updated = await variables();
    assert.equal(updated.AGENT_WORKBENCH_MIX_https_proxy, env.https_proxy);
    assert.equal(updated.AGENT_WORKBENCH_MIX_NO_PROXY, undefined);
    const restarted = await state(); assert.equal(restarted.pid, first.pid); assert.equal((await variables()).AGENT_WORKBENCH_TOKEN, saved.AGENT_WORKBENCH_TOKEN);
    const prompts = await fetch(`http://127.0.0.1:${otherPort}/api/prompts`, { headers: { authorization: `Bearer ${saved.AGENT_WORKBENCH_TOKEN}` } }).then((r) => r.json());
    assert.ok(JSON.stringify(prompts).includes("Fictional CLI test"));
    await closeSessions(otherPort);
    await command(["restart", "--cold"]);
    assert.notEqual((await state()).pid, first.pid, "cold restart explicitly replaces the service");
    await command(["stop"]); await command(["stop"]); assert.equal((await state()).running, false);
    await command(["start"]); assert.equal((await variables()).AGENT_WORKBENCH_PORT, String(otherPort));
    await command(["stop"]);
    // Existing manually configured Workbench services retain their address,
    // token, data directory, PATH and extra environment settings on adoption.
    const legacy = `[Unit]\nDescription=Agent Workbench local gateway\n[Service]\nEnvironmentFile=${envPath}\nExecStart=${process.execPath} ${entry} serve --host 127.0.0.1 --port ${port}\nRestart=on-failure\nStandardOutput=null\n`;
    await writeFile(unitPath, legacy);
    const extra = { ...await variables(), PRIVATE_TEST_SETTING: "preserved", AGENT_WORKBENCH_PORT: String(otherPort) };
    await writeFile(envPath, Object.entries(extra).map(([k, v]) => k + "=" + JSON.stringify(v)).join("\n") + "\n", { mode: 0o600 });
    await command(["start"]);
    assert.equal((await variables()).AGENT_WORKBENCH_PORT, String(port)); assert.equal((await variables()).PRIVATE_TEST_SETTING, "preserved"); assert.equal((await variables()).AGENT_WORKBENCH_TOKEN, saved.AGENT_WORKBENCH_TOKEN);
    await command(["stop"]);
    // Never commandeer another application's process or unit.
    const owned = await readFile(unitPath, "utf8"), before = await readFile(envPath, "utf8");
    const unrelated = "[Unit]\nDescription=Other test application\n[Service]\nExecStart=/bin/sleep 60\n";
    await writeFile(unitPath, unrelated);
    assert.match((await command(["start"], false)).stderr, /unrelated user service/);
    assert.equal(await readFile(unitPath, "utf8"), unrelated); assert.equal(await readFile(envPath, "utf8"), before);
    await writeFile(unitPath, owned);
    await rename(envPath, envPath + ".saved"); const target = join(root, "untouched.json"); await writeFile(target, "PRIVATE_TEST_SENTINEL", { mode: 0o600 }); await symlink(target, envPath);
    assert.match((await command(["start"], false)).stderr, /configuration file/); assert.equal(await readFile(target, "utf8"), "PRIVATE_TEST_SENTINEL");
    await unlink(envPath); await rename(envPath + ".saved", envPath);
    await chmod(envPath, 0o644); assert.match((await command(["status"], false)).stderr, /configuration file/); await chmod(envPath, 0o600);
    await writeFile(join(home, ".agent-workbench/gateway-service.lock"), "99999999", { mode: 0o600 }); await command(["start"]); await command(["stop"]);
    foreign = createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end('{"ok":true}'); });
    await new Promise((done) => foreign.listen(0, "127.0.0.1", done));
    const occupied = foreign.address().port;
    const occupiedResult = await command(["start", "--port", String(occupied)], false);
    assert.match(occupiedResult.stderr, /did not become active/); assert.equal(occupiedResult.stderr.includes(saved.AGENT_WORKBENCH_TOKEN), false);
    assert.equal((await state()).running, false, "a failed start must stop its own restart loop");
    assert.equal((await fetch(`http://127.0.0.1:${occupied}`)).status, 200, "a foreign process must never be killed to free the port");
    await command(["stop"]);
    await command(["start", "--port", String(port)]); await command(["stop"]);
    const broken = await state(); await writeFile(statePath, JSON.stringify({ ...broken, fail: true }));
    const failed = await command(["status"], false); assert.match(failed.stderr, /systemd --user/); assert.equal(failed.stderr.includes("PRIVATE_TEST_FAILURE_DETAILS"), false);
    await writeFile(statePath, JSON.stringify(broken));
    assert.equal((await state()).calls.includes("enable"), false, "starting must not silently enable login-time startup");
    console.log("CLI smoke passed: both executable aliases, real packaged gateway lifecycle, authenticated readiness, duplicate/concurrent starts, stable private token and data, legacy service adoption, port conflicts without killing other apps, unsafe-config rejection and redacted failures.");
  }
  // Source registration replaces the old npm launcher, forwards arguments,
  // backs it up privately, and never shadows an unrelated executable.
  if (process.platform !== "win32") {
    const installer = join(repository, "scripts/install-local-cli.mjs");
    const installEnv = { ...env, AGENT_WORKBENCH_BIN_DIR: bin, PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":") };
    // The installer recognizes only launchers targeting this checkout.
    await unlink(join(bin, "aw"));
    await symlink(built, join(bin, "aw"));
    await unlink(join(bin, "agent-workbench"));
    const legacyLauncher = `#!/usr/bin/env bash\ncd ${repository}\nexec npm run serve -- "$@"\n`;
    await writeFile(join(bin, "agent-workbench"), legacyLauncher, { mode: 0o755 });
    await exec(process.execPath, [installer], { env: installEnv });
    for (const name of ["aw", "agent-workbench"]) {
      assert.equal((await command(["--version"], true, name)).stdout.trim(), manifest.version);
      assert.equal((await readFile(join(bin, name), "utf8")).includes("npm"), false);
    }
    const backupDirectory = join(home, ".agent-workbench/backups/launchers");
    const { readdir } = await import("node:fs/promises");
    const backups = await readdir(backupDirectory); assert.equal(backups.length, 1);
    assert.equal(await readFile(join(backupDirectory, backups[0]), "utf8"), legacyLauncher);
    assert.equal((await lstat(join(backupDirectory, backups[0]))).mode & 0o077, 0);
    await exec(process.execPath, [installer], { env: installEnv });
    assert.equal((await readdir(backupDirectory)).length, 1, "registering an unchanged launcher must be idempotent");
    const foreignBin = join(root, "other-bin"); await mkdir(foreignBin);
    await writeFile(join(foreignBin, "aw"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const before = await readFile(join(bin, "aw"), "utf8");
    await assert.rejects(exec(process.execPath, [installer], { env: { ...installEnv, PATH: foreignBin + ":" + installEnv.PATH } }), /already supplied by another executable/);
    assert.equal(await readFile(join(bin, "aw"), "utf8"), before);
    await writeFile(join(bin, "aw"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await assert.rejects(exec(process.execPath, [installer], { env: installEnv }), /unrelated aw file/);
    await writeFile(join(bin, "aw"), before, { mode: 0o755 });
    console.log("CLI registration passed: direct Node launchers, argument forwarding, private legacy backup, idempotence and command-collision rejection.");
  }
} finally {
  if (process.platform === "linux") await command(["https", "off"]).catch(() => undefined);
  await command(["stop"]).catch(() => undefined);
  if (foreign) await new Promise((done) => foreign.close(done));
  await rm(root, { recursive: true, force: true });
}

async function checkCompletions() {
  const cases = [
    ["aw https ce", "cert"], ["agent-workbench https on --a", "--address"],
    ["aw mob", "mobile"], ["agent-workbench mobile stat", "status"],
    ["aw mobile on --d", "--duration"], ["aw mobile on --duration 2", "2h"],
    ["aw mobile uninstall --purge --y", "--yes"], ["aw start --host localhost --p", "--port"],
    ["aw completion f", "fish"], ["aw mobile help log", "login"],
  ];
  const probes = {
    bash: ["bash", "--noprofile", "--norc", "-c", `
      source "$AW_SCRIPT"
      read -ra COMP_WORDS <<< "$AW_LINE"
      COMP_CWORD=$(( \${#COMP_WORDS[@]} - 1 ))
      _agent_workbench_complete
      printf '%s\\n' "\${COMPREPLY[@]}"`],
    zsh: ["zsh", "-fc", `
      compdef() { : }
      source "$AW_SCRIPT"
      words=(\${=AW_LINE})
      CURRENT=$#words
      compadd() { shift; for item in "$@"; do [[ $item = "$words[CURRENT]"* ]] && print -r -- "$item"; done; return 0 }
      _agent_workbench_complete`],
    fish: ["fish", "-c", 'source "$AW_SCRIPT"; complete -C "$AW_LINE"'],
    powershell: ["pwsh", "-NoProfile", "-NonInteractive", "-Command",
      '. $env:AW_SCRIPT; $s = $env:AW_LINE; (TabExpansion2 $s $s.Length).CompletionMatches.CompletionText'],
  };
  for (const [shell, [exe, ...args]] of Object.entries(probes)) {
    const file = join(root, "complete." + (shell === "powershell" ? "ps1" : shell));
    const script = (await command(["completion", shell])).stdout;
    assert.match(script, /agent-workbench/);
    assert.match(script, shell === "fish" ? /-l duration/ : /--duration/);
    assert.doesNotMatch(script, /proxy\.invalid|AGENT_WORKBENCH_TOKEN/);
    await writeFile(file, script);
    for (const [line, expected] of cases) {
      const result = await exec(exe, args, { cwd: root, env: { ...env, AW_SCRIPT: file, AW_LINE: line,
        XDG_CONFIG_HOME: config, POWERSHELL_TELEMETRY_OPTOUT: "1" } })
        .catch(error => { if (error.code !== "ENOENT") throw error; });
      if (!result) { console.log("Skipping unavailable shell:", exe); break; }
      assert.equal(result.stdout.trim(), expected, shell + " completion for " + line);
    }
  }
  assert.match((await command(["completion", "invalid"], false)).stderr, /invalid/);
}

async function checkHttps(httpPort, token) {
  const https = (...args) => command(["https", ...args]).then(r => r.stdout);
  const fails = (...args) => command(["https", ...args], false).then(r => r.stderr);
  const port = await freePort(), origin = "https://127.0.0.1:" + port;
  const start = ["on", "--address", "127.0.0.1", "--port", String(port)];
  const unit = join(dirname(unitPath), "aw-https.service");
  const dir = join(home, ".local/state/aw-https");
  const pub = join(dir, "authority/aw-root-ca.crt");
  const secret = join(dir, "authority/aw-root-ca.key");
  const mobile = join(dirname(unit), "aw-tailscale.service");
  const originalMobile = "# Unrelated mobile service\n";
  await writeFile(mobile, originalMobile);
  assert.match(await https("status"), /inactive/);
  assert.match(await fails("url"), /offline/);
  assert.match(await fails("cert"), /No local CA/);
  for (const address of ["0.0.0.0", "100.64.0.1", "203.0.113.1", "example.invalid"]) {
    assert.match(await fails("on", "--address", address), /private IPv4/);
  }
  assert.match(await fails("on", "--address", "127.0.0.1", "--port", String(httpPort)), /different HTTPS port/);
  const other = "[Unit]\nDescription=Another service\n";
  await writeFile(unit, other);
  assert.match(await fails(...start), /unrelated/);
  assert.match(await fails("off"), /unrelated/);
  assert.equal(await readFile(unit, "utf8"), other);
  await writeFile(unit, "");
  assert.match(await fails(...start), /unrelated/);
  await unlink(unit);
  await symlink(mobile, unit);
  assert.match(await fails(...start), /configuration file/);
  await unlink(unit);
  const output = await https(...start);
  const status = await https("status");
  assert.ok(status.includes(origin) && output.includes(pub));
  const ca = await readFile(pub, "utf8");
  const rootCert = new X509Certificate(ca);
  assert.ok(rootCert.ca && output.includes(rootCert.fingerprint256));
  for (const path of [dir, dirname(pub), secret]) assert.equal((await lstat(path)).mode & 0o077, 0);
  const exported = join(root, "aw-root-ca.crt");
  const certInfo = await https("cert", "--out", exported);
  assert.equal(await readFile(exported, "utf8"), ca);
  assert.match(await fails("cert", "--out", exported), /EEXIST/);
  assert.match(await fails("on", "--port", String(httpPort)), /already running/);
  await https("on");
  assert.equal(JSON.parse(await readFile(statePath + ".https", "utf8")).starts, 1);
  const publicOutput = output + status + ca + certInfo + await readFile(unit, "utf8");
  assert.doesNotMatch(publicOutput, /PRIVATE KEY|proxy\.invalid|\?token=/);
  assert.equal(publicOutput.includes(token), false);
  const url = new URL((await https("url")).trim());
  assert.equal(url.origin, origin);
  assert.equal(url.searchParams.get("token"), token);
  const headers = { authorization: "Bearer " + token, origin };
  const request = (path, options = {}) => new Promise((resolve, reject) => {
    get(origin + path, { ca, agent: false, signal: AbortSignal.timeout(3000), ...options }, res => {
      const peer = new X509Certificate(res.socket.getPeerCertificate().raw);
      res.resume();
      resolve({ status: res.statusCode, peer });
    }).on("error", reject);
  });
  await assert.rejects(request("/", { ca: undefined }), /certificate|issuer|verify/i);
  const first = await request("/");
  assert.equal(first.status, 200);
  assert.ok(first.peer.checkIP("127.0.0.1"));
  assert.equal(first.peer.checkIP("127.0.0.2"), undefined);
  assert.equal((await request("/api/runtime/config")).status, 401);
  assert.equal((await request("/api/runtime/config", { headers })).status, 200);
  assert.equal((await request("/api/runtime/config", { headers: { ...headers, origin: "https://other.invalid" } })).status, 403);
  async function socket(path, message) {
    const ws = new WebSocket(origin.replace("https", "wss") + path, { ca, origin });
    try {
      return await new Promise((resolve, reject) => {
        ws.on("error", reject);
        ws.on("open", () => { if (message) ws.send(JSON.stringify(message)); });
        ws.on("message", raw => resolve(JSON.parse(raw.toString())));
        ws.on("close", code => resolve(code));
        AbortSignal.timeout(3000).onabort = () => reject(new Error("WSS timed out"));
      });
    } finally { ws.terminate(); }
  }
  assert.equal(await socket("/ws/voice"), 1008);
  assert.equal(await socket("/ws"), 1008);
  assert.deepEqual(await socket("/ws/voice" + url.search, { type: "subscribe", preferences: { all: false, overrides: {} } }), { type: "ready" });
  assert.deepEqual(await socket("/ws" + url.search, { type: "subscribe.task", taskId: "sample" }), { type: "subscribed", taskId: "sample" });
  await https("off");
  await https("off");
  await assert.rejects(request("/"), /ECONNREFUSED/);
  assert.equal((await fetch("http://127.0.0.1:" + httpPort + "/api/runtime/config", { headers: { authorization: headers.authorization } })).status, 200);
  assert.ok((await https("cert")).includes(rootCert.fingerprint256));
  await rename(secret, secret + ".bak");
  assert.match(await fails(...start), /key is missing/);
  await rename(secret + ".bak", secret);
  await chmod(secret, 0o644);
  assert.match(await fails(...start), /configuration file/);
  await chmod(secret, 0o600);
  await https(...start);
  assert.notEqual((await request("/")).peer.fingerprint256, first.peer.fingerprint256);
  assert.equal(await readFile(pub, "utf8"), ca);
  await https("off");
  const occupied = createServer((_req, res) => res.end());
  await new Promise(done => occupied.listen(port, "127.0.0.1", done));
  try {
    assert.match(await fails(...start), /Could not verify/);
    assert.equal((await fetch("http://127.0.0.1:" + port)).status, 200);
  } finally { await new Promise(done => occupied.close(done)); }
  assert.equal(await readFile(mobile, "utf8"), originalMobile);
  console.log("LAN HTTPS passed: opt-in lifecycle, CA reuse, IP certificate trust, HTTP and WSS authentication, independent gateway and port conflicts.");
}

async function checkRestart(port, token, pid) {
  const response = await fetch('http://127.0.0.1:' + port + '/api/native-sessions/open', {
    method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + token},
    body: JSON.stringify({backendId:'codex', title:'Restart test', cwd:root}),
  });
  const task = await response.json();
  assert.ok(task.id, 'isolated session created');
  const wait = async (test, name) => {
    for (let n=0;n<150;n++) { if (test()) return; await new Promise(done=>setTimeout(done,40)); }
    throw new Error("Timeout waiting for " + name);
  };
  const layoutURL = port => 'http://127.0.0.1:' + port + '/api/sessions/' + task.id + '/shell/layout';
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const { created: extra } = await (await fetch(layoutURL(port), {
    method: 'POST', headers, body: JSON.stringify({ action: 'down', id: 'main' }),
  })).json();
  assert.ok(extra);
  async function connect(port) {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?token=' + token);
    const view = { terminal:'', shell:'', extra:'', ws, send(type,data,paneId) { ws.send(JSON.stringify({type,data,paneId,taskId:task.id,cols:100,rows:28})); } };
    ws.on('message', data => {
      const msg = JSON.parse(data);
      if (msg.type === 'terminal.output') view.terminal += msg.data;
      if (msg.type === 'shell.output') view[msg.paneId === extra ? 'extra' : 'shell'] += msg.data;
    });
    await new Promise((resolve,reject)=>{ ws.once('open',resolve); ws.once('error', reject); });
    view.send('terminal.open'); view.send('shell.open'); view.send('shell.open', undefined, extra);
    return view;
  }
  const first = await connect(port);
  await wait(() => first.terminal.includes(task.agentSessionId) && first.shell && first.extra, 'all three PTYs');
  first.send('shell.input', "printf 'split=%s\\n' $$\r", extra);
  await wait(() => /split=\d+/.test(first.extra), 'split Shell PID');
  const splitPID = first.extra.match(/split=(\d+)/)[1];
  first.send('terminal.input', 'AW_ACTIVITY approval\r');
  first.send('shell.input', "export AW_LIVE=still_here; printf 'before=%s\\n' $$; while [ ! -e finish-test ]; do sleep 0.1; done; printf 'after=%s:%s\\n' $$ \"$AW_LIVE\"\r");
  await wait(() => first.terminal.includes('Would you like') && /before=\d+/.test(first.shell), 'live process and approval');
  const shellPID = first.shell.match(/before=(\d+)/)[1];
  // Change a harmless response in the isolated package only. A restart must
  // load the changed HTTP handler, not just return a successful status.
  const bundle = await readFile(entry, 'utf8');
  const updated = bundle.replace('label: "Generic CLI fallback"', 'label: "Reloaded test gateway"');
  assert.ok(bundle !== updated, "the isolated package includes the test response");
  await writeFile(entry, updated);
  await command(['restart']);
  assert.equal((await state()).pid,pid);
  const config = await fetch('http://127.0.0.1:' + port + '/api/runtime/config', {headers:{authorization:'Bearer ' + token}});
  assert.ok((await config.json()).backendCommands.some(item => item.label === 'Reloaded test gateway'));
  assert.equal(first.ws.readyState, WebSocket.OPEN);
  const occupied = createServer();
  await new Promise(resolve => occupied.listen(0,'127.0.0.1',resolve));
  try {
    const result = await command(['restart','--port',String(occupied.address().port)],false);
    assert.match(result.stderr,/previous gateway/);
    assert.equal((await variables()).AGENT_WORKBENCH_PORT,String(port));
    assert.equal(first.ws.readyState,WebSocket.OPEN);
  } finally { occupied.close(); }
  return async nextPort => {
    const layout = await (await fetch(layoutURL(nextPort), { headers })).json();
    assert.equal(layout.tabs[0].second.id, extra);
    const second = await connect(nextPort);
    await wait(() => second.extra.includes('split=' + splitPID), 'second Shell replay after restart');
    second.send('shell.input', "printf 'split-after=%s\\n' $$\r", extra);
    await wait(() => first.extra.includes('split-after=' + splitPID), 'second Shell keeps PID after restart');
    assert.notEqual(shellPID, splitPID);
    assert.equal(second.shell.includes('split-after='), false);
    await wait(() => second.terminal.includes('Would you like') && second.shell.includes('before=' + shellPID), 'reattached terminal screens');
    await writeFile(join(root,'finish-test'),'done');
    await wait(() => [first,second].every(view => view.shell.includes('after=' + shellPID + ':still_here')), 'same shell, process and environment on both connections');
    first.send('terminal.input', 'AW_ACTIVITY working\r');
    await wait(() => [first,second].every(view => view.terminal.includes('Implementing sample')), 'unchanged CLI on both sockets');
    const log = await readFile(env.AGENT_WORKBENCH_TEST_CODEX_STATE + '.log','utf8');
    assert.equal(log.split('"tty.start"').length - 1, 1, 'gateway never relaunched the CLI');
    first.send('terminal.stop'); first.send('shell.stop'); first.send('shell.stop', undefined, extra);
    first.ws.close(); second.ws.close();
    console.log('Live restart passed: preserved PTYs, active command, approval, WebSockets, variables, port change and failed-bind rollback.');
  };
}
