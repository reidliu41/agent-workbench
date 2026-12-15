import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { MixBackend, MixNetwork, MixPhase } from "@agent-workbench/protocol";
import { mixEnvironment } from "./mixNetwork.js";
import { isModelId } from "./mixModels.js";

interface Invocation {
  proxy?: NodeJS.ProcessEnv;
  network?: MixNetwork;
  codexModel?: string;
  backend: MixBackend;
  cwd: string;
  sessionId?: string;
  prompt: string;
  signal: AbortSignal;
  onPhase: (phase: MixPhase) => void;
  onText: (text: string) => void;
}

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const outputLimit = 120_000;

// Do not put prompts in argv or forward raw diagnostics, tool results or login details.
function run(command: string, args: string[], input: Invocation, line: (value: string) => Error | void): Promise<void> {
  const { cwd, signal } = input;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const group = process.platform !== "win32";
    const env = mixEnvironment(input.network, input.proxy);
    const child = spawn(command, args, { cwd, env, detached: group, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let failure: Error | undefined, force: NodeJS.Timeout | undefined;
    let rest = "";
    const kill = (sig: NodeJS.Signals) => {
      if (!child.pid) return;
      try { if (group) process.kill(-child.pid, sig); else child.kill(sig); } catch { /* already exited */ }
    };
    const stop = (error: Error) => {
      if (failure) return;
      failure = error;
      kill("SIGTERM");
      force = setTimeout(() => kill("SIGKILL"), 1250);
    };
    const abort = () => stop(new Error("Stopped."));
    signal.addEventListener("abort", abort, { once: true });
    const timeout = Number(process.env.AGENT_WORKBENCH_MIX_TIMEOUT_MS ?? process.env.AGENT_WORKBENCH_BRAINSTORM_TIMEOUT_MS);
    const limit = timeout > 0 && timeout <= 2_147_483_647 && Number.isInteger(timeout) ? timeout : 180000;
    const timer = setTimeout(() => stop(new Error(
      `The CLI timed out after ${Math.ceil(limit / 1000)}s. Check the CLI connection and proxy settings before retrying.`
    )), limit);
    const read = (s: string) => {
      if (!s.trim() || failure) return;
      try {
        const error = line(s);
        if (error) stop(error);
      } catch { stop(new Error("Invalid or oversized CLI response.")); }
    };
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (failure) return;
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      if (rest.length > 4_000_000) stop(new Error("CLI response is too large."));
      for (const value of lines) read(value);
    });
    // Report only a fixed state, never raw diagnostics, URLs or credentials.
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      if (/reconnecting|retrying (?:request|connection)/i.test(chunk)) input.onPhase("retrying");
    });
    child.on("error", () => { failure = new Error("Unable to start the local CLI. Check its installation and the group folder."); });
    child.once("close", (code) => {
      if (rest) read(rest);
      signal.removeEventListener("abort", abort);
      clearTimeout(timer);
      clearTimeout(force);
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error("The local CLI failed. Check its configuration and session availability."));
      else resolve();
    });
    child.stdin.on("error", () => { /* close reports the process outcome */ });
    child.stdin.end(input.prompt);
  });
}

// By default each CLI resolves its own model, provider and login in the group folder.
export async function runMixMember(input: Invocation): Promise<{ text: string; sessionId: string; model?: string }> {
  const codex = input.backend === "codex";
  const command = codex ? process.env.CODEX_CLI_COMMAND ?? "codex" : process.env.CLAUDE_CODE_COMMAND ?? "claude";
  let sessionId = input.sessionId ?? (codex ? "" : randomUUID());
  const args = codex
    ? ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-c", 'approval_policy="never"',
       "--json", ...(sessionId ? ["resume"] : []), ...(input.codexModel ? ["--model", input.codexModel] : []),
       ...(sessionId ? [sessionId] : []), "-"]
    : ["--print", "--verbose", "--output-format", "stream-json", "--include-partial-messages", "--permission-mode", "plan",
       "--tools", "Read,Glob,Grep", "--strict-mcp-config", input.sessionId ? "--resume" : "--session-id", sessionId];
  let done = false, failed = false, text = "", partial = "", model: string | undefined;
  await run(command, args, input, line => {
    if (!line.trimStart().startsWith("{")) return;
    const event = JSON.parse(line);
    if (!codex && !event.parent_tool_use_id && event.type === "system" && event.subtype === "api_retry") {
      if (event.error_status === 401) {
        return new Error("Claude Code authentication failed (HTTP 401). Check the Claude Code login and provider settings on the host.");
      }
      input.onPhase("retrying");
    }
    if (event.type === "error" && /reconnect|retry/i.test(event.message ?? "")) input.onPhase("retrying");
    if (event.type === "turn.started" || (event.type === "system" && event.subtype === "init")) input.onPhase("waiting");
    if (event.type === "item.started" || event.type === "assistant") input.onPhase("working");
    if (codex) {
      if (event.type === "thread.started") {
        if (sessionId && sessionId !== event.thread_id) failed = true;
        sessionId = event.thread_id;
      }
      if (event.type === "turn.failed") failed = true;
      if (event.type === "turn.completed") done = true;
      if (["item.updated", "item.completed"].includes(event.type) && event.item?.type === "agent_message" && typeof event.item.text === "string") {
        text = event.item.text;
        if (text.length > outputLimit) throw new Error();
        input.onPhase("working");
        input.onText(text);
      }
    } else if (!event.parent_tool_use_id) {
      if (event.type === "assistant" && isModelId(event.message?.model)) model = event.message.model;
      if (event.type === "stream_event" && event.event?.delta?.type === "text_delta") {
        partial += event.event.delta.text;
        if (partial.length > outputLimit) throw new Error();
        input.onPhase("working");
        input.onText(partial);
      }
      if (event.type === "result") {
        done = !event.is_error && event.subtype === "success" && event.session_id === sessionId;
        text = typeof event.result === "string" ? event.result : "";
      }
    }
  });
  if (!done || failed || !text.trim() || text.length > outputLimit || !uuid.test(sessionId)) {
    throw new Error("The CLI did not finish a valid reply. Check the native session before retrying.");
  }
  return { text: text.trim(), sessionId, model };
}
