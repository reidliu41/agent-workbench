import { lstat, mkdir } from "node:fs/promises";
import { get } from "node:https";
import { createConnection, isIPv4 } from "node:net";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createServer } from "node:tls";
import { directory, ensureAuthority, issueCertificate, privateDirectory, publicCA, showCA } from "./https-cert.js";
import { atomicWrite, quoteUnit, readOwned, servicePort, userSystemctl, withServiceLock, type WorkbenchService } from "./service.js";

const name = "aw-https.service";
const unit = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd/user", name);
type Endpoint = { address: string; port: number };
type Action = "on" | "off" | "url" | "cert" | "status";
const base = ({ address, port }: Endpoint) => `https://${address}:${port}/`;

function privateIP(ip: string) {
  return isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
}

function bindAddress(explicit?: string) {
  if (explicit === "127.0.0.1") return explicit;
  const candidates = new Set<string>();
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    if (!explicit && /^(?:docker|veth|br-|virbr|tailscale|tun|tap|wg|vmnet|vboxnet)/.test(name)) continue;
    for (const entry of entries ?? []) {
      if (!entry.internal && privateIP(entry.address)) candidates.add(entry.address);
    }
  }
  if (explicit && candidates.has(explicit)) return explicit;
  if (!explicit && candidates.size === 1) return [...candidates][0]!;
  throw new Error("Choose one local private IPv4 address with aw https on --address <ip>." +
    (candidates.size ? " Available: " + [...candidates].join(", ") : ""));
}

function unitText(command: string, endpoint: Endpoint) {
  return `# Managed by Agent Workbench LAN HTTPS
[Unit]
Description=Agent Workbench LAN HTTPS
Requisite=agent-workbench.service
After=agent-workbench.service
PartOf=agent-workbench.service

[Service]
Type=simple
ExecStart=${command} https listen ${endpoint.address} ${endpoint.port}
UMask=0077
NoNewPrivileges=yes
`;
}

// Allow a Node or AW upgrade to change the executable paths, but never
// overwrite or stop a foreign service or one with systemd overrides.
async function inspect() {
  const result = await userSystemctl(["show", name, "--property=LoadState,ActiveState,FragmentPath,DropInPaths"], true);
  const fields = Object.fromEntries(result.trim().split("\n").map(line => {
    const i = line.indexOf("=");
    return [line.slice(0, i), line.slice(i + 1)];
  }));
  const text = await readOwned(unit);
  const match = /^ExecStart=("(?:[^"\\\n]|\\.)*" "(?:[^"\\\n]|\\.)*\.js") https listen ([\d.]+) (\d+)$/m.exec(text);
  const endpoint = match && { address: match[2]!, port: servicePort(match[3]!) };
  const missing = fields.LoadState === "not-found" && !await lstat(unit).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (fields.DropInPaths || (fields.FragmentPath && fields.FragmentPath !== unit) ||
      (!missing && (!match || !endpoint || !isIPv4(endpoint.address) || text !== unitText(match[1]!, endpoint)))) {
    throw new Error("An unrelated or modified aw-https.service exists. It has been left unchanged.");
  }
  return { state: fields.ActiveState || "inactive", endpoint };
}

async function upstream(aw: WorkbenchService, waitMs = 0) {
  const state = await aw.status();
  if (state.state !== "active") throw new Error("Start the managed Workbench first with aw start.");
  const host = ["0.0.0.0", "127.0.0.1", "localhost"].includes(state.host) ? "127.0.0.1"
    : ["::", "[::]", "::1", "[::1]"].includes(state.host) ? "::1" : undefined;
  if (!host) throw new Error("LAN HTTPS needs a managed Workbench reachable on loopback. Check aw status.");
  // On a coordinated restart systemd may have launched the gateway process
  // before it has opened its socket. Never accept traffic until it is ready.
  const deadline = Date.now() + waitMs;
  while (!await aw.ready(state)) {
    if (Date.now() >= deadline) throw new Error("The running Workbench could not be verified. Check aw status.");
    await pause(250);
  }
  return { host, port: state.port };
}

async function probe(endpoint: Endpoint, ca: string) {
  // Verify trust, IP SAN and the existing token gate without sending credentials.
  return new Promise<boolean>(resolve => {
    const req = get(base(endpoint) + "api/runtime/config", { ca, agent: false, signal: AbortSignal.timeout(1500) }, response => {
      response.resume();
      resolve(response.statusCode === 401);
    });
    req.on("error", () => resolve(false));
  });
}

