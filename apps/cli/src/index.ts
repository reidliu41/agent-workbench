#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Argument, Command, Option } from "commander";
import { childEnvironment, redactSensitiveText, defaultStorePath } from "@agent-workbench/core";
import { createWorkbenchServer, type StartedServer } from "@agent-workbench/server";
import { WorkbenchService, servicePort, takeMixProxy, type ServiceOptions, type ServiceStatus } from "./service.js";
import { completionScript, shells } from "./completion.js";
import { registerReview } from "./review.js";
import { registerCheck } from "./check.js";
import { registerDocs } from "./docs.js";
import { registerCapture } from "./capture.js";
import { serveManaged } from "./managedGateway.js";

export { prepareGateway } from "@agent-workbench/server";
export const sessionHostVersion = 1;

const program = new Command();

program
  .name("aw")
  .description("Manage native coding-agent sessions in a local web workbench.")
  .version(packageVersion())
  .helpOption("--help", "display help");

program
  .command("serve")
  .description("Start the local web gateway.")
  .helpOption("--help", "display help for command")
  .option("-h, --host <host>", "Host to bind", process.env.AGENT_WORKBENCH_HOST ?? "127.0.0.1")
  .option("-p, --port <port>", "Port to bind", process.env.AGENT_WORKBENCH_PORT ?? "3030")
  .addOption(new Option("--managed").hideHelp())
  .action(async (options: { host: string; port: string; managed?: boolean }) => {
    const port = Number.parseInt(options.port, 10);
    try {
      if (options.managed) return await serveManaged(resolveEntry(), options.host, port);
      const started = await createWorkbenchServer({
        mixProxy: takeMixProxy(),
        host: options.host,
        port,
        logger: false,
      });
      if (started.host === "0.0.0.0") {
        console.warn("Warning: Agent Workbench is listening on all interfaces. Keep the token private and prefer SSH port forwarding when possible.");
      }
      printServerUrls(started);
    } catch (error) {
      if (isListenInUseError(error)) {
        console.error(`Port ${options.host}:${port} is already in use.`);
        console.error(`Use another port: aw serve --host ${options.host} --port ${port + 1}`);
        console.error("Use aw status to inspect a managed Workbench service.");
        process.exitCode = 1;
        return;
      }
      throw error;
    }
  });

const service = new WorkbenchService(resolveEntry());
for (const command of ["start", "restart"] as const) {
  const control = program.command(command)
    .description(command === "start" ? "Start the background user service (Linux/systemd)." : "Restart the gateway while keeping running sessions connected.")
    .option("--host <host>", "Bind address; defaults to the saved service setting")
    .option("--port <port>", "Port; defaults to the saved service setting", servicePort)
    .action(async (options: ServiceOptions) => {
      const status = await service[command](options);
      printServiceStatus(status);
      console.log("Run aw url to show the private access URL.");
    });
  if (command === "restart") control.option("--cold", "Restart the whole service, stopping its running sessions.");
}
program.command("stop").description("Stop the background user service and its running sessions.").action(async () => printServiceStatus(await service.stop()));
program.command("status").description("Show the background user service status without exposing its token.").action(async () => printServiceStatus(await service.status()));
program.command("url").description("Show the running service's private, tokenized access URLs.").action(async () => {
  for (const url of await service.urls()) console.log(url);
});

registerCapture(program);
registerDocs(program);
registerCheck(program);
registerReview(program);
const https = program.command("https").description("Manage optional LAN HTTPS for the running Workbench (Linux/systemd).");
https.command("on").description("Start a separate HTTPS listener and show the public CA fingerprint.")
  .option("--address <ip>", "Local private IPv4 address (auto-detect by default)")
  .option("--port <port>", "HTTPS port (default 3032)", servicePort)
  .action(async options => (await import("./https.js")).httpsCommand("on", service, resolveEntry(), options));
for (const [name, description] of [
  ["off", "Stop only LAN HTTPS and keep the local CA."],
  ["status", "Check LAN HTTPS without exposing the token."],
  ["url", "Print the private, tokenized LAN HTTPS link."],
] as const) {
  https.command(name).description(description)
    .action(async () => (await import("./https.js")).httpsCommand(name, service, resolveEntry()));
}
https.command("cert").description("Show the public CA file and SHA-256 fingerprint.")
  .option("--out <file>", "Copy the public certificate to a new file")
  .action(async options => (await import("./https.js")).httpsCommand("cert", service, resolveEntry(), options));
https.command("listen <address> <port>", { hidden: true })
  .action(async (address, port) => (await import("./https.js")).listen(service, address, servicePort(port)));

const mobile = program.command("mobile").description("Manage optional private phone access (Linux/systemd).");
mobile.command("on").description("Install if needed, sign in and start private HTTPS access.")
  .option("--duration <time>", "Automatically disconnect after a duration such as 30m or 2h")
  .action(async options => (await import("./mobile.js")).mobileCommand("on", service, options));
