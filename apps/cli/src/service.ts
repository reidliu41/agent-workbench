import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, watch } from "node:fs";
import { chmod, lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { createLocalToken, sanitizedChildEnv } from "@agent-workbench/core";
import { createAccessUrls } from "@agent-workbench/server";

const exec = promisify(execFile);
const unitName = "agent-workbench.service";
const marker = "# Managed by Agent Workbench";
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
export interface ServiceOptions { host?: string; port?: number; cold?: boolean }
export interface ServiceStatus { state: string; substate: string; pid: number; installed: boolean; host: string; port: number }

// Background management delegates process ownership to the user's service
// manager. Never locate or terminate a server by its port or a stale PID file.
export class WorkbenchService {
  private readonly directory = join(homedir(), ".agent-workbench");
  private readonly envPath = join(this.directory, "gateway-service.env");
  private readonly control = join(this.directory, "gateway-reload");
  private readonly unitPath = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user", unitName);
  constructor(private readonly entry: string) {}

  async status(): Promise<ServiceStatus> {
    const result = await this.systemctl(["show", unitName, "--property=LoadState,ActiveState,SubState,MainPID,FragmentPath"], true);
    const values = Object.fromEntries(result.split("\n").filter((line) => line.includes("=")).map((line) => { const index = line.indexOf("="); return [line.slice(0, index), line.slice(index + 1)]; }));
    const installed = values.LoadState !== "not-found" && Boolean(values.LoadState);
    if (installed && values.FragmentPath && resolve(values.FragmentPath) !== resolve(this.unitPath)) throw new Error("A service with this name exists outside the user configuration directory. Manage it with systemctl instead.");
    const content = await this.unit();
    const env = await this.environment();
    const host = this.argument(content, "host") ?? env.AGENT_WORKBENCH_HOST ?? "127.0.0.1";
    const port = servicePort(this.argument(content, "port") ?? env.AGENT_WORKBENCH_PORT ?? "3030");
    return { state: values.ActiveState ?? "inactive", substate: values.SubState ?? "dead", pid: Number(values.MainPID) || 0, installed, host, port };
  }

  async start(options: ServiceOptions = {}): Promise<ServiceStatus> {
    return this.lock(async () => {
      const current = await this.status();
      if (current.state === "active" || current.state === "activating") {
        if (options.host !== undefined && options.host !== current.host || options.port !== undefined && options.port !== current.port) throw new Error("Workbench is already running with a different address. Use aw restart with the new --host/--port to change it.");
        return this.waitFor("active");
      }
      await this.prepare(options, current);
      await this.systemctl(["start", unitName]);
      return this.started();
    });
  }

  async stop(): Promise<ServiceStatus> {
    return this.lock(async () => {
      const current = await this.status();
      if (!current.installed) return current;
      await this.systemctl(["stop", unitName]);
      return this.waitFor("inactive");
    });
  }

  async restart(options: ServiceOptions = {}): Promise<ServiceStatus> {
    return this.lock(async () => {
      const current = await this.status();
      if (!options.cold && (current.state === "active" || current.state === "activating")) {
        if (current.pid <= 0) throw new Error("The Workbench service has no live main process. Run aw restart --cold.");
        const unit = await this.unit();
        if (!this.isManagedUnit(unit)) {
          throw new Error("This running service cannot preserve sessions yet. Once its CLI and Shell work can stop, run aw restart --cold once to enable session-preserving restarts.");
        }
        const previous = await this.readOwned(this.envPath, true);
        try {
          await this.prepare(options, current);
          await this.requestReload(current.pid);
        } catch (error) {
          await this.atomicWrite(this.envPath, previous, 0o600);
          throw error;
        }
        // Do not use started(): its failure path stops the entire service.
        return this.waitFor("active");
      }
      await this.prepare(options, current);
      await this.systemctl(["restart", unitName]);
      return this.started();
    });
  }

  // Local, owner-only rendezvous. There is no restart route on the network.
  // A new request cannot target a later process or supply an executable path.
  private async controlDirectory(): Promise<void> {
    await mkdir(this.control, { recursive: true, mode: 0o700 });
    const info = await lstat(this.control);
    const uid = process.getuid?.();
    if (!info.isDirectory() || (uid !== undefined && info.uid !== uid) || (info.mode & 0o077)) {
      throw new Error("Workbench needs a private service control directory.");
    }
  }

  private async requestReload(pid: number): Promise<void> {
    if (!Number.isSafeInteger(pid) || pid < 1) throw new Error("The Workbench service has no live main process.");
    await this.controlDirectory();
    const id = randomUUID();
    const request = join(this.control, "request");
    const result = join(this.control, "result");
    await this.atomicWrite(request, JSON.stringify({ id, pid }), 0o600);
    try {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const reply = await this.readOwned(result, true);
        if (reply === id + ":ok") return;
        if (reply === id + ":error") throw new Error("The new gateway could not start. The previous gateway and its sessions are still running. Check the build and bind address.");
        await pause(100);
      }
      throw new Error("Gateway restart was not confirmed. No processes were stopped. Check aw status.");
    } finally {
      await unlink(request).catch(() => undefined);
      await unlink(result).catch(() => undefined);
    }
  }

  async watchRestarts(
    reload: (host: string, port: number, current: () => Promise<boolean>) => Promise<void>,
  ) {
    await this.controlDirectory();
    const request = join(this.control, "request");
    let last = "";
    const handle = async () => {
      const data = await this.readOwned(request, true);
      if (!data || data === last) return;
      let input: { id?: unknown; pid?: unknown };
      try {
        input = JSON.parse(data) as { id?: unknown; pid?: unknown };
      } catch {
        return;
      }
      if (typeof input.id !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.id) ||
          input.pid !== process.pid) return;
      const id = input.id;
      last = data;
      const current = async () => {
        try {
          return (await this.readOwned(request, true)) === data;
        } catch {
          return false;
        }
      };
      let outcome = "error";
      try {
        const env = await this.environment();
        if (env.AGENT_WORKBENCH_TOKEN !== process.env.AGENT_WORKBENCH_TOKEN) {
          throw new Error("Token change requires a cold restart.");
        }
        if (!env.AGENT_WORKBENCH_HOST) throw new Error("The service has no saved bind address.");
        await reload(env.AGENT_WORKBENCH_HOST, servicePort(env.AGENT_WORKBENCH_PORT ?? "3030"), current);
        outcome = "ok";
      } catch {
        console.error("Workbench could not activate the new gateway. Existing sessions were kept.");
      }
      if (await current()) await this.atomicWrite(join(this.control, "result"), id + ":" + outcome, 0o600);
    };
    let pending = Promise.resolve();
    const watcher = watch(this.control, { persistent: false }, (_, file) => {
      if (file === "request") pending = pending.then(handle).catch(() => console.error("Could not process the local gateway restart request."));
    });
    watcher.on("error", () => watcher.close());
    try {
      // Avoid a startup race when a request arrived before the watcher opened.
      await handle();
    } catch {
      // A stale request is ignored. The next owned request can still proceed.
    }
    return watcher;
  }

  async urls(): Promise<string[]> {
    const status = await this.status();
    if (status.state !== "active") throw new Error("Workbench is not running. Start it with aw start.");
    const env = await this.environment();
    if (!env.AGENT_WORKBENCH_TOKEN) throw new Error("The service has no saved access token. Restart it with aw restart to initialize one.");
    return createAccessUrls(status.host, status.port, env.AGENT_WORKBENCH_TOKEN).all;
  }

  private async systemctl(args: string[], allowMissing = false): Promise<string> {
    if (process.platform !== "linux") throw new Error("Background management currently requires Linux with systemd --user. Use aw serve for a foreground server on this platform.");
    try { return (await exec("systemctl", ["--user", ...args], { timeout: 30000, maxBuffer: 1024 * 1024, env: sanitizedChildEnv() })).stdout; }
    catch (error) {
      const result = error as { stdout?: string };
      if (allowMissing && result.stdout?.includes("LoadState=not-found")) return result.stdout;
      throw new Error(`Could not ${args[0]} the Workbench user service. Check that systemd --user is available; aw serve can run in the foreground.`);
    }
  }

  private async unit(): Promise<string> {
    const content = await this.readOwned(this.unitPath);
    if (!content) return "";
    const legacy = /^Description=Agent Workbench[^\n]*$/m.test(content) && /^ExecStart=.*\/dist\/cli\/index\.js["']?\s+serve(?:\s|$)/m.test(content);
    if (!content.startsWith(marker) && !legacy) throw new Error("An unrelated user service already uses the Workbench service name. It has been left unchanged.");
    // Existing custom environment files must not be silently replaced.
    const environmentFiles = [...content.matchAll(/^EnvironmentFile=(.+)$/gm)].map((match) => match[1]!.trim());
    if (environmentFiles.some((file) => file !== this.envPath && file !== quoteUnit(this.envPath))) throw new Error("This service uses a custom EnvironmentFile. Keep managing it with systemctl or migrate its settings explicitly.");
    return content;
  }

  private isManagedUnit(content: string): boolean {
    const expected = `${quoteUnit(this.entry, true)} serve --managed`;
    return content.split("\n").some((line) => line.startsWith("ExecStart=") && line.endsWith(expected));
  }

  private async environment(): Promise<Record<string, string>> {
    const content = await this.readOwned(this.envPath, true), values: Record<string, string> = {};
    for (const raw of content.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const index = line.indexOf("=");
      if (index < 1) throw new Error("The private service environment has an invalid entry. It has been left unchanged.");
      const key = line.slice(0, index), rawValue = line.slice(index + 1);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error("The private service environment has an invalid variable name.");
      let value: unknown = rawValue;
      if (rawValue.startsWith('"')) { try { value = JSON.parse(rawValue); } catch { throw new Error("The private service environment contains unsupported quoting. It has been left unchanged."); } }
      else if (rawValue.startsWith("'")) { if (!rawValue.endsWith("'")) throw new Error("The private service environment has an invalid quoted value."); value = rawValue.slice(1, -1); }
      if (typeof value !== "string" || /[\0\r\n]/.test(value)) throw new Error("The private service environment has an invalid value.");
      values[key] = value;
    }
    return values;
  }

  private async readOwned(path: string, privateFile = false): Promise<string> {
    let info;
    try { info = await lstat(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }
    if (!info.isFile() || info.uid !== process.getuid?.() || info.size > 65536 || privateFile && (info.mode & 0o077)) throw new Error("A service configuration file is not a regular file owned privately by the current user. It has been left unchanged.");
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const current = await handle.stat();
      if (!current.isFile() || current.uid !== process.getuid?.() || current.size > 65536 || privateFile && (current.mode & 0o077)) throw new Error("The service configuration changed while it was being read.");
      return await handle.readFile("utf8");
    } finally { await handle.close(); }
  }

  private argument(content: string, flag: string): string | undefined {
    const line = content.split("\n").find((line) => line.startsWith("ExecStart="));
    const value = line?.match(new RegExp(`(?:^|\\s)--${flag}\\s+("[^"\\n]+"|[^\\s]+)`))?.[1];
    return value?.startsWith('"') ? JSON.parse(value) : value;
  }

  private async prepare(options: ServiceOptions, previous: ServiceStatus): Promise<void> {
    if (!this.entry.endsWith(".js")) throw new Error("Build the packaged CLI before installing a background service: npm run build:package.");
    const host = options.host ?? (previous.installed ? previous.host : process.env.AGENT_WORKBENCH_HOST ?? previous.host);
    if (!host || !/^[A-Za-z0-9_.:[\]-]+$/.test(host)) throw new Error("Choose a valid host address without whitespace or control characters.");
    const port = servicePort(options.port ?? (previous.installed ? previous.port : process.env.AGENT_WORKBENCH_PORT ?? previous.port));
    const env = await this.environment();
    for (const key of ["PATH", "SHELL", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "GEMINI_CLI_COMMAND", "CODEX_CLI_COMMAND", "CLAUDE_CODE_COMMAND", "OPENCODE_CLI_COMMAND", "OPENCODE_CONFIG_DIR", "OPENCODE_DB", "HERMES_CLI_COMMAND", "HERMES_HOME", "QWEN_CODE_COMMAND", "COPILOT_CLI_COMMAND", ...Object.keys(process.env).filter((key) => /^AGENT_WORKBENCH_[A-Za-z0-9_]+$/.test(key))]) {
      if (env[key] === undefined && process.env[key] !== undefined) env[key] = process.env[key]!;
    }
    env.AGENT_WORKBENCH_TOKEN ||= createLocalToken();
    env.AGENT_WORKBENCH_HOST = host;
    env.AGENT_WORKBENCH_PORT = String(port);
    const content = await this.unit();
    const execLine = `ExecStart=${quoteUnit(process.execPath, true)} ${quoteUnit(this.entry, true)} serve --managed`;
    let unit: string;
    if (content) {
      unit = content.replace(/^ExecStart=.*$/m, execLine);
      if (!/^EnvironmentFile=/m.test(unit)) unit = unit.replace(/^\[Service\]$/m, `[Service]\nEnvironmentFile=${quoteUnit(this.envPath)}`);
      if (!unit.startsWith(marker)) unit = marker + "\n" + unit;
    } else {
      unit = `${marker}\n[Unit]\nDescription=Agent Workbench local gateway\nAfter=network.target\n\n[Service]\nType=simple\nEnvironmentFile=${quoteUnit(this.envPath)}\n${execLine}\nRestart=on-failure\nRestartSec=2\nStandardOutput=null\nStandardError=journal\n\n[Install]\nWantedBy=default.target\n`;
    }
    const lines = Object.entries(env).map(([key, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error("Service environment contains an invalid variable name.");
      if (/[\0\r\n]/.test(value)) throw new Error("Service environment values cannot contain newlines or null characters.");
      return `${key}=${JSON.stringify(value)}`;
    });
    await this.atomicWrite(this.envPath, lines.join("\n") + "\n", 0o600);
    await this.atomicWrite(this.unitPath, unit, 0o644);
    await this.systemctl(["daemon-reload"]);
  }

  private async atomicWrite(path: string, content: string, mode: number): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temp = path + "." + randomUUID() + ".tmp";
    try {
      const handle = await open(temp, "wx", mode);
      try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
      await chmod(temp, mode);
      await rename(temp, path);
    }
    finally { await unlink(temp).catch(() => undefined); }
  }

  private async waitFor(expected: "active" | "inactive"): Promise<ServiceStatus> {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const state = await this.status();
      if (state.state === expected && (expected === "inactive" || await this.ready(state))) return state;
      if (expected === "active" && state.state === "failed") break;
      await pause(200);
    }
    throw new Error(`The Workbench service did not become ${expected}. Check systemctl --user status ${unitName}.`);
  }

  private async started(): Promise<ServiceStatus> {
    try { return await this.waitFor("active"); }
    catch (error) {
      // An occupied port must not leave our failed unit in a restart loop.
      // Only stop the named unit we just started, never the port's owner.
      await this.systemctl(["stop", unitName]).catch(() => undefined);
      throw error;
    }
  }

  private async ready(state: ServiceStatus): Promise<boolean> {
    const env = await this.environment();
    if (!env.AGENT_WORKBENCH_TOKEN) return false;
    let host = state.host === "0.0.0.0" ? "127.0.0.1" : state.host === "::" || state.host === "[::]" ? "::1" : state.host;
    if (host.includes(":") && !host.startsWith("[")) host = `[${host}]`;
    try {
      const response = await fetch(`http://${host}:${state.port}/api/runtime/config`, { headers: { authorization: `Bearer ${env.AGENT_WORKBENCH_TOKEN}` }, signal: AbortSignal.timeout(1500) });
      if (!response.ok) { await response.body?.cancel(); return false; }
      const config = await response.json() as { host?: string; port?: number; security?: { tokenSource?: string } };
      if (config.host !== state.host || config.port !== state.port || config.security?.tokenSource !== "environment") return false;
      const unauthenticated = await fetch(`http://${host}:${state.port}/api/runtime/config`, { signal: AbortSignal.timeout(1500) });
      await unauthenticated.body?.cancel();
      return unauthenticated.status === 401;
    } catch { return false; }
  }

  private async lock<T>(action: () => Promise<T>): Promise<T> {
    if (process.platform !== "linux") throw new Error("Background management currently requires Linux with systemd --user. Use aw serve on this platform.");
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, "gateway-service.lock");
    let handle;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      try {
        const opened = await open(path, "wx", 0o600);
        try {
          await opened.writeFile(String(process.pid));
        } catch (writeError) {
          await opened.close().catch(() => undefined);
          await unlink(path).catch(() => undefined);
          throw writeError;
        }
        handle = opened;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const owner = await this.readOwned(path, true).catch(() => "");
        if (/^[1-9][0-9]*$/.test(owner)) {
          try { process.kill(Number(owner), 0); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") await unlink(path).catch(() => undefined); }
        }
        await pause(100);
      }
    }
    if (!handle) throw new Error("Another Workbench management command is still running. Try again after it finishes.");
    try { return await action(); } finally { await handle.close(); await unlink(path).catch(() => undefined); }
  }
}

export function servicePort(value: string | number): number {
  if (!/^[0-9]+$/.test(String(value))) throw new Error("Port must be an integer between 1 and 65535.");
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("Port must be an integer between 1 and 65535.");
  return port;
}

function quoteUnit(value: string, expandEnvironment = false): string {
  if (/[\0\r\n]/.test(value)) throw new Error("Service paths cannot contain control characters.");
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%");
  return '"' + (expandEnvironment ? escaped.replace(/\$/g, () => "$$") : escaped) + '"';
}