async function start(aw: WorkbenchService, entry: string, options: Partial<Endpoint>) {
  const current = await inspect();
  const active = current.state === "active" ? current.endpoint : null;
  if (!["active", "inactive", "failed"].includes(current.state)) throw new Error("HTTPS is changing state. Try again in a moment.");
  if (active && ((options.address && options.address !== active.address) || (options.port && options.port !== active.port))) {
    throw new Error("HTTPS is already running at " + base(active) + " Run aw https off before changing its address or port.");
  }
  const endpoint = { address: bindAddress(options.address ?? active?.address), port: options.port ?? active?.port ?? 3032 };
  const target = await upstream(aw);
  if (target.port === endpoint.port) throw new Error("Choose a different HTTPS port from the Workbench HTTP port.");
  if (!entry.endsWith(".js")) throw new Error("Build the packaged CLI first with npm run build:package.");
  const ca = active ? await publicCA() : await ensureAuthority();
  if (!active) {
    const command = quoteUnit(process.execPath, true) + " " + quoteUnit(entry, true);
    await atomicWrite(unit, unitText(command, endpoint), 0o644);
    await userSystemctl(["daemon-reload"]);
    await inspect();
    await userSystemctl(["start", name]);
  }
  try {
    const deadline = Date.now() + 12_000;
    while (!await probe(endpoint, ca.toString())) {
      if (active || Date.now() >= deadline || (await inspect()).state === "failed") {
        throw new Error("Could not verify " + base(endpoint) + " Check the port and systemctl --user status " + name + ".");
      }
      await pause(150);
    }
  } catch (error) {
    if (!active) await userSystemctl(["stop", name]).catch(() => undefined);
    throw error;
  }
  console.log("LAN HTTPS active at " + base(endpoint));
  await showCA(ca);
  console.log("Run aw https url to get your private sign-in link.");
}

export async function httpsCommand(action: Action, aw: WorkbenchService, entry: string, options: Partial<Endpoint> & { out?: string } = {}) {
  if (action === "cert") return showCA(await publicCA(), options.out);
  if (action === "status" || action === "url") {
    const { state, endpoint } = await inspect();
    if (state !== "active" || !endpoint) {
      if (action === "url") throw new Error("LAN HTTPS is offline. Run aw https on first.");
      console.log("LAN HTTPS: " + state);
      return;
    }
    if (!await probe(endpoint, (await publicCA()).toString())) throw new Error("The LAN HTTPS listener is not ready. Run aw https off, then aw https on.");
    if (action === "status") console.log("LAN HTTPS active at " + base(endpoint));
    else {
      const [privateURL] = await aw.urls();
      if (!privateURL) throw new Error("No Workbench URL available.");
      console.log(base(endpoint) + new URL(privateURL).search);
    }
    return;
  }
  if (!await privateDirectory()) {
    if (action === "off" && !(await inspect()).endpoint) return console.log("LAN HTTPS is off.");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await privateDirectory();
  }
  return withServiceLock(join(directory, "service.lock"), async () => {
    if (action === "on") return start(aw, entry, options);
    const current = await inspect();
    if (current.endpoint && current.state !== "inactive") await userSystemctl(["stop", name]);
    console.log("LAN HTTPS is off. Your local CA is retained.");
  });
}

export async function listen(aw: WorkbenchService, address: string, port: number) {
  bindAddress(address);
  const target = await upstream(aw, 8000);
  if (port === target.port) throw new Error("The HTTPS and HTTP ports must differ.");
  const ca = await publicCA();
  const credentials = await issueCertificate(address, ca);
  // Terminate TLS only. Preserve HTTP headers, streaming responses and WebSocket
  // frames byte-for-byte. The existing gateway owns every authorization decision.
  const server = createServer({ ...credentials, minVersion: "TLSv1.2", ALPNProtocols: ["http/1.1"], handshakeTimeout: 10_000 }, client => {
    if (client.remoteAddress !== "127.0.0.1" && !privateIP(client.remoteAddress || "")) return client.destroy();
    const backend = createConnection(target);
    const close = () => { client.destroy(); backend.destroy(); };
    client.on("error", close).on("close", () => backend.destroy());
    backend.on("error", close).on("close", () => client.end());
    client.pipe(backend).pipe(client);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, address, () => { server.off("error", reject); resolve(); });
  });
  // Renew at 60 days. Node timers cannot schedule more than ~24 days at once.
  let renewAt = Date.now() + 60 * 86_400_000;
  setInterval(async () => {
    if (Date.now() < renewAt) return;
    try {
      server.setSecureContext(await issueCertificate(address, ca));
      renewAt = Date.now() + 60 * 86_400_000;
    } catch {
      console.error("HTTPS certificate renewal failed. Check the Workbench LAN CA and OpenSSL. Will retry tomorrow.");
    }
  }, 86_400_000).unref();
}
