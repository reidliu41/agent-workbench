#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const statePath = process.env.AGENT_WORKBENCH_TEST_CODEX_STATE;
const logPath = `${statePath}.log`;
const log = (entry) => appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
const read = () => JSON.parse(readFileSync(statePath, "utf8"));
const write = (state) => writeFileSync(statePath, JSON.stringify(state));
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("codex-cli native-smoke");
} else if (args[0] === "delete") {
  const id = args[1];
  const state = read();
  const target = state.threads.find((thread) => thread.id === id);
  log({ kind: "native.delete", id, args });
  if (!target || !args.includes("--force") || target.failDelete) {
    console.error(target?.failDelete ? "Session is busy; delete was refused." : "Session not found.");
    process.exit(1);
  }
  const removed = new Set([id]);
  for (let changed = true; changed;) {
    changed = false;
    for (const thread of state.threads) if (thread.parentId && removed.has(thread.parentId) && !removed.has(thread.id)) { removed.add(thread.id); changed = true; }
  }
  for (const thread of state.threads) if (removed.has(thread.id)) { try { unlinkSync(thread.path); } catch {} }
  state.threads = state.threads.filter((thread) => !removed.has(thread.id));
  write(state);
  console.log(`Deleted session ${id}.`);
} else if (args[0] === "app-server") {
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    if (!message.id) return;
    const state = read();
    const params = message.params ?? {};
    log({ kind: "rpc", method: message.method, params });
    let result;
    let error;
    switch (message.method) {
      case "initialize": result = {}; break;
      case "thread/list": {
        const threads = state.threads.filter((thread) => thread.persisted !== false &&
          (params.includedThreadIds ? params.includedThreadIds.includes(thread.id) : thread.indexed !== false) &&
          Boolean(thread.archived) === Boolean(params.archived));
        const offset = Number(params.cursor || 0);
        result = { data: threads.slice(offset, offset + 2), nextCursor: offset + 2 < threads.length ? String(offset + 2) : null };
        break;
      }
      case "thread/read": {
        const thread = state.threads.find((thread) => thread.id === params.threadId && thread.persisted !== false);
        if (thread) result = { thread };
        else error = { message: "thread not loaded" };
        break;
      }
      case "thread/start": {
        const id = randomUUID();
        const thread = { id, cwd: params.cwd, name: null, preview: "", createdAt: Date.now() / 1000, updatedAt: Date.now() / 1000, persisted: false, indexed: false, path: `${statePath}.${id}.jsonl` };
        writeFileSync(thread.path, `${JSON.stringify({ type: "session_meta", payload: { id, cwd: params.cwd } })}\n`);
        state.threads.unshift(thread); write(state); result = { thread }; break;
      }
      case "thread/name/set": {
        const thread = state.threads.find((thread) => thread.id === params.threadId);
        thread.name = params.name; write(state); result = {}; break;
      }
      case "thread/unsubscribe": {
        const thread = state.threads.find((thread) => thread.id === params.threadId);
        thread.persisted = Boolean(thread.name); write(state); result = {}; break;
      }
      default: error = { message: `Unsupported method ${message.method}` };
    }
    process.stdout.write(`${JSON.stringify(error ? { id: message.id, error } : { id: message.id, result })}\n`);
  });
} else {
  const id = args.at(-1);
  const thread = read().threads.find((thread) => thread.id === id && thread.persisted !== false);
  const operation = args[0] === "--remote" ? args[2] : args[0];
  if (operation !== "resume" || !thread || process.cwd() !== thread.cwd) {
    console.error("WRONG SESSION OR WORKING DIRECTORY"); process.exit(1);
  }
  log({ kind: "tty.start", id, cwd: process.cwd(), args, forceColor: process.env.FORCE_COLOR, colorTerm: process.env.COLORTERM });
  process.stdin.setRawMode?.(true);
  const alternateScreen = args.includes("--no-alt-screen") ? "" : "\x1b[?1049h";
  process.stdout.write(`${alternateScreen}\x1b[2J\x1b[HSESSION ${id}\r\n\x1b[32mNATIVE COLOR\x1b[0m\r\n> \x1b[6n\x1b[8$p\x1b[?1007$p\x1b]10;?\x07\x1b]11;?\x07`);
  let commandInput = "";
  function writeQuestion(text, index) {
    appendFileSync(thread.path, `${JSON.stringify({ type: "event_msg", timestamp: new Date().toISOString(), payload: { type: "user_message", message: text } })}\n`);
    const displayed = text.replace(/^<image[^>]*>\s*\[Image #1\]\s*/u, "");
    process.stdout.write(`\r\n\x1b[48;2;43;47;48m› ${displayed.replaceAll("\n", "\r\n  ")}\x1b[0m\r\n`);
    for (let line = 0; line < 12; line++) process.stdout.write(`ANSWER_FOR_${index}_${String(line).padStart(2, "0")}\r\n`);
  }
  process.stdin.on("data", (chunk) => {
    const data = chunk.toString();
    log({ kind: "tty.input", id, data });
    if (/\x1b\[\d+;\d+R|\x1b\[\??\d+;\d+\$y|\x1b\](?:10|11);rgb:/.test(data)) return;
    if (data.includes("\x03")) process.exit(0);
    process.stdout.write(data.replaceAll("\r", "\r\n> ").replaceAll("\x1b[13;2u", "\r\n  "));
    commandInput += data;
    if (commandInput.endsWith("AW_QUESTIONS\r")) {
      for (let index = 0; index < 36; index++) {
        const text = index === 3 ? "这是一个完整的多行问题，第一行不能丢。\n第二行还有需要检查的内容。".repeat(12)
          : index === 5 || index === 17 ? "继续"
          : index === 8 ? '<image name=[Image #1] path="/tmp/example.png">\n[Image #1] 这张截图中的问题，请保留实际提问内容。'
          : `请帮我检查这段代码，问题编号 ${String(index).padStart(2, "0")}，这里包含完整问题和具体上下文。`;
        writeQuestion(text, index);
      }
      process.stdout.write("\r\n\x1b[48;2;43;47;48m› 尚未发送的输入草稿");
    }
    if (commandInput.endsWith("AW_QUESTION_NEW\r")) {
      process.stdout.write("\x1b[0m\r\n");
      writeQuestion("这是会话打开后新追加的问题，目录需要自动更新。", 36);
      process.stdout.write("\r\n\x1b[48;2;43;47;48m› 新的未发送草稿");
    }
    if (commandInput.endsWith("AW_HISTORY\r")) {
      for (let line = 0; line < 300; line++) {
        process.stdout.write(`\r\n\x1b[32mHISTORY_${String(line).padStart(3, "0")}\x1b[0m \x1b[1;38;2;104;216;239mRGB HIGHLIGHT\x1b[0m \x1b[34;4mhttps://example.com\x1b[0m \x1b[35m240\x1b[0m`);
      }
      process.stdout.write("\r\n> ");
    }
    if (commandInput.endsWith("AW_APPEND\r")) {
      for (let line = 0; line < 20; line++) process.stdout.write(`\r\nLIVE_APPEND_${String(line).padStart(3, "0")}`);
      process.stdout.write("\r\n> ");
    }
    if (data.includes("\r")) commandInput = "";
  });
}
