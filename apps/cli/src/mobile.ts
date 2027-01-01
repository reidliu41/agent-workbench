import { childEnvironment } from "@agent-workbench/core";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rmdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { installGateway } from "./mobile-install.js";
import { atomicWrite, readOwned, userSystemctl, withServiceLock, type WorkbenchService } from "./service.js";

const name = "aw-tailscale.service";
const home = homedir();
const unit = join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "systemd/user", name);
const installDir = join(home, ".local/opt/aw-tailscale");
const binary = join(installDir, "aw-tailscale");
const state = join(home, ".local/state/aw-tailscale");
const node = join(state, "node");
const certs = join(node, "certs");
const ready = "Private HTTPS listener running";
const httpsSetup = "https://login.tailscale.com/admin/dns";
const exec = promisify(execFile);

// Accept the original standalone gateway only with its exact service definition.
// New installations use the managed AW listener and never start AW themselves.
const original = `[Unit]
Description=Agent Workbench private mobile access via Tailscale

[Service]
Type=simple
WorkingDirectory=%h/.local/state/aw-tailscale
ExecStart=%h/.local/opt/aw-tailscale/aw-tailscale
Environment=TS_NO_LOGS_NO_SUPPORT=true
UnsetEnvironment=TS_AUTHKEY TS_AUTH_KEY TSNET_FORCE_LOGIN TS_CONTROL_URL
UMask=0077
NoNewPrivileges=yes
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`;
const managed = "# Managed by Agent Workbench mobile\n" + original.replace("[Unit]\n",
  "[Unit]\nRequisite=agent-workbench.service\nAfter=agent-workbench.service\n");

type Action = "on" | "off" | "status" | "url" | "install" | "login" | "uninstall";
interface Options { duration?: string; yes?: boolean; purge?: boolean }

async function stat(path: string) {
  return lstat(path).catch(error => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function privateDirectory(path: string) {
  const info = await stat(path);
  if (info && (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077))) {
    throw new Error(`Unsafe mobile directory: ${path}. Expected a private directory owned by this user.`);
  }
}

const read = async (file: string) => (await readOwned(join(state, file), true)).trim();
const save = (file: string, value: string) => atomicWrite(join(state, file), value + "\n", 0o600);
async function remove(path: string) {
  await unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; });
}

async function inspect() {
  const result = await userSystemctl(["show", name, "--property=LoadState,FragmentPath,ActiveState,UnitFileState,DropInPaths"], true);
  const fields = Object.fromEntries(result.trim().split("\n").map(line => {
    const split = line.indexOf("=");
    return [line.slice(0, split), line.slice(split + 1)];
  }));
  const content = await readOwned(unit);
  const installed = content === original || content === managed;
  if (fields.DropInPaths || (fields.FragmentPath && fields.FragmentPath !== unit) ||
      (!installed && (await stat(unit) || fields.LoadState !== "not-found"))) {
    throw new Error("An unrelated or modified aw-tailscale.service exists. It has been left unchanged.");
  }
  const file = await stat(binary);
  if (file && (!installed || !file.isFile() || file.uid !== process.getuid?.() || (file.mode & 0o022))) {
    throw new Error("Unrecognized or unsafe mobile gateway executable. It has been left unchanged.");
  }
  return {
    installed, original: content === original, executable: !!file && !!(file.mode & 0o100),
    active: fields.ActiveState === "active", service: fields.ActiveState ?? "inactive",
    enabled: fields.UnitFileState?.startsWith("enabled") ?? false,
  };
}

function validAddress(raw: string) {
  return /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net\/mobile\/$/i.test(raw) ? raw : "";
}

async function lastAddress() {
  const cached = validAddress(await read("last-url"));
  if (cached) return cached;
  // Older gateways removed their URL on shutdown. Only consider an unambiguous
  // public certificate filename, without opening the node state or any key.
  const files = await readdir(certs).catch(error => {
    if (error.code === "ENOENT") return [] as string[];
    throw error;
  });
  const addresses = files.filter(file => file.endsWith(".crt"))
    .map(file => validAddress("https://" + file.slice(0, -4) + "/mobile/")).filter(Boolean);
  return addresses.length === 1 ? addresses[0] : "";
}

function target(host: string, port: number) {
  if (["0.0.0.0", "127.0.0.1", "localhost"].includes(host)) return "127.0.0.1:" + port;
  if (["::", "[::]", "::1", "[::1]"].includes(host)) return "[::1]:" + port;
  throw new Error("Mobile access requires a managed Workbench reachable on loopback. Check aw status.");
}

const secondsPerUnit: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
function durationSeconds(value?: string) {
  if (value === undefined) return 0;
  const match = /^([1-9]\d*)(s|m|h|d)$/.exec(value);
  const seconds = match && Number(match[1]) * secondsPerUnit[match[2]!]!;
  if (!seconds || !Number.isSafeInteger(seconds) || seconds > 2147483647) {
    throw new Error("Use a positive duration such as 30m, 2h or 1d.");
  }
  return seconds;
}

