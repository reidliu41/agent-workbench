#!/usr/bin/env node
import { readFileSync, appendFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.339 (Claude Code)"); process.exit(0); }
const cwd = process.cwd(), home = process.env.CLAUDE_CONFIG_DIR;
const id = args[args.indexOf(args.includes("--resume") ? "--resume" : "--session-id") + 1];
if (!id || !home) process.exit(2);
const directory = join(home, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
const file = join(directory, `${id}.jsonl`);
const log = (event) => appendFileSync(process.env.AGENT_WORKBENCH_TEST_CLAUDE_LOG, JSON.stringify(event) + "\n");
if (args.includes("--resume") && !existsSync(file)) { console.error("NO CLAUDE CONVERSATION FOUND"); process.exit(3); }
mkdirSync(directory, { recursive: true });
log({ kind: "start", id, cwd, args });
process.stdin.setRawMode?.(true);
process.stdout.write(`\x1b[?2004h\x1b[2J\x1b[HCLAUDE SESSION ${id}\r\nDIRECTORY ${cwd}\r\n`);
if (existsSync(file)) for (const line of readFileSync(file, "utf8").trim().split("\n")) {
  try { const row = JSON.parse(line); if (row.type === "user" && typeof row.message?.content === "string") process.stdout.write(`\x1b[48;2;43;47;48m❯ ${row.message.content}\x1b[0m\r\n\x1b[32m● Saved sample response\x1b[0m\r\n`); } catch {}
}
process.stdout.write("\r\n❯ ");
let draft = "", paste = false;
process.stdin.on("data", (chunk) => {
  const data = chunk.toString(); log({ kind: "input", id, data });
  if (data.includes("\x03")) process.exit(0);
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
