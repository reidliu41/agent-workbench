#!/usr/bin/env node
import { readFileSync, appendFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, chmodSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.339 (Claude Code)"); process.exit(0); }
const cwd = process.cwd(), home = process.env.CLAUDE_CONFIG_DIR;
const state = () => { try { return JSON.parse(readFileSync(process.env.AGENT_WORKBENCH_TEST_CLAUDE_STATE, "utf8")); } catch { return {}; } };
if (args[0] === "agents" && args.includes("--json")) {
  if (state().failList) process.exit(4);
  const entries = [];
  if (home && existsSync(join(home, "sessions"))) for (const name of readdirSync(join(home, "sessions"))) {
    try { const item = JSON.parse(readFileSync(join(home, "sessions", name), "utf8")); process.kill(item.pid, 0); entries.push({ pid: item.pid, sessionId: item.sessionId, cwd: item.cwd, status: "idle", kind: "interactive" }); } catch {}
  }
  console.log(JSON.stringify(entries)); process.exit(0);
}
const id = args[args.indexOf(args.includes("--resume") ? "--resume" : "--session-id") + 1];
if (!id || !home) process.exit(2);
const directory = join(home, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
const file = join(directory, `${id}.jsonl`);
const log = (event) => appendFileSync(process.env.AGENT_WORKBENCH_TEST_CLAUDE_LOG, JSON.stringify(event) + "\n");
if (args.includes("--resume") && !existsSync(file)) { console.error("NO CLAUDE CONVERSATION FOUND"); process.exit(3); }
mkdirSync(directory, { recursive: true });
log({ kind: "start", id, cwd, args, proxy: !!(process.env.HTTPS_PROXY || process.env.https_proxy) });
mkdirSync(join(home, "sessions"), { recursive: true, mode: 0o700 });
mkdirSync(join(home, "inboxes"), { recursive: true, mode: 0o700 });
const inbox = join(home, "inboxes", `${process.pid}.sock`), registration = join(home, "sessions", `${process.pid}.json`);
const waiting = [];
const deliver = (packet) => {
  const config = state().threads?.find((item) => item.id === id) ?? {};
  if (config.inbound === "refuse") { log({ kind: "inbox.refused", id }); return; }
  if (config.inbound === "hold") { waiting.push(packet); log({ kind: "inbox.held", id }); return; }
  const text = packet.message?.content;
  if (packet.type !== "user" || typeof text !== "string") return;
  const commit = () => {
    const promptId = randomUUID();
    appendFileSync(file, JSON.stringify({ type: "user", sessionId: id, uuid: promptId, cwd, isMeta: true, origin: { kind: "peer", from: packet.from }, timestamp: new Date().toISOString(), message: { role: "user", content: `Another Claude session sent a message:\n${text}\n\nNative peer safety context.` } }) + "\n");
    appendFileSync(file, JSON.stringify({ type: "assistant", sessionId: id, uuid: randomUUID(), parentUuid: promptId, cwd, timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text: config.reply ?? "Yes, I understand" }], stop_reason: "end_turn" } }) + "\n");
    process.stdout.write(`\r\nPeer message received\r\n● ${config.reply ?? "Yes, I understand"}\r\n❯ ${draft}`);
  };
  setTimeout(commit, config.delayMs ?? 0);
};
const server = createServer((socket) => {
  let buffered = "";
  socket.on("data", (data) => {
    buffered += data.toString();
    if (buffered.length > 160000) { socket.destroy(); return; }
    let end;
    while ((end = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
      try { const packet = JSON.parse(line); log({ kind: "native.queue", id, cwd, text: packet.message?.content }); deliver(packet); } catch {}
    }
  });
});
server.listen(inbox, () => {
  chmodSync(inbox, 0o600);
  writeFileSync(registration, JSON.stringify({ pid: process.pid, sessionId: id, cwd, messagingSocketPath: inbox, peerProtocol: 1 }), { mode: 0o600 });
});
const release = setInterval(() => {
  if (state().threads?.find((item) => item.id === id)?.inbound === "hold") return;
  for (const packet of waiting.splice(0)) deliver(packet);
}, 100); release.unref();
process.on("exit", () => { for (const path of [registration, inbox]) try { unlinkSync(path); } catch {} });
process.stdin.setRawMode?.(true);
process.stdout.write(`\x1b[?2004h\x1b[2J\x1b[HCLAUDE SESSION ${id}\r\nDIRECTORY ${cwd}\r\n`);
if (existsSync(file)) for (const line of readFileSync(file, "utf8").trim().split("\n")) {
  try { const row = JSON.parse(line); if (row.type === "user" && typeof row.message?.content === "string") process.stdout.write(`\x1b[48;2;43;47;48m❯ ${row.message.content}\x1b[0m\r\n\x1b[32m● Saved sample response\x1b[0m\r\n`); } catch {}
}
process.stdout.write("\r\n❯ ");
let draft = "", paste = false;
let selection;
function drawChoice() {
  process.stdout.write("\x1b[2J\x1b[HChoose a test option\r\n" + (selection ? "  No\r\n> Yes" : "> No\r\n  Yes") + "\r\nEnter to confirm");
}
process.stdin.on("data", (chunk) => {
  const data = chunk.toString(); log({ kind: "input", id, data });
  if (data.includes("\x03")) process.exit(0);
  if (data === "AW_CHOICE\r") { selection = false; process.stdout.write("\x1b[?1h"); drawChoice(); return; }
  if (selection !== undefined) {
    if (data === "\x1bOB" || data === "\x1bOA") { selection = data === "\x1bOB"; drawChoice(); }
    if (data === "\r" || data === "\x1b") {
      process.stdout.write("\x1b[?1l\r\n" + (data === "\x1b" ? "Cancelled" : selection ? "Confirmed Yes" : "Confirmed No") + "\r\n");
      selection = undefined;
    }
    return;
  }
  const activityCommands = data.split("\r").filter(Boolean).map((line) => /^AW_ACTIVITY (working|idle|approval|noise)$/.exec(line)?.[1]);
  if (activityCommands.length && data.endsWith("\r") && activityCommands.every(Boolean)) {
    for (const activity of activityCommands) {
    if (activity === "noise") process.stdout.write("\x1b[HNative repaint");
    else process.stdout.write(`\x1b[2J\x1b[HCLAUDE SESSION ${id}\r\n${activity === "idle" ? "✻ Worked for 54s · done" : "✻ Thinking… (54s · esc to interrupt)"}\r\n${activity === "approval" ? "Do you want to proceed?\r\n❯ 1. Yes" : "❯ "}`);
    }
    return;
  }
  if (data === "AW_HISTORY\r") {
    process.stdout.write(Array.from({ length: 300 }, (_, i) => `\r\n\x1b[32mCLAUDE_HISTORY_${i}\x1b[0m`).join("") + "\r\n❯ "); return;
  }
  if (data.includes("\x1b[200~")) paste = true;
  const text = data.replace(/\x1b\[20[01]~/g, "").replace(/\x1b\[[\d;?]*[a-zA-Z]|\x1b/g, "");
  draft += text;
  process.stdout.write(text.replaceAll("\r", "\r\n").replaceAll("\n", "\r\n  "));
  if (data.includes("\x1b[201~")) { paste = false; return; }
  if (paste || !data.includes("\r")) return;
  const question = draft.trim(); draft = "";
  if (!question) return;
  appendFileSync(file, JSON.stringify({ type: "user", sessionId: id, uuid: randomUUID(), cwd, timestamp: new Date().toISOString(), message: { role: "user", content: question } }) + "\n");
  process.stdout.write(`\r\n\x1b[32m● CLAUDE_REPLY ${question}\x1b[0m\r\n✻ Worked for 1s · done\r\n\r\n❯ `);
});
