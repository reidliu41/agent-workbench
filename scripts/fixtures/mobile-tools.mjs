#!/usr/bin/env node
// Isolated CLI tests. No system service, external network or real node identity.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
const tool = basename(process.argv[1]), args = process.argv.slice(2);
const buildTool = ["go", "curl", "tar"].includes(tool);
const home = buildTool ? join(process.cwd(), "../../../..") : process.env.AW_MOBILE_TEST_HOME;
assert.ok(home && basename(home).startsWith("aw-mobile-test-"));
assert.equal(process.env.HOME, buildTool ? process.cwd() : home);
const config = join(home, ".config/systemd/user");
const state = join(home, ".local/state/aw-tailscale");
const file = join(home, "service.json");
const info = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(info));
const url = "https://aw-mobile.example.ts.net/mobile/";
if (tool === "curl") {
  const arch = process.arch === "x64" ? "amd64" : process.arch;
  const archive = `go1.27.5.linux-${arch}.tar.gz`;
  assert.equal(args[0], "-q");
  for (const flag of ["--proto", "--proto-redir"]) assert.equal(args[args.indexOf(flag) + 1], "=https");
  assert.equal(args[args.indexOf("-o") + 1], archive);
  assert.equal(args.at(-1), "https://go.dev/dl/" + archive);
  info.downloads = (info.downloads ?? 0) + 1;
  save();
  if (info.badArchive) writeFileSync(archive, "invalid archive");
  else {
    console.error("PRIVATE_BUILD_ERROR");
    process.exit(1);
  }
} else if (tool === "tar") {
  info.extracted = true;
  save();
  throw new Error("Never extract an unverified archive");
} else if (tool === "go") {
  assert.equal(process.env.GOTOOLCHAIN, "local");
  if (args[0] === "env") console.log(info.goVersion || "go1.27.5");
  else if (args[0] === "build") {
    assert.ok(existsSync("go.sum") && existsSync("go.mod") && existsSync("main.go"));
    if (info.failBuild) {
      console.error("PRIVATE_BUILD_ERROR"); process.exit(1);
    }
    writeFileSync("aw-tailscale", `#!/bin/sh
set -eu
test "$1" = --login-only
test "$PWD" = "$HOME/.local/state/aw-tailscale"
test "$TS_NO_LOGS_NO_SUPPORT" = true
test -z "\${TS_AUTHKEY:-}"
test ! -e target
echo "Isolated login"
`);
    info.builds++;
    save();
  } else assert.equal(args[0], "mod");
} else if (tool === "systemd-run") {
  assert.equal(args[0], "--user");
  assert.deepEqual(args.slice(-4), ["systemctl", "--user", "stop", "aw-tailscale.service"]);
  assert.ok(args.includes("--timer-property=PartOf=aw-tailscale.service"));
  if (info.failTimer) process.exit(1);
  info.timer = args.find(a => a.startsWith("--on-active="));
  save();
} else {
  assert.equal(tool, "systemctl");
  assert.equal(args.shift(), "--user");
  const command = args.shift(), name = args.shift();
  if (command === "daemon-reload") process.exit(0);
  const aw = name === "agent-workbench.service";
  assert.ok(aw || name === "aw-tailscale.service");
  if (command === "show") {
    const path = join(config, name);
    const exists = existsSync(path);
    const active = aw ? info.aw : info.active;
    console.log("LoadState=" + (exists ? "loaded" : "not-found"));
    console.log("FragmentPath=" + (exists ? path : ""));
    console.log("ActiveState=" + (active ? "active" : "inactive"));
    console.log("UnitFileState=" + (info.enabled ? "enabled" : "disabled"));
    if (!exists) process.exit(4);
  } else {
    assert.ok(!aw, "a mobile command must never change AW");
    if (command === "start") {
      assert.ok(existsSync(join(home, ".local/opt/aw-tailscale/aw-tailscale")));
      info.starts++;
      info.active = true;
      const record = (key, value) => writeFileSync(join(state, key), value, { mode: 0o600 });
      if (info.login) {
        record("status", "NeedsLogin");
        record("login.url", "https://login.tailscale.com/a/testOnly");
      } else if (info.dns) record("status", "Enable MagicDNS and HTTPS certificates at https://login.tailscale.com/admin/dns");
      else {
        record("status", "Private HTTPS listener running");
        record("url", url);
      }
    } else if (command === "stop") {
      info.active = false;
      delete info.timer;
      for (const key of ["url","login.url"]) rmSync(join(state,key), { force: true });
    } else if (command === "disable") info.enabled = false;
    else throw new Error("Unexpected operation: " + command);
    save();
  }
}