// systemd owns the one-shot timer. Stopping the gateway also cancels its
// timer, so an old deadline cannot disconnect a later session.
async function schedule(seconds: number) {
  const id = "aw-mobile-stop-" + randomUUID();
  try {
    await exec("systemd-run", ["--user", "--collect", "--unit=" + id, "--on-active=" + seconds + "s",
      "--timer-property=AccuracySec=1s", "--timer-property=PartOf=" + name,
      "systemctl", "--user", "stop", name], { env: childEnvironment(), timeout: 15000 });
  } catch {
    throw new Error("Could not schedule automatic disconnection. Check systemd-run --user.");
  }
  await save("deadline", new Date(Date.now() + seconds * 1000).toISOString());
}

async function report(action: "url" | "status", current: Awaited<ReturnType<typeof inspect>>, aw: WorkbenchService) {
  const status = current.active ? await read("status") : "";
  const address = status === ready ? validAddress(await read("url")) : "";
  const previous = address || await lastAddress();
  if (action === "url") {
    if (!previous) throw new Error("No saved mobile address yet. Run aw mobile on to finish setup.");
    if (!address) console.error("Offline. Last known address only. Run aw mobile on to connect.");
    console.log(previous);
    return;
  }
  const workbench = await aw.status();
  console.log("Workbench: " + workbench.state);
  console.log("Mobile gateway: " + (!current.installed ? "not installed" : !current.executable ? "missing executable" : current.service));
  console.log("Auto-start: " + (current.enabled ? "enabled" : "disabled"));
  if (current.active) {
    const login = status === "NeedsLogin";
    console.log("Tailscale: " + (login ? "login required (run aw mobile on)" : status.startsWith("Enable MagicDNS") || address ? "connected" : "connecting"));
    console.log("HTTPS: " + (address ? "listening" : status.startsWith("Enable MagicDNS") ? "enable MagicDNS and HTTPS at " + httpsSetup : "pending"));
    const deadline = await read("deadline");
    if (Number.isFinite(Date.parse(deadline))) console.log("Scheduled stop: " + new Date(deadline).toLocaleString());
  }
  if (previous) console.log((address ? "URL: " : "Last URL (offline): ") + previous);
}

async function waitForAddress() {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const status = await read("status");
    if (status === ready) {
      const address = validAddress(await read("url"));
      if (!address) throw new Error("The mobile gateway returned an invalid HTTPS address.");
      if (!(await inspect()).active) throw new Error("Mobile gateway stopped during startup.");
      await save("last-url", address);
      console.log("Private HTTPS is ready.\n" + address);
      return;
    }
    if (status === "NeedsLogin") {
      const login = await read("login.url");
      if (/^https:\/\/login\.tailscale\.com\/a\/[a-zA-Z0-9_-]+$/.test(login)) {
        console.log("Authorize aw-mobile in your browser. Keep this sign-in link private.\n" + login);
        console.log("The gateway will connect automatically. Then run aw mobile url.");
        return;
      }
    }
    if (status.startsWith("Enable MagicDNS")) {
      console.log("Enable MagicDNS and HTTPS certificates at " + httpsSetup);
      console.log("Certificate issuance publishes the device DNS name. Once enabled, run aw mobile url.");
      return;
    }
    if (status === "NeedsMachineAuth") {
      console.log("Approve aw-mobile in the Tailscale admin console, then run aw mobile url.");
      return;
    }
    if (status === "Stopped" || status === "Cannot start Tailscale" || status === "Waiting for private HTTPS") break;
    await pause(300);
  }
  throw new Error("Mobile HTTPS is not ready. Check aw mobile status or use aw mobile off to stop the gateway.");
}

async function ensureInstalled(current: Awaited<ReturnType<typeof inspect>>) {
  if (current.installed && !current.executable) throw new Error("Gateway binary missing. Run aw mobile uninstall, then aw mobile on.");
  if (current.installed) return;
  await installGateway(binary, unit, managed);
  const installed = await inspect();
  if (!installed.installed || !installed.executable || installed.original) throw new Error("Could not verify the installed mobile gateway.");
}

async function login(current: Awaited<ReturnType<typeof inspect>>) {
  // An active node owns its state. Reuse its sign-in request instead of creating a second node.
  if (current.active) return waitForAddress();
  if (current.original) throw new Error("This older gateway signs in with aw mobile on. For separate login, reinstall with aw mobile uninstall and aw mobile install.");
  if (current.service !== "inactive") throw new Error("Run aw mobile off before signing in separately.");
  await ensureInstalled(current);
  await mkdir(state, { recursive: true, mode: 0o700 });
  console.log("Checking device authorization. Keep this terminal open until sign-in completes.");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(binary, ["--login-only"], {
      cwd: state, env: { HOME: home, TS_NO_LOGS_NO_SUPPORT: "true" },
      stdio: ["ignore", "inherit", "ignore"], timeout: 300000,
    });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve() : reject(new Error("Device authorization did not complete. Retry aw mobile login.")));
  });
  console.log("Device authorized. Run aw mobile on when you need access.");
}

