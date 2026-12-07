import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { TERMINAL_SCROLLBACK } from "@agent-workbench/protocol";

export async function codexResumeArgs(cwd: string, sessionId: string, codexHome = process.env.CODEX_HOME || join(homedir(), ".codex")): Promise<string[]> {
  const resume = ["resume", "--no-alt-screen"];
  const session = ["--cd", cwd, sessionId];
  const socket = join(codexHome, "app-server-control", "app-server-control.sock");
  try {
    if ((await stat(socket)).isSocket()) {
      // Codex 0.174 excludes implicit daemon reuse for most -c overrides.
      // Attach explicitly so the UI-only history setting cannot start a second
      // backend that competes with an existing thread's writer.
      return ["--remote", `unix://${socket}`, ...resume, "-c", `tui.terminal_resize_reflow_max_rows=${TERMINAL_SCROLLBACK}`, ...session];
    }
  } catch {
    // Without an advertised daemon, let Codex discover/start its normal backend.
  }
  // Do not force embedded mode with -c while Codex is starting its shared daemon.
  return [...resume, ...session];
}
