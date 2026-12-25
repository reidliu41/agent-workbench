import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { sanitizedChildEnv } from "@agent-workbench/core";

const exec = promisify(execFile);
export const CLAUDE_HANDOFF_SENDER = "Agent Workbench";
export const claudeHandoffSender = (id: string): string => `${CLAUDE_HANDOFF_SENDER}:${id}`;
export class ClaudeHandoffError extends Error { constructor(message: string) { super(message); this.name = "ClaudeHandoffError"; } }
const failure = (message: string) => new ClaudeHandoffError(message);
interface LiveSession { pid: number; sessionId?: string; cwd?: string }
interface Inbox { path: string; inode: number; device: number; pid: number }
async function sameDirectory(left: string, right: string): Promise<boolean> { try { return await realpath(left) === await realpath(right); } catch { return false; } }

// The CLI lists live sessions; only the selected session's own registry entry
// is read. Native inbox framing is compatibility-tested, not a model API.
export class ClaudeHandoffInbox {
  constructor(private readonly ensureTarget?: (sessionId: string) => Promise<number>, private readonly connect: (path: string) => Socket = (path) => createConnection(path)) {}

  private async live(sessionId: string, cwd: string): Promise<LiveSession | undefined> {
    let rows: unknown;
    try {
      const result = await exec(process.env.CLAUDE_CODE_COMMAND ?? "claude", ["agents", "--json"], { cwd, env: sanitizedChildEnv(), timeout: 10000, maxBuffer: 1024 * 1024 });
      rows = JSON.parse(result.stdout);
    } catch { throw failure("Claude could not list its live sessions. Update Claude Code and check its local session support."); }
    if (!Array.isArray(rows)) throw failure("This Claude Code version does not expose compatible live-session metadata.");
    const matches = (rows as LiveSession[]).filter((row) => row.sessionId === sessionId && Number.isInteger(row.pid) && row.pid > 0);
    if (matches.length > 1) throw failure("More than one Claude process has this session ID. Keep one target process open before sending.");
    if (matches[0]?.cwd && !await sameDirectory(matches[0].cwd, cwd)) throw failure("The live Claude session uses a different directory. Reopen the target in its original directory.");
    return matches[0];
  }

  private async inbox(pid: number, sessionId: string, cwd: string): Promise<Inbox | undefined> {
    const home = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
    const file = join(home, "sessions", `${pid}.json`);
    let info;
    try { info = await lstat(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    const uid = process.getuid?.();
    const directory = await lstat(dirname(file));
    // Native Claude can create 0664 files beneath a 0700 session directory.
    // That directory protects the file; exposed writable files remain invalid.
    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536 || info.uid !== uid || !directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o022) || (info.mode & 0o022) && (directory.mode & 0o077)) throw failure("Claude's target registry entry is not a private regular file.");
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    let record: { sessionId?: string; hostSessionId?: string; pid?: number; cwd?: string; messagingSocketPath?: string };
    try {
      const current = await handle.stat();
      if (!current.isFile() || current.uid !== uid || current.size > 65536 || (current.mode & 0o022) && (directory.mode & 0o077)) throw failure("The Claude target changed while its inbox was being located.");
      record = JSON.parse(await handle.readFile("utf8"));
    } finally { await handle.close(); }
    if ((record.sessionId ?? record.hostSessionId) !== sessionId || record.pid !== undefined && record.pid !== pid || !record.cwd || !await sameDirectory(record.cwd, cwd)) throw failure("Claude's inbox identity does not match the selected session and directory.");
    if (!record.messagingSocketPath) return;
    const rawPath = record.messagingSocketPath.replace(/^uds:/, "");
    if (!isAbsolute(rawPath)) throw failure("Claude's inbox path is not an absolute local socket path.");
    const socket = await lstat(rawPath), parent = await lstat(dirname(rawPath));
    if (!socket.isSocket() || socket.uid !== uid || !parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o022) || (socket.mode & 0o022) && (parent.mode & 0o077)) throw failure("Claude's inbox is not a private socket owned by the current user.");
    const path = await realpath(rawPath);
    try { process.kill(pid, 0); } catch { return; }
    return { path, inode: socket.ino, device: socket.dev, pid };
  }

  async send(sessionId: string, cwd: string, text: string, messageId: string = randomUUID()): Promise<void> {
    if (process.platform === "win32") throw failure("Claude handoffs currently require a macOS or Linux host with a native local inbox.");
    let live = await this.live(sessionId, cwd), inbox: Inbox | undefined;
    if (live) {
      inbox = await this.inbox(live.pid, sessionId, cwd);
      if (!inbox) throw failure("The target Claude session has no native inbox. Open it and check its cross-session messaging settings.");
    } else {
      if (!this.ensureTarget) throw failure("Open the target Claude session before sending a handoff.");
      let pid = await this.ensureTarget(sessionId), attempts = 0;
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        inbox = await this.inbox(pid, sessionId, cwd);
        if (inbox) break;
        if (++attempts % 10 === 0) { const running = await this.live(sessionId, cwd); if (running) pid = running.pid; }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!inbox) throw failure("Claude's inbox did not become ready. Open the target and complete any startup or trust prompts before trying again.");
    }
    const destination = inbox;
    await new Promise<void>((resolve, reject) => {
      const socket = this.connect(destination.path);
      let written = false, settled = false;
      const finish = (error?: Error) => {
        if (settled) return; settled = true; clearTimeout(timer); socket.destroy();
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => finish(Object.assign(failure("Claude inbox delivery timed out. Check the target before retrying."), { killed: written })), 3000);
      socket.once("error", () => finish(Object.assign(failure("Claude's local inbox became unavailable."), { killed: written })));
      socket.once("finish", () => written ? finish() : finish(failure("Claude's inbox closed before the message could be written.")));
      socket.once("close", () => { if (!settled) finish(Object.assign(failure("Claude's inbox closed during delivery."), { killed: written })); });
      socket.once("connect", () => { void (async () => {
        const current = await this.inbox(destination.pid, sessionId, cwd);
        if (settled) return;
        if (!current || current.path !== destination.path || current.inode !== destination.inode || current.device !== destination.device) throw failure("Claude's target changed before delivery. No message was sent.");
        written = true;
        socket.end(JSON.stringify({ type: "user", message: { role: "user", content: text }, from: claudeHandoffSender(messageId) }) + "\n");
      })().catch((error) => finish(error)); });
    });
  }
}
