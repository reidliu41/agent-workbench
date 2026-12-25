#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command, Option } from "commander";
import { defaultStorePath, sanitizedChildEnv } from "@agent-workbench/core";
import { createWorkbenchServer, isAllInterfaces, type StartedServer } from "@agent-workbench/server";
import { WorkbenchService, servicePort, type ServiceOptions, type ServiceStatus } from "./service.js";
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
    const port = servicePort(options.port);
    try {
      if (options.managed) return await serveManaged(resolveEntry(), options.host, port);
      const started = await createWorkbenchServer({
        host: options.host,
        port,
        logger: false,
      });
      if (isAllInterfaces(started.host)) {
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
  if (isAllInterfaces(host)) {
    console.log("warning  network  listening on all interfaces requires a private token and network controls");
  }
});

if (!new URL(import.meta.url).searchParams.has("aw-gateway")) {
  program.parseAsync(process.argv).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "The Workbench command failed.");
    process.exitCode = 1;
  });
}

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
    const maxOutputBytes = 64 * 1024;
    const child = spawn(name, args, { env: sanitizedChildEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let outputBytes = 0;
    let settled = false;
    let truncated = false;
    const finish = (result: { name: string; ok: boolean; output: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ name, ok: false, output: "timed out" });
    }, 10_000);
    timer.unref();
    const append = (chunk: string) => {
      if (truncated) return;
      const chunkBytes = Buffer.byteLength(chunk, "utf8");
      if (outputBytes + chunkBytes > maxOutputBytes) {
        output = Buffer.from(`${output}${chunk}`, "utf8").subarray(0, maxOutputBytes).toString("utf8");
        truncated = true;
        child.kill("SIGKILL");
        return;
      }
      output += chunk;
      outputBytes += chunkBytes;
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", (error) => {
      finish({ name, ok: false, output: error.message });
    });
    child.on("close", (exitCode) => {
      finish({ name, ok: exitCode === 0 && !truncated, output: output.trim() });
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
