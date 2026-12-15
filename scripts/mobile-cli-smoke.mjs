import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

if (process.platform !== "linux") {
  console.log("Mobile user services require Linux. Skipping.");
  process.exit(0);
}

const exec = promisify(execFile);
const home = await mkdtemp(join(tmpdir(), "aw-mobile-test-"));
const bin = join(home, "bin");
const state = join(home, ".local/state/aw-tailscale");
const config = join(home, ".config");
const unit = join(config, "systemd/user/aw-tailscale.service");
const awUnit = join(dirname(unit), "agent-workbench.service");
const binary = join(home, ".local/opt/aw-tailscale/aw-tailscale");
const node = join(state, "node");
const identity = join(node, "tailscaled.state");
const envFile = join(home, ".agent-workbench/gateway-service.env");
const snapshot = join(home, "service.json");
const address = "https://aw-mobile.example.ts.net/mobile/";
const cli = fileURLToPath(new URL("../dist/cli/index.js", import.meta.url));
const env = { PATH: bin, HOME: home, XDG_CONFIG_HOME: config,
  AW_MOBILE_TEST_HOME: home, DBUS_SESSION_BUS_ADDRESS: "unix:path=" + home + "/unavailable", XDG_RUNTIME_DIR: home };
const read = path => readFile(path, "utf8");
const info = async () => JSON.parse(await read(snapshot));
const change = async values => writeFile(snapshot, JSON.stringify({ ...await info(), ...values }));
const missing = path => assert.rejects(lstat(path), { code: "ENOENT" });
const put = (path, value) => writeFile(path, value, { mode: 0o600 });
async function run(args, failure = false) {
  const result = await exec(process.execPath, [cli, "mobile", ...args.split(" ")], { env, timeout: 20000 })
    .catch(error => {
      assert.ok(failure && error.code === 1, error.message);
      return error;
    });
  if (failure) assert.equal(result.code, 1, args + " unexpectedly succeeded");
  const output = result.stdout + result.stderr;
  assert.doesNotMatch(output, /PRIVATE_(TEST|BUILD)/);
  return output;
}
try {
  for (const dir of [bin, dirname(unit), dirname(envFile)]) await mkdir(dir, { recursive: true, mode: 0o700 });
  await symlink(process.execPath, join(bin, "node"));
  for (const tool of ["systemctl", "systemd-run", "curl", "tar"]) {
    await copyFile(new URL("./fixtures/mobile-tools.mjs", import.meta.url), join(bin, tool));
    await chmod(join(bin, tool), 0o700);
  }
  const originalAW = "# Managed by Agent Workbench\n[Service]\nExecStart=/example/aw serve\n";
  const originalEnv = 'AGENT_WORKBENCH_TOKEN="PRIVATE_TEST_TOKEN"\nAGENT_WORKBENCH_PORT="41234"\n';
  await put(awUnit, originalAW);
  await put(envFile, originalEnv);
  await put(snapshot, JSON.stringify({ builds: 0, starts: 0, aw: false }));
  for (const command of ["on", "off", "status", "url", "install", "login", "uninstall"]) assert.ok((await run("--help")).includes(command));
  assert.match(await run("status"), /not installed/);
  assert.match(await run("url", true), /No saved/);
  await run("off");
  assert.match(await run("on", true), /aw start/);
  await change({ aw: true, failBuild: true });
  assert.match(await run("on --duration 0h", true), /duration/);
  const canDownload = ["x64", "arm64"].includes(process.arch);
  for (const command of ["install", "login", "on"]) {
    const failure = await run(command, true);
    assert.match(failure, canDownload ? /Could not download Go/ : /Automatic Go setup is unavailable/);
    assert.match(failure, /Install Go 1\.27\.5.*go\.dev\/doc\/install.*without Go/);
  }
  assert.equal((await info()).downloads ?? 0, canDownload ? 3 : 0);
  await missing(unit); await missing(binary);
  await copyFile(new URL("./fixtures/mobile-tools.mjs", import.meta.url), join(bin, "go"));
  await chmod(join(bin, "go"), 0o700);
  await change({ goVersion: "go1.27.4", badArchive: true });
  const failed = await run("install", true);
  assert.match(failed, /Install Go 1\.27\.5/);
  if (canDownload) assert.match(failed, /Could not verify the Go archive/);
  assert.equal((await info()).extracted, undefined);
  assert.deepEqual(await readdir(dirname(binary)), []);
  await missing(unit);
  await change({ goVersion: "go1.27.10" });
  assert.match(await run("on", true), /build failed/);
  await missing(unit); await missing(binary);
  await change({ failBuild: false, login: true, goVersion: "go1.27.5" });
  assert.match(await run("on"), /login.tailscale.com\/a\/testOnly/);
  assert.match(await run("login"), /login.tailscale.com\/a\/testOnly/);
  assert.doesNotMatch(await run("status"), /testOnly/);
  assert.match(await run("status"), /login required/);
  assert.equal((await read(join(state, "target"))).trim(), "127.0.0.1:41234");
  assert.equal((await lstat(binary)).mode & 0o777, 0o700);
  assert.equal((await lstat(state)).mode & 0o777, 0o700);
  const service = await read(unit);
  assert.match(service, /Requisite=agent-workbench.service/);
  await run("off");
  await change({ login: false, dns: true });
  assert.match(await run("on"), /MagicDNS/);
  await run("off");
  await change({ dns: false, failTimer: true });
  assert.match(await run("on --duration 2h", true), /Could not schedule/);
  assert.equal((await info()).active, false);
  await change({ failTimer: false });
  await Promise.all([run("on --duration 2h"), run("on")]);
  assert.equal((await info()).timer, "--on-active=7200s");
  assert.match(await run("status"), /Scheduled stop/);
  assert.match(await run("on --duration 30m", true), /already set/);
  assert.equal((await run("url")).trim(), address);
  assert.equal((await info()).starts, 4);
  assert.equal((await info()).builds, 1);
  await put(join(state, "url"), address + "?token=PRIVATE_TEST_TOKEN");
  assert.match(await run("url"), /Offline/);
  await put(join(state, "url"), address);
  await change({ enabled: true });
  await run("off"); await run("off");
  assert.equal((await info()).enabled, false);
  assert.equal((await info()).timer, undefined);
  assert.match(await run("url"), /Offline/);
  assert.ok((await run("url")).includes(address));
  // Existing standalone service: discover a previous URL from a certificate
  // filename, reuse the original service and never replace its credentials.
  await mkdir(join(node, "certs"), { recursive: true, mode: 0o700 });
  await put(identity, "PRIVATE_TEST_IDENTITY");
  await put(join(node, "certs/aw-mobile.example.ts.net.crt"), "public certificate");
  await unlink(join(state, "last-url"));
  const legacy = service.split("\n").filter(line => !/^(# Managed|Requisite=|After=)/.test(line)).join("\n");
  await put(unit, legacy);
  assert.ok((await run("url")).includes(address));
  assert.match(await run("login", true), /older gateway/);
  assert.match(await run("on", true), /3031/);
  await put(envFile, originalEnv.replace("41234", "3031"));
  await run("on"); await run("off");
  assert.equal(await read(unit), legacy);
  assert.equal((await info()).builds, 1);
  await put(envFile, originalEnv);
  await put(unit, "[Service]\nExecStart=/bin/sleep 10\n");
  for (const cmd of ["on", "off", "uninstall --yes"]) assert.match(await run(cmd, true), /unrelated/);
  await unlink(unit);
  await symlink(awUnit, unit);
  assert.match(await run("uninstall --yes", true), /not a regular file/);
  await unlink(unit);
  await put(unit, service);
  assert.match(await run("uninstall", true), /confirmation/);
  await run("uninstall --yes");
  await missing(unit); await missing(binary);
  assert.equal(await read(identity), "PRIVATE_TEST_IDENTITY");
  await change({ aw: false });
  await run("install"); await run("install");
  await unlink(join(bin, "go"));
  env.TS_AUTHKEY = "PRIVATE_TEST_KEY";
  assert.match(await run("login"), /Isolated login[\s\S]*Device authorized/);
  assert.equal((await info()).active, false);
  await missing(join(state, "target"));
  await change({ aw: true });
  await run("on");
  assert.equal((await info()).builds, 2);
  assert.equal((await info()).downloads ?? 0, canDownload ? 4 : 0);
  await put(join(node, "unrelated"), "keep");
  await run("uninstall --purge --yes");
  await missing(identity); await missing(unit); await missing(binary);
  assert.equal(await read(join(node, "unrelated")), "keep");
  assert.equal(await read(envFile), originalEnv);
  assert.equal(await read(awUnit), originalAW);
  assert.equal((await info()).aw, true);
  console.log("Mobile CLI passed: Go fallback, archive integrity, setup, login, HTTPS, timer, URL cache, existing installation, recovery, uninstall, privacy and AW isolation.");
} finally {
  await rm(home, { recursive: true, force: true });
}
