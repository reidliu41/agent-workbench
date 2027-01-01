import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { childEnvironment, redactSensitiveText, type AgentBackend } from "@agent-workbench/core";
import type { BackendStatus } from "@agent-workbench/protocol";

/** Native terminal integration; no model SDK, login changes or CLI installation. */
export class OpenCodeTerminalBackend implements AgentBackend {
  readonly id = "opencode";
  readonly name = "OpenCode";
  constructor(private readonly command = process.env.OPENCODE_CLI_COMMAND ?? "opencode") {}

  async detect(): Promise<BackendStatus> {
    try {
      const result = await promisify(execFile)(this.command, ["--version"], { env: childEnvironment(), timeout: 10000, maxBuffer: 32768 });
      return { id: this.id, name: this.name, kind: "opencode", available: true, command: this.command,
        version: redactSensitiveText(result.stdout.trim()), details: "OpenCode detected. Saved sessions run in the native Agent CLI terminal.", capabilities: ["terminal", "resume", "cancel", "worktree"] };
    } catch {
      return { id: this.id, name: this.name, kind: "opencode", available: false, command: this.command,
        details: "OpenCode command is unavailable. Check OPENCODE_CLI_COMMAND and your PATH.", capabilities: ["terminal", "resume", "cancel", "worktree"] };
    }
  }
  async startTask(input: Parameters<AgentBackend["startTask"]>[0]): Promise<void> {
    await input.emit({ type: "session.action", action: "terminal", status: "started", taskId: input.task.id,
      title: "OpenCode terminal session ready.", details: "Open Agent CLI to use the native OpenCode session and its existing login, models and permissions.", timestamp: new Date().toISOString() });
  }
  async startSession(input: Parameters<NonNullable<AgentBackend["startSession"]>>[0]): Promise<void> { await this.startTask(input); }
  async sendMessage(input: Parameters<NonNullable<AgentBackend["sendMessage"]>>[0]): Promise<void> {
    await input.emit({ type: "session.action", action: "terminal", status: "completed", taskId: input.task.id,
      title: "Use the native OpenCode terminal.", details: "Prompts, commands and permissions stay in OpenCode.", timestamp: new Date().toISOString() });
  }
}
