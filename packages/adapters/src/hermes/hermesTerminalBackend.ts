import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type AgentBackend, sanitizedChildEnv } from "@agent-workbench/core";
import type { BackendStatus } from "@agent-workbench/protocol";

const capabilities: BackendStatus["capabilities"] = ["terminal", "resume", "cancel", "worktree"];

/** Native Mad Hermes terminal integration with no model SDK or credential access. */
export class HermesTerminalBackend implements AgentBackend {
  readonly id = "hermes";
  readonly name = "Mad Hermes";

  constructor(private readonly command = process.env.HERMES_CLI_COMMAND ?? "hermes") {}

  async detect(): Promise<BackendStatus> {
    try {
      const result = await promisify(execFile)(this.command, ["--version"], {
        timeout: 10000,
        maxBuffer: 32768,
        env: sanitizedChildEnv(),
      });
      let evolutionAvailable = false;
      try {
        await promisify(execFile)(this.command, ["evolve", "version"], {
          timeout: 10000,
          maxBuffer: 32768,
          env: sanitizedChildEnv(),
        });
        evolutionAvailable = true;
      } catch {
        // Self-evolution is optional and never affects native terminal availability.
      }
      return {
        id: this.id,
        name: this.name,
        kind: "hermes",
        available: true,
        command: this.command,
        version: result.stdout.trim(),
        details: `Mad Hermes detected. Saved sessions run in the native Mad Hermes terminal. Self-evolution is ${evolutionAvailable ? "available" : "not available"}.`,
        capabilities,
      };
    } catch {
      return {
        id: this.id,
        name: this.name,
        kind: "hermes",
        available: false,
        command: this.command,
        details: "Mad Hermes command is unavailable. Check HERMES_CLI_COMMAND and your PATH.",
        capabilities,
      };
    }
  }

  async startTask(input: Parameters<AgentBackend["startTask"]>[0]): Promise<void> {
    await input.emit({
      type: "session.action",
      action: "terminal",
      status: "started",
      taskId: input.task.id,
      title: "Mad Hermes terminal session ready.",
      details: "Open Agent CLI to use the native Mad Hermes session and its existing login, models and permissions.",
      timestamp: new Date().toISOString(),
    });
  }

  async startSession(input: Parameters<NonNullable<AgentBackend["startSession"]>>[0]): Promise<void> {
    await this.startTask(input);
  }

  async sendMessage(input: Parameters<NonNullable<AgentBackend["sendMessage"]>>[0]): Promise<void> {
    await input.emit({
      type: "session.action",
      action: "terminal",
      status: "completed",
      taskId: input.task.id,
      title: "Use the native Mad Hermes terminal.",
      details: "Prompts, commands and permissions stay in Mad Hermes.",
      timestamp: new Date().toISOString(),
    });
  }
}
