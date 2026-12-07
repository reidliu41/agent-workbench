import assert from "node:assert/strict";
import headless from "@xterm/headless";
import { locateTerminalQuestions, questionPreview } from "../apps/web/src/terminalQuestions.ts";
import { cleanQuestionText } from "../packages/protocol/src/questions.ts";

const terminal = new headless.Terminal({ cols: 52, rows: 12, scrollback: 1000, allowProposedApi: true });
const write = (text) => new Promise((resolve) => terminal.write(text, resolve));
const prompts = [
  "相同的十个字作为开头，请先处理第一个问题。",
  "相同的十个字作为开头，请处理另一个完全不同的问题。",
  "继续",
  "一个包含中文和英文的长问题，应该在窄终端中自动换行。".repeat(8),
  "请保留第一行\n第二行包含 👨‍👩‍👧‍👦 和更多文字。",
  "继续",
];
const questions = [{ id: "missing", text: "这条问题不在历史里" }, ...prompts.map((text, index) => ({ id: String(index), text }))];
try {
  for (const text of prompts) {
    await write(`\r\n\x1b[48;2;43;47;48m› ${text.replaceAll("\n", "\r\n  ")}\x1b[0m\r\n`);
    for (let line = 0; line < 15; line++) await write(`answer ${line}\r\n`);
  }
  // A quotation in assistant output and an identical live draft must not win.
  await write("› 继续\r\n\r\n\x1b[48;2;43;47;48m› 继续");
  const initial = locateTerminalQuestions(terminal.buffer.normal, questions);
  assert.equal(initial.has("missing"), false);
  for (let index = 0; index < prompts.length; index++) assert.ok(initial.has(String(index)), `missing prompt ${index}`);
  assert.ok(initial.get("0") < initial.get("1"), "shared preview prefixes must keep distinct anchors");
  assert.ok(initial.get("2") < initial.get("5"), "identical questions must use their own occurrences");
  assert.ok(initial.get("5") < terminal.buffer.normal.baseY + terminal.buffer.normal.cursorY - 2, "live draft and assistant quote must be excluded");
  terminal.resize(35, 10);
  const resized = locateTerminalQuestions(terminal.buffer.normal, questions);
  for (let index = 0; index < prompts.length; index++) assert.ok(resized.has(String(index)), `resize lost prompt ${index}`);
  assert.equal(questionPreview("一二三四五六七八九十十一"), "一二三四五六七八九十…");
  assert.equal(questionPreview("👨‍👩‍👧‍👦一二三四五六七八九十"), "👨‍👩‍👧‍👦一二三四五六七八九…");
  assert.equal(cleanQuestionText('<image name=[Image #1] path="/tmp/example.png">\n[Image #1] 这是图片后的问题'), "这是图片后的问题");
  console.log("question anchors ok: Chinese wrapping, multiline input, shared prefixes, repeated questions, draft exclusion, resize, grapheme previews, attachment labels");
} finally { terminal.dispose(); }
