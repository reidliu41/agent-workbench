import { execFile } from "node:child_process";
import { readFile, readlink } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";
import { sanitizedChildEnv } from "@agent-workbench/core";
import type { IPty } from "node-pty";

const executeFile = promisify(execFile);
const shells = new Set(["bash", "zsh", "fish", "sh", "dash", "ksh"]);

/** Inspect on demand without sending commands or keystrokes to the PTY. */
export async function inspectSelectionShell(terminal: IPty, checkJobs = false): Promise<{ cwd: string; idle: boolean; jobs?: boolean }> {
  if (process.platform === "linux") {
    let pid = terminal.pid;
    let stat = await readFile(`/proc/${pid}/stat`, "utf8");
    let fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
    // A user may have opened fish/zsh inside the original shell. Inspect the
    // foreground process group, including its real directory, in that case.
    const foreground = Number(fields[5]);
    if (foreground > 0 && foreground !== Number(fields[2])) {
      pid = foreground;
      stat = await readFile(`/proc/${pid}/stat`, "utf8");
      fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
    }
    const cwd = await readlink(`/proc/${pid}/cwd`);
    // comm can contain spaces and parentheses; the remaining fields start at state.
    const end = stat.lastIndexOf(")");
    const name = stat.slice(stat.indexOf("(") + 1, end).replace(/^-/, "");
    // Check for background jobs only when closing. A regular command
    // preview may still use an empty prompt while jobs are running.
    const jobs = checkJobs && !!(await readFile(`/proc/${terminal.pid}/task/${terminal.pid}/children`, "utf8")).trim();
    return { cwd, jobs, idle: shells.has(name) && Number(fields[2]) > 0 && fields[2] === fields[5] };
  }
  if (process.platform === "darwin") {
    const { stdout: processList } = await executeFile("ps", ["-axo", "pid=,ppid=,stat=,comm="], {
      timeout: 1500,
      maxBuffer: 2_097_152,
      env: sanitizedChildEnv(),
    });
    const entries = processList.split("\n").flatMap((line) => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
      return match ? [{ pid: Number(match[1]), parent: Number(match[2]), foreground: match[3]!.includes("+"), name: basename(match[4]!).replace(/^-/, "") }] : [];
    });
    const descendants = new Set([terminal.pid]);
    for (let grew = true; grew;) {
      grew = false;
      for (const entry of entries) if (descendants.has(entry.parent) && !descendants.has(entry.pid)) { descendants.add(entry.pid); grew = true; }
    }
    const active = entries.filter((entry) => descendants.has(entry.pid) && entry.foreground);
    const foreground = active.length === 1 ? active[0] : undefined;
    const { stdout } = await executeFile("lsof", ["-a", "-p", String(foreground?.pid ?? terminal.pid), "-d", "cwd", "-Fn"], {
      timeout: 1500,
      maxBuffer: 16_384,
      env: sanitizedChildEnv(),
    });
    const cwd = stdout.split("\n").find((line) => line.startsWith("n/"))?.slice(1);
    if (!cwd) throw new Error("Could not read the Shell working directory.");
    return { cwd, jobs: checkJobs && descendants.size > 1, idle: Boolean(foreground && shells.has(foreground.name)) };
  }
  throw new Error("Shell readiness cannot be verified on this platform.");
}