for (const [name, description] of [
  ["install", "Prepare the mobile gateway without starting it."],
  ["login", "Authorize the mobile device without starting a new HTTPS listener."],
  ["off", "Disconnect mobile access and disable its automatic startup."],
  ["status", "Check the gateway, sign-in and HTTPS status."],
  ["url", "Print the mobile HTTPS address without a Workbench token."],
] as const) {
  mobile.command(name).description(description)
    .action(async () => (await import("./mobile.js")).mobileCommand(name, service));
}
mobile.command("uninstall").description("Remove the mobile gateway. Keep device credentials by default.")
  .option("--purge", "Also remove the local mobile device identity and address")
  .option("--yes", "Confirm removal without prompting")
  .action(async options => (await import("./mobile.js")).mobileCommand("uninstall", service, options));

program.command("doctor").description("Check local prerequisites.").action(async () => {
  const host = process.env.AGENT_WORKBENCH_HOST ?? "127.0.0.1";
  const port = process.env.AGENT_WORKBENCH_PORT ?? "3030";
  const storePath = process.env.AGENT_WORKBENCH_STORE_PATH ?? defaultStorePath();
  const checks = await Promise.all([
    checkCommand("node", ["-v"]),
    checkCommand("git", ["--version"]),
    checkCommand(process.env.GEMINI_CLI_COMMAND ?? "gemini", ["--version"]),
    checkCommand(process.env.CODEX_CLI_COMMAND ?? "codex", ["--version"]),
    checkCommand(process.env.CLAUDE_CODE_COMMAND ?? "claude", ["--version"]),
    checkCommand(process.env.OPENCODE_CLI_COMMAND ?? "opencode", ["--version"]),
    checkCommand(process.env.QWEN_CODE_COMMAND ?? "qwen", ["--version"]),
    checkCommand(process.env.COPILOT_CLI_COMMAND ?? "copilot", ["--version"]),
    checkStore(storePath),
  ]);

  for (const check of checks) {
    const marker = check.ok ? "ok" : "missing";
    console.log(`${marker.padEnd(8)} ${check.name.padEnd(8)} ${check.output}`);
  }
  console.log(`info     bind     ${host}:${port}`);
  if (host === "0.0.0.0") {
    console.log("warning  network  listening on all interfaces requires a private token and network controls");
  }
});

program.command("completion")
  .description("Print the Tab completion script for your shell.")
  .addArgument(new Argument("<shell>").choices(shells))
  .action((shell: typeof shells[number]) => console.log(completionScript(program, shell)));

if (!new URL(import.meta.url).searchParams.has("aw-gateway")) program.parseAsync(process.argv).catch((error: unknown) => {
  console.error(error instanceof Error ? redactSensitiveText(error.message) : "The Workbench command failed.");
  process.exitCode = 1;
});

function resolveEntry(): string {
  return realpathSync(process.argv[1] || fileURLToPath(import.meta.url));
}

function printServiceStatus(status: ServiceStatus): void {
  console.log(`Agent Workbench: ${status.installed ? status.state : "not installed"}`);
  if (status.pid) console.log(`PID: ${status.pid}`);
  if (status.installed) {
    const host = status.host.includes(":") && !status.host.startsWith("[") ? `[${status.host}]` : status.host;
    console.log(`Bind: ${host}:${status.port}`);
  }
}

function packageVersion(): string {
  let current = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    const packagePath = join(current, "package.json");
    if (existsSync(packagePath)) {
      try {
        const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as { name?: unknown; version?: unknown };
        if (parsed.name === "@agent-workbench/cli" && typeof parsed.version === "string") {
          return parsed.version;
        }
      } catch {
        return "0.0.0";
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return "0.0.0";
}

async function checkCommand(name: string, args: string[]): Promise<{ name: string; ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(name, args, { env: childEnvironment(), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", (error) => {
      resolve({ name, ok: false, output: redactSensitiveText(error.message) });
    });
    child.on("close", (exitCode) => {
      resolve({ name, ok: exitCode === 0, output: redactSensitiveText(output.trim()) });
    });
  });
}

async function checkStore(path: string): Promise<{ name: string; ok: boolean; output: string }> {
  try {
    const info = await stat(path);
    return {
      name: "storage",
      ok: true,
      output: `${path} (${info.size} bytes)`,
    };
  } catch {
    return {
      name: "storage",
      ok: false,
      output: `${path} does not exist yet; it will be created when the server starts`,
    };
  }
}

function isListenInUseError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "EADDRINUSE"
  );
}

function printServerUrls(started: StartedServer): void {
  console.log("Agent Workbench is running.");
  console.log("");
  printUrlGroup("Local", started.urls.local);
  printUrlGroup("Network", started.urls.network);
  console.log(`Bound address: ${started.host}:${started.port}`);
}

function printUrlGroup(label: string, urls: string[]): void {
  if (urls.length === 0) {
    return;
  }
  for (const url of urls) {
    console.log(`${label.padEnd(8)} ${url}`);
  }
}
