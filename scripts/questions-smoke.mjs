import assert from "node:assert/strict";
import headless from "@xterm/headless";
import { locateTerminalQuestions, questionPreview } from "../apps/web/src/terminalQuestions.ts";
import { cleanQuestionText } from "../packages/protocol/src/questions.ts";
import { invalidateNativeQuestionNavigation, isPassiveTerminalInput, jumpToNativeQuestion, nativeFindEditing } from "../apps/web/src/nativeTranscriptNavigation.ts";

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

// Exercise the native Find transport, including delayed screen acknowledgments.
// A repeated prompt must skip tool matches and the unhighlighted pinned heading.
async function nativeNavigation({ target = "older", findAvailable = true, interrupt = false, composerHint = false } = {}) {
  const screen = new headless.Terminal({ cols: 80, rows: 20, allowProposedApi: true });
  const received = [];
  const matches = ["tool", "newer", "pinned", "older"];
  let position = 0;
  let accepted;
  let current = true;
  const draw = (finding, withMatch = false) => {
    const native = ["older", "newer"].includes(matches[position]);
    const prompt = native ? "› \x1b[7m继续\x1b[27m" : "tool result: \x1b[7m继续\x1b[27m";
    const header = matches[position] === "pinned" ? "› 继续" : "› Some other question";
    setTimeout(() => screen.write(`\x1b[2J\x1b[H${header}\x1b[7;1H${withMatch ? prompt : ""}` +
      "\x1b[17;1H› UNSENT_DRAFT" + (finding ? "\x1b[20;1Henter accept · full transcript · esc cancel\x1b[19;1HFind: " :
        `\x1b[20;1H${composerHint ? "tab to queue message" : "Find · ctrl+p older · ctrl+n newer · esc latest"}\x1b[17;16H`)), 25);
  };
  const send = (data) => {
    received.push(data);
    if (data === "\x1bOR") { if (findAvailable) draw(true); }
    else if (data === "\x05\x15") { assert.ok(nativeFindEditing(screen)); draw(true); }
    else if (data.startsWith("\x05\x15\x1b[200~")) {
      assert.ok(nativeFindEditing(screen), "query text belongs only in acknowledged Find");
      assert.equal(data, "\x05\x15\x1b[200~继续\x1b[201~");
      if (interrupt) current = false;
      else draw(true, true);
    } else if (data === "\x10") { position++; draw(true, true); }
    else if (data === "\r") {
      assert.ok(nativeFindEditing(screen), "Enter must never reach the unsent composer");
      accepted = matches[position]; draw(false, true);
    }
  };
  try {
    await new Promise((resolve) => screen.write("\x1b[?1049h", resolve));
    const result = await jumpToNativeQuestion(screen, [{ id: "first", text: "Earlier question" }, { id: "older", text: "继续" }, { id: "newer", text: "继续" }], target, send, () => current);
    return { result, received, accepted };
  } finally { screen.dispose(); }
}
const older = await nativeNavigation();
assert.equal(older.result, true);
assert.equal(older.accepted, "older", "identical questions must use their own occurrence");
const newer = await nativeNavigation({ target: "newer" });
assert.equal(newer.accepted, "newer");
assert.equal((await nativeNavigation({ composerHint: true })).result, true, "a composer hint can replace the native reading footer");
const unavailable = await nativeNavigation({ findAvailable: false });
assert.equal(unavailable.result, false);
assert.deepEqual(unavailable.received, ["\x1bOR"], "an unavailable Find shortcut must not insert text or submit a prompt");
const interrupted = await nativeNavigation({ interrupt: true });
assert.equal(interrupted.result, false);
assert.equal(interrupted.received.includes("\r"), false, "user interaction cancels pending automatic navigation");
console.log("native question navigation ok: repeated prompts, quoted matches, Find acknowledgment, unavailable bindings, cancellation, no composer submission");

