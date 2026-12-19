#!/usr/bin/env node
// Temporary systemd substitute for CLI lifecycle tests. It starts the actual
// packaged gateway but only under a fictional, isolated user profile.
import { readFile, writeFile, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
let statePath = process.env.AGENT_WORKBENCH_TEST_SYSTEMCTL_STATE;
if (!statePath || !process.env.HOME || !process.env.XDG_CONFIG_HOME) throw new Error("An isolated test profile is required.");
const args = process.argv.slice(2);
if (args.shift() !== "--user") throw new Error("Only the user service may be controlled.");
const command = args.shift();
const https = args[0] === "aw-https.service";
if (https) statePath += ".https";
const unit = join(process.env.XDG_CONFIG_HOME, "systemd/user", https ? "aw-https.service" : "agent-workbench.service");
const environment = join(process.env.HOME, ".agent-workbench/gateway-service.env");
let state;
try { state = JSON.parse(await readFile(statePath, "utf8")); } catch { state = { running: false, starts: 0, calls: [] }; }
if (state.fail) { console.error("PRIVATE_TEST_FAILURE_DETAILS"); process.exit(1); }
state.calls.push(command);
const save = () => writeFile(statePath, JSON.stringify(state));
async function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    const content = await readFile(`/proc/${pid}/stat`, "utf8");
    return content.slice(content.lastIndexOf(")") + 2).split(" ")[0] !== "Z";
  } catch { return false; }
}
async function stop() {
  if (state.running && await alive(state.pid)) {
    process.kill(-state.pid, "SIGTERM");
    for (let n = 0; n < 60 && await alive(state.pid); n++) await new Promise((done) => setTimeout(done, 50));
    if (await alive(state.pid)) throw new Error("The temporary gateway did not stop.");
  }
  state.running = false;
}
if (command === "show") {
  const exists = await stat(unit).then(() => true, () => false);
  const running = state.running && await alive(state.pid);
  console.log(`LoadState=${exists ? "loaded" : "not-found"}\nActiveState=${running ? "active" : state.running ? "failed" : "inactive"}\nSubState=${running ? "running" : "dead"}\nMainPID=${running ? state.pid : 0}\nFragmentPath=${exists ? unit : ""}`);
} else if (command === "daemon-reload") {
  // Configuration is read on the next start.
} else if (command === "stop") {
  await stop();
} else if (command === "start" || command === "restart") {
  if (command === "restart") await stop();
  if (!state.running || !await alive(state.pid)) {
    const content = await readFile(unit, "utf8");
    const line = content.split("\n").find((line) => line.startsWith("ExecStart="));
    const words = line.slice(10).match(/"(?:[^"\\]|\\.)*"|[^\s]+/g).map((part) => (part.startsWith('"') ? JSON.parse(part) : part).replaceAll("%%", "%").replaceAll("$$", "$"));
    const variables = https ? {} : Object.fromEntries((await readFile(environment, "utf8")).trim().split("\n").map((line) => { const i = line.indexOf("="); return [line.slice(0, i), JSON.parse(line.slice(i + 1))]; }));
    const child = spawn(words[0], words.slice(1), { env: { ...process.env, ...variables }, stdio: "ignore", detached: true });
    state.pid = child.pid; state.running = true; state.starts++;
    child.unref();
  }
} else throw new Error("Unexpected systemctl operation: " + command);
await save();