async function start(current: Awaited<ReturnType<typeof inspect>>, aw: WorkbenchService, seconds: number) {
  const workbench = await aw.status();
  if (workbench.state !== "active") throw new Error("Start the managed Workbench first with aw start.");
  const endpoint = target(workbench.host, workbench.port);
  if (current.original && endpoint !== "127.0.0.1:3031") {
    throw new Error("The original gateway uses port 3031. Run aw mobile uninstall without --purge, then aw mobile on to migrate.");
  }
  await ensureInstalled(current);
  if (!current.installed) {
    // The first build can take several minutes. Re-read both units before starting.
    const live = await aw.status();
    if (live.state !== "active" || target(live.host, live.port) !== endpoint) {
      throw new Error("Workbench stopped or changed its address during setup. Check aw status and retry.");
    }
  }
  if (current.active) {
    if (!current.original && await read("target") !== endpoint) throw new Error("Workbench address changed. Run aw mobile off, then aw mobile on.");
    if (seconds && await read("deadline")) throw new Error("A timer is already set. Run aw mobile off before changing it.");
  } else {
    await mkdir(state, { recursive: true, mode: 0o700 });
    for (const file of ["url", "login.url", "deadline", "status"]) await remove(join(state, file));
    if (!current.original) await save("target", endpoint);
    await userSystemctl(["start", name]);
  }
  if (seconds) {
    try {
      if (current.enabled) await userSystemctl(["disable", name]);
      await schedule(seconds);
    }
    catch (error) {
      if (!current.active) await userSystemctl(["stop", name]);
      throw error;
    }
    console.log("Scheduled stop in " + seconds + " seconds.");
  }
}

async function stop(current: Awaited<ReturnType<typeof inspect>>) {
  if (!current.installed) return;
  // Do not let a broken URL cache prevent disconnection.
  const address = current.active && validAddress(await read("url").catch(() => ""));
  if (current.service !== "inactive") await userSystemctl(["stop", name]);
  if (current.enabled) await userSystemctl(["disable", name]);
  if (address) await save("last-url", address).catch(() => console.error("Could not save the last mobile address."));
  await remove(join(state, "deadline"));
  if ((await inspect()).active) throw new Error("The mobile gateway is still running. Check systemctl --user status " + name);
}

async function confirmRemoval(options: Options) {
  if (options.yes) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Uninstall requires confirmation. Use --yes to proceed.");
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const detail = options.purge ? " and delete its local Tailscale identity" : " and keep its local identity";
    const answer = await input.question(`Remove ${binary} and ${unit}${detail}? [y/N] `);
    if (!/^y(es)?$/i.test(answer.trim())) throw new Error("Uninstall cancelled.");
  } finally { input.close(); }
}

async function uninstall(current: Awaited<ReturnType<typeof inspect>>, options: Options) {
  if (!current.installed && (!options.purge || !await stat(join(node, "tailscaled.state")))) {
    console.log("Mobile gateway is not installed.");
    return;
  }
  await confirmRemoval(options);
  if (current.installed) {
    await stop(current);
    await remove(unit);
    await remove(binary);
    await userSystemctl(["daemon-reload"]);
    await rmdir(installDir).catch(() => undefined); // Retain any manually installed sources or other files.
  }
  for (const file of ["url", "login.url", "target", "status"]) await remove(join(state, file));
  if (options.purge) {
    await remove(join(state, "last-url"));
    const files = await stat(certs) ? await readdir(certs) : [];
    for (const file of files) {
      if (file === "acme-account.key.pem" || /^[a-z0-9.-]+\.ts\.net\.(crt|key)$/i.test(file)) await remove(join(certs, file));
    }
    await remove(join(node, "tailscaled.state"));
    for (const path of [certs, node, state]) await rmdir(path).catch(() => undefined);
    console.log("Removed the local device identity. Remove the device separately from the Tailscale admin console.");
  } else console.log("Local Tailscale identity retained for reinstallation.");
  console.log("Mobile gateway uninstalled. Workbench was left running if active.");
}

export async function mobileCommand(action: Action, aw: WorkbenchService, options: Options = {}) {
  if (process.platform !== "linux") throw new Error("Mobile gateway management requires Linux with systemd --user.");
  const seconds = durationSeconds(options.duration);
  const check = async () => {
    for (const path of [installDir, state, node, certs]) await privateDirectory(path);
    return inspect();
  };
  if (action === "status" || action === "url") return report(action, await check(), aw);
  await withServiceLock(join(home, ".local/state/aw-tailscale.lock"), async () => {
    const current = await check();
    if (action === "install") {
      await ensureInstalled(current);
      console.log("Mobile gateway installed. Its running state is unchanged.");
      return;
    }
    if (action === "login") return login(current);
    if (action === "uninstall") return uninstall(current, options);
    if (action === "off") {
      await stop(current);
      console.log("Mobile access is off. Workbench and its sessions are unchanged.");
      return;
    }
    await start(current, aw, seconds);
  });
  // Release the management lock before waiting for network or human interaction.
  if (action === "on") await waitForAddress();
}
