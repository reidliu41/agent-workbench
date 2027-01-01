#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

if (process.env.AGENT_WORKBENCH_TOKEN !== undefined) throw new Error("Gateway credentials reached the test CLI.");
const statePath = process.env.AGENT_WORKBENCH_TEST_CODEX_STATE;
const logPath = `${statePath}.log`;
const log = (entry) => appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
const read = () => JSON.parse(readFileSync(statePath, "utf8"));
const write = (state) => writeFileSync(statePath, JSON.stringify(state));
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("codex-cli 0.174.0");
} else if (args[0] === "queue") {
  const state = read(), id = args[args.indexOf("--thread") + 1], text = args[args.indexOf("--message") + 1];
  const thread = state.threads.find((item) => item.id === id);
  if (!thread || thread.failQueue) { console.error("Queue refused by fixture."); process.exit(1); }
  log({ kind: "native.queue", id, text, cwd: process.cwd() });
  const timestamp = new Date().toISOString();
  appendFileSync(thread.path, JSON.stringify({ type: "event_msg", timestamp, payload: { type: "user_message", message: text } }) + "\n");
  appendFileSync(thread.path, JSON.stringify({ type: "event_msg", timestamp, payload: { type: "task_complete", last_agent_message: thread.queueReply ?? "Fictional handoff response." } }) + "\n");
  console.log("Queued message.");
} else if (args[0] === "delete") {
  const id = args[1];
  const state = read();
  const target = state.threads.find((thread) => thread.id === id);
  log({ kind: "native.delete", id, args });
  if (!target || !args.includes("--force") || target.failDelete) {
    console.error(target?.failDelete ? "Error: failed to delete session" : "Session not found.");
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
} else if (args[0] === "app-server" && args[1] === "daemon") {
  // This fixture has no managed daemon; the gateway must use native defaults.
  process.exit(0);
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
  const operation = args[0] === "--remote" ? args[2] : args[0] === "--no-daemon" ? args[1] : args[0];
  if (operation !== "resume" || !thread || process.cwd() !== thread.cwd) {
    console.error("WRONG SESSION OR WORKING DIRECTORY"); process.exit(1);
  }
  log({ kind: "tty.start", id, cwd: process.cwd(), args, forceColor: process.env.FORCE_COLOR, colorTerm: process.env.COLORTERM,
    captureBackend: process.env.AGENT_WORKBENCH_CAPTURE_BACKEND, captureSession: process.env.AGENT_WORKBENCH_AGENT_SESSION_ID,
    captureDir: process.env.AGENT_WORKBENCH_CAPTURE_DIR,
    proxy: process.env.HTTPS_PROXY === "http://proxy.invalid:1234" });
  process.stdin.setRawMode?.(true);
  if (args[0] === "--no-daemon" && thread.delayExit) {
    let ignoreHangup = thread.ignoreFirstHangup;
    process.on("SIGHUP", () => {
      log({ kind: "tty.stopping", id });
      if (ignoreHangup) { ignoreHangup = false; return; }
      setTimeout(() => {
        log({ kind: "tty.exit", id });
        process.exit(0);
      }, thread.delayExit);
    });
  }
  // Legacy stream fixtures exercise normal-buffer history independently of the
  // real fullscreen Codex UI, which is checked against the installed CLI.
  const alternateScreen = "";
  process.stdout.write(`${alternateScreen}\x1b[?2004h\x1b[2J\x1b[HSESSION ${id}\r\n\x1b[32mNATIVE COLOR\x1b[0m\r\n> \x1b[6n\x1b[8$p\x1b[?1007$p\x1b]10;?\x07\x1b]11;?\x07`);
  let commandInput = "";
  let linkMouseTracking = false;
  let scrollBenchmark = false;
  let holdRepaint = false;
  let scrollOffset = 6000;
  let scrollExpanded = false;
  let scrollDraft = "";
  let scrollReset = 0;
  function drawScrollBenchmark() {
    const rows = process.stdout.rows || 30;
    // Keep one history entry per row on phones, with a fixed prompt and heading.
    const narrow = process.stdout.columns < 64;
    const lines = narrow ? [holdRepaint ? "› Waiting for repaint" : "› Reading history"] :
      [`SCROLL_OFFSET=${scrollOffset} RESET=${scrollReset}`, `${scrollExpanded ? "▾" : "▸"} Worked for sample task`];
    for (let row = lines.length; row < rows - (narrow ? 4 : 2); row++) {
      const number = String(scrollOffset + row).padStart(5, "0");
      lines.push(narrow ? `History ${number}` :
        `\x1b[32mHistory ${number}\x1b[0m  \x1b[1;38;2;104;216;239mSample output\x1b[0m  ${scrollExpanded ? "Expanded sample details" : "Completed sample response"}`);
    }
    if (narrow) lines.push("↓ Back to bottom · esc", "");
    const footer = narrow ? "Find · esc latest" : "Find · ctrl+p older · ctrl+n newer · esc latest";
    lines.push(`› ${scrollDraft}`, scrollOffset < 9000 ? footer : "Ask Codex to do anything");
    process.stdout.write(`\x1b[?25l\x1b[H\x1b[2J${lines.join("\r\n")}`);
  }
  let drawAnswer;
  process.stdout.on("resize", () => { if (scrollBenchmark) drawScrollBenchmark(); else drawAnswer?.(); });
  function writeQuestion(text, index) {
    appendFileSync(thread.path, `${JSON.stringify({ type: "event_msg", timestamp: new Date().toISOString(), payload: { type: "user_message", message: text } })}\n`);
    const displayed = text.replace(/^<image[^>]*>\s*\[Image #1\]\s*/u, "");
    process.stdout.write(`\r\n\x1b[48;2;43;47;48m› ${displayed.replaceAll("\n", "\r\n  ")}\x1b[0m\r\n`);
    for (let line = 0; line < 12; line++) process.stdout.write(`ANSWER_FOR_${index}_${String(line).padStart(2, "0")}\r\n`);
  }
  process.stdin.on("data", (chunk) => {
    let data = chunk.toString();
    log({ kind: "tty.input", id, data });
    if (/\x1b\[\d+;\d+R|\x1b\[\??\d+;\d+\$y|\x1b\](?:10|11);rgb:/.test(data)) return;
    if (linkMouseTracking) { data = data.replace(/\x1b\[<\d+;\d+;\d+[Mm]/g, ""); if (!data) return; }
    if (data.includes("\x03")) process.exit(0);
    if (/^AW_LINES_(START|MIDDLE|DIALOG|NEXT|DEEP|STRIP|DIGITS|WIDE|LIMIT|OVER|BACK)\r$/.test(data)) {
      const shade = text => "\x1b[48;2;43;47;48m› " + text + "\x1b[K\x1b[0m";
      const questions = ["How do I read a long answer?", "如何理解缓存？"];
      const answers = [["Open the list.", "Choose a question.", "", "Read the reply."],
        ["缓存可以减少重复计算。", "保留已经算出的结果。", "", "重复请求时，复用结果。",
          ...Array.from({ length: 120 }, (_, i) => "Example line " + (i + 5))]];
      const start = data === "AW_LINES_START\r";
      const next = data === "AW_LINES_NEXT\r";
      const deep = data === "AW_LINES_DEEP\r";
      const digits = data === "AW_LINES_DIGITS\r";
      const large = { AW_LINES_WIDE: 9998, AW_LINES_LIMIT: 29997, AW_LINES_OVER: 30001, AW_LINES_BACK: 8191 }[data.trim()];
      const landmarks = [9, 10, 99, 100, 999, 1000, 3808];
      const strip = data === "AW_LINES_STRIP\r";
      const topic = "Explain the example. 请逐步说明每个环节。";
      const excerpt = ["从这里开始看一个例子。", "", "例如：", "", "```js", "const value = 42;", "```", "", "继续看下面的步骤。"];
      if (next || deep) {
        const first = ["A fresh response.", "Still the same terminal."];
        if (next) {
          const item = { type: "UserMessage", content: [{ type: "text", text: topic }] };
          const message = text => ({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
          const answer = [...first, ...Array(2534).fill("例如："), ...excerpt, ...Array(2608).fill("const value = 42;")];
          for (const i of landmarks) answer[i - 1] = "Sample line " + i;
          for (const record of [message(topic), { type: "event_msg", payload: { type: "item_completed", item } },
            message("<subagent_notification>done</subagent_notification>"),
            { type: "event_msg", payload: { type: "task_complete", last_agent_message: answer.join("\n") } }])
            appendFileSync(thread.path, JSON.stringify(record) + "\n");
        }
        questions.splice(0, 2, deep ? "Explain the example. 请…" : topic);
        answers.splice(0, 2, deep ? excerpt.filter(s => !s.startsWith("```")) : first);
      }
      if (start) {
        for (const [i, message] of questions.entries()) {
          for (const payload of [{ type: "user_message", message }, { type: "task_complete", last_agent_message: answers[i].join("\n") }])
            appendFileSync(thread.path, JSON.stringify({ type: "event_msg", payload }) + "\n");
        }
      }
      const lines = start || next || deep ? questions.flatMap((q, i) => [shade(q), "", ...answers[i].slice(0, deep ? 7 : 4).map(s => "  " + s), ""])
        : [shade(questions[1]), ...answers[1].slice(90, 108).map(s => "  " + s)];
      if (strip) lines[0] = "\x1b[48;5;238m             \x1b[0m";
      if (digits) lines.splice(0, lines.length, shade(topic), "", "  A fresh response.", ...landmarks.map(i => "  Sample line " + i));
      if (large) {
        const message = "Explain a very long list.";
        const entry = i => "Long response item " + i;
        if (data === "AW_LINES_WIDE\r") {
          const answer = Array.from({ length: 30006 }, (_, i) => entry(i + 1));
          for (const payload of [{ type: "user_message", message }, { type: "task_complete", last_agent_message: answer.join("\n") }])
            appendFileSync(thread.path, JSON.stringify({ type: "event_msg", payload }) + "\n");
        }
        lines.splice(0, lines.length, shade(message), "", ...Array.from({ length: 6 }, (_, i) => "  " + entry(large + i)));
      }
      function draw() {
        const footer = "\x1b[" + (process.stdout.rows - 4) + ";1H↓ Back to bottom · esc\r\n\r\n" + shade("Ask Codex to do anything") + "\r\n\r\nesc latest";
        process.stdout.write("\x1b[2J\x1b[H" +
          (data === "AW_LINES_DIALOG\r" ? "Select Model and Effort\r\n  Open the list." : lines.join("\r\n") + footer) +
          (digits || large ? " " + process.stdout.columns + "x" + process.stdout.rows : ""));
      }
      if (start) process.stdout.write("\x1b[?1049h");
      draw();
      if (next || digits || large) drawAnswer = draw;
      if (next || data === "AW_LINES_WIDE\r") process.stdout.write("\x1b]7501;state=done:app=codex\x07");
      return;
    }
    const activityCommands = data.split("\r").filter(Boolean).map((line) => /^AW_ACTIVITY (working|idle|approval|noise|status|done|question|permission|failure)$/.exec(line)?.[1]);
    if (activityCommands.length && data.endsWith("\r") && activityCommands.every(Boolean)) {
      for (const activity of activityCommands) {
      if (activity === "noise") process.stdout.write("\x1b[HNative repaint");
      else if (activity === "status") process.stdout.write("\x1b]7501;state=working:app=codex\x07\x1b[2J\x1b[H  >_ Session status\r\n  esc close");
      else if (activity === "question") process.stdout.write("\x1b]7501;state=blocked:app=codex:kind=question\x07");
      else if (activity === "permission") process.stdout.write("\x1b]7501;state=blocked:app=codex:kind=permission\x07");
      else if (activity === "failure") process.stdout.write("\x1b]7501;state=error:app=codex\x07");
      else if (activity === "done") process.stdout.write("\x1b]7501;state=done:app=codex\x07");
      else process.stdout.write(`\x1b[2J\x1b[HSESSION ${id}\r\n${activity === "idle" ? "▸ Worked for 54s" : "• Implementing sample changes (54s • esc to interrupt)"}\r\n${activity === "approval" ? "Would you like to run the following command?\r\n› 1. Yes, proceed (y)" : "› Ask Codex to do anything"}`);
      }
      return;
    }
    if (data === "AW_SCROLL_BENCH\r") {
      scrollBenchmark = true;
      scrollReset++;
      scrollOffset = 6000; scrollExpanded = false; scrollDraft = "";
      process.stdout.write("\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?2004h");
      drawScrollBenchmark();
      return;
    }
    if (scrollBenchmark) {
      if (data === "AW_SCROLL_OUTPUT\r") {
        scrollOffset += 2;
        drawScrollBenchmark();
        return;
      }
      if (data === "AW_SCROLL_HOLD\r" || data === "AW_SCROLL_RENDER\r") {
        holdRepaint = data === "AW_SCROLL_HOLD\r";
        drawScrollBenchmark();
        return;
      }
      if (data === "AW_SCROLL_OFF\r") {
        scrollBenchmark = false;
        process.stdout.write("\x1b[?1006l\x1b[?1000l\x1b[?2004l\x1b[?1049l\x1b[?25h\r\nSCROLL_BENCH_ENDED\r\n");
        return;
      }
      for (const match of data.matchAll(/\x1b\[<(\d+);\d+;(\d+)([Mm])/g)) {
        const button = Number(match[1]);
        if (match[3] !== "M") continue;
        // The real CLI ignores wheel events over the pinned header and composer.
        if (process.stdout.columns < 64 && (Number(match[2]) <= 1 || Number(match[2]) > process.stdout.rows - 4)) continue;
        if ((button & 0x40) !== 0) scrollOffset = Math.max(0, Math.min(9000, scrollOffset + (button & 1 ? 1 : -1)));
        else if (button === 0 && Number(match[2]) === 2) scrollExpanded = !scrollExpanded;
      }
      // The PTY can deliver a flushed wheel batch and the following Escape
      // in one read. Only an Escape after the wheel events returns to latest.
      if (data.endsWith("\x1b[1;5F") || data.endsWith("\x1b")) scrollOffset = 9000;
      scrollDraft += data.replace(/\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[[\d;]*[A-Za-z]|\x1bO[A-Z]|\x1b/g, "");
      if (!holdRepaint) drawScrollBenchmark();
      return;
    }
    process.stdout.write(data.replaceAll("\r", "\r\n> ").replaceAll("\x1b[13;2u", "\r\n  "));
    commandInput += data;
    const link = commandInput.match(/^AW_LINK (osc|plain) ([A-Za-z0-9+/=]+)\r$/);
    if (link) {
      const value = JSON.parse(Buffer.from(link[2], "base64").toString("utf8"));
      linkMouseTracking = Boolean(value.mouse);
      process.stdout.write(linkMouseTracking ? "\x1b[?1003h\x1b[?1006h" : "\x1b[?1003l\x1b[?1006l");
      const text = link[1] === "osc" ? `\x1b]8;;${value.url}\x1b\\${value.label}\x1b]8;;\x1b\\` : value.url;
      const output = `\x1b[2J\x1b[HLink preview sample\r\n\r\n${value.prefix || ""}${text}\r\n${value.marker || ""}\r\n> `;
      process.stdout.write(output.slice(0, 24));
      setTimeout(() => process.stdout.write(output.slice(24)), 5);
    }
    const clipboard = commandInput.match(/^AW_CLIPBOARD(_ST)? ([^\r]*)\r$/);
    if (clipboard) {
      const sequence = `\x1b]52;${clipboard[2]}${clipboard[1] ? "\x1b\\" : "\x07"}`;
      // Split inside the payload to exercise the streaming OSC parser.
      process.stdout.write(sequence.slice(0, 10));
      setTimeout(() => process.stdout.write(sequence.slice(10)), 5);
    }
    const nativeCopy = commandInput.match(/^AW_NATIVE_COPY ([^\r]*)\r$/);
    if (nativeCopy) {
      // Model Codex's successful desktop copy: it forwards to the attached
      // terminal only when the PTY is identified as remote and not inside tmux.
      const remote = process.env.SSH_TTY !== undefined || process.env.SSH_CONNECTION !== undefined;
      const multiplexer = process.env.TMUX !== undefined || process.env.TMUX_PANE !== undefined || process.env.STY !== undefined;
      log({ kind: "native.copy", forwarded: remote && !multiplexer });
      process.stdout.write("\r\nCopied sample chars to host clipboard\r\n");
      if (remote && !multiplexer) process.stdout.write(`\x1b]52;${nativeCopy[1]}\x07`);
    }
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
    if (commandInput.endsWith("AW_LONG_HISTORY\r")) {
      process.stdout.write(Array.from({ length: 10000 }, (_, line) => `\r\n\x1b[32mLONG_HISTORY_${line}\x1b[0m \x1b[1;38;2;104;216;239mSample output\x1b[0m`).join("") + "\r\n> ");
    }
    if (commandInput.endsWith("AW_APPEND\r")) {
      for (let line = 0; line < 20; line++) process.stdout.write(`\r\nLIVE_APPEND_${String(line).padStart(3, "0")}`);
      process.stdout.write("\r\n> ");
    }
    if (commandInput.endsWith("AW_MOUSE\r")) {
      process.stdout.write("\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[HMOUSE_CONTROL");
    }
    if (commandInput.endsWith("AW_MOUSE_OFF\r")) {
      process.stdout.write("\x1b[?1006l\x1b[?1000l\x1b[2J\x1b[HMOUSE_DISABLED");
    }
    if (data.includes("\r")) commandInput = "";
  });
}