async function pagedNavigation(cancel = false) {
  const screen = new headless.Terminal({ cols: 100, rows: 20, allowProposedApi: true });
  const prompts = Array.from({ length: 12 }, (_, index) => ({ id: String(index), text: `这是编号 ${String(index).padStart(2, "0")} 的独立问题，请定位原来的消息。` }));
  const pages = [0, 0, 1, 2, 2, 3, 4, 6, 7, 7, 10, 11];
  const timers = new Set();
  const controller = new AbortController();
  const received = [];
  let page = 11, finding = false, pinned = true;
  const render = (at = page, find = finding, pin = pinned) => {
    const prompt = prompts[pages[at]].text;
    const displayed = pin ? `${prompt.slice(0, 16)}…` : prompt;
    return "\x1b[2J\x1b[H" + (pin ? "" : "\x1b[3;1H") + `\x1b[48;2;43;47;48m› ${displayed}\x1b[K\x1b[0m` +
      `\x1b[7;1H› ${prompts[6].text}` + // An unshaded tool quote is not a prompt.
      `\x1b[17;1H\x1b[48;2;43;47;48m› ${prompts[6].text}\x1b[K\x1b[0m` + // Identical unsent draft.
      (find ? "\x1b[20;1HType to find · esc cancel\x1b[19;1HFind: " : "\x1b[20;1Henter/esc latest\x1b[?25l\x1b[2;1H");
  };
  const later = (text, ms) => {
    const timer = setTimeout(() => { timers.delete(timer); screen.write(text); }, ms); timers.add(timer);
  };
  const send = (data) => {
    received.push(data);
    assert.equal(data.includes("\r") || data.includes("\x1b[200~"), false, "the paging fast path must not type or submit a prompt");
    if (cancel) { controller.abort(); return; }
    if (data.includes("\x1b[1;5H")) { page = 0; pinned = true; }
    const count = [...data.matchAll(/\x1b\[6~/g)].length;
    if (count) {
      // Native TUI can render halfway through a batch. That frame cannot be
      // mistaken for its final page, even if it contains a plausible prompt.
      later(render(Math.min(page + 1, pages.length - 1), false, true), 1);
      page = Math.min(page + count, pages.length - 1); pinned = true;
    }
    if (data.startsWith("\x1b[27u")) finding = false;
    if (data.endsWith("\x1bOR")) finding = true;
    if (data.includes("\x1b[<0;1;1M")) pinned = false;
    later(render(), 15);
  };
  try {
    await new Promise((resolve) => screen.write(`\x1b[?1049h\x1b[?1000h\x1b[?1006h${render()}`, resolve));
    const result = await jumpToNativeQuestion(screen, prompts, "6", send, () => true, controller.signal);
    if (!cancel) {
      assert.equal(result, true);
      assert.equal(pages[page], 6, "nonuniform pages and clamped bottom must still reach the right prompt");
      assert.ok(received.some((data) => data.includes("\x1b[6~")), "the identical draft must not satisfy the history jump");
      assert.ok(received.some((data) => data.includes("\x1b[<0;1;1M")), "the pinned heading must open its original message");
      assert.equal(nativeFindEditing(screen), false, "paging must leave input focused outside Find");
      const before = received.length;
      assert.equal(await jumpToNativeQuestion(screen, prompts, "6", send, () => true), true);
      assert.equal(received.length, before, "an already-visible question must not search or page again");
      invalidateNativeQuestionNavigation(screen);
    } else {
      assert.equal(result, false);
      assert.equal(received.length, 1, "cancellation must stop the pending page sequence");
    }
  } finally {
    for (const timer of timers) clearTimeout(timer);
    screen.dispose();
  }
}
await pagedNavigation();
await pagedNavigation(true);
console.log("native paging navigation ok: shaded landmarks, pinned header jump, hidden cursor, draft exclusion, batched-frame fence, nonuniform pages, cached/visible jumps, cancellation");
for (const input of ["\x1b[I", "\x1b[O", "\x1b[<35;3;4M", "\x1b[<51;3;4M"]) assert.equal(isPassiveTerminalInput(input), true);
for (const input of ["a", "\r", "\x1b[<0;3;4M", "\x1b[<32;3;4M", "\x1b[<64;3;4M", "\x1b[<65;3;4M"]) assert.equal(isPassiveTerminalInput(input), false);
