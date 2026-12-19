import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { TERMINAL_THEME } from "../packages/protocol/src/terminal.ts";

// Exercise xterm's real mouse handlers and selection overlay without launching a CLI.
const bundle = await build({ entryPoints: ["apps/web/src/terminalSelection.ts"], bundle: true,
  write: false, format: "iife", globalName: "selection" });
const browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
try {
  const page = await browser.newPage();
  await page.setContent('<div id="cli"></div>');
  await page.addStyleTag({ path: "node_modules/@xterm/xterm/css/xterm.css" });
  await page.addScriptTag({ path: "node_modules/@xterm/xterm/lib/xterm.js" });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(theme => {
    window.term = new Terminal({ theme, cols: 80, rows: 8, fontFamily: "monospace", fontSize: 17 });
    term.open(document.querySelector("#cli"));
    window.copies = [];
    window.reader = selection.attachTerminalSelection(term, result => window.command = result?.text,
      () => {}, () => {}, text => copies.push(text), selection => window.quote = selection?.text);
  }, TERMINAL_THEME);
  const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  async function write(data) {
    await page.evaluate(data => new Promise(resolve => term.write(data, resolve)), data);
    await paint();
  }
  const state = () => page.evaluate(() => ({
    selected: term.hasSelection(), highlighted: !!document.querySelector(".xterm-selection div"), copies,
  }));
  await write("\x1b[?25l");
  const { x, y, width, height } = await page.locator(".xterm-screen").boundingBox();
  const move = (col, row) => page.mouse.move(x + col * width / 80, y + (row + 0.5) * height / 8, { steps: 5 });
  async function drag() {
    await move(0.1, 3);
    await page.mouse.down();
    await move(40, 3);
    await paint();
    assert.ok((await state()).highlighted, "drag remains visible until release");
    await page.mouse.up();
    await paint();
  }

  await drag();
  assert.deepEqual(await state(), { selected: false, highlighted: false, copies: [] });
  await write("\x1b[4;1H       ");
  await drag();
  assert.deepEqual(await state(), { selected: false, highlighted: false, copies: [] });

  const command = "echo hello";
  await write("\x1b[4;1H" + command);
  await drag();
  const selected = { selected: true, highlighted: true, copies: [command] };
  assert.deepEqual(await state(), selected);
  assert.equal(await page.evaluate(() => window.quote), command);
  await write("\x1b[7;1Hother output\x1b[4;1H\x1b[2K" + command);
  assert.deepEqual(await state(), selected, "redrawing text preserves selection without copying again");
  await write("\x1b[4;1H\x1b[2K");
  assert.deepEqual(await state(), { ...selected, selected: false, highlighted: false }, "erased text leaves no bar");

  await write("\x1b[4;1H" + command);
  const boxed = await page.evaluate(({ x, y, width, height }) => {
    reader.start(x + 1, y + 3 * height / 8 + 1);
    reader.finish(x + width / 2, y + height / 2 - 1);
    return window.command;
  }, { x, y, width, height });
  assert.equal(boxed, command);
  assert.deepEqual((await state()).copies, [command], "command boxes do not copy");

  // Shift the viewport so buffer row numbers differ from rendered row numbers.
  await write("\x1b[8;1H\r\n".repeat(10) + "\x1b[2J\x1b[5;1Hfirst\x1b[6;1Hsecond");
  assert.ok(await page.evaluate(() => term.buffer.active.viewportY > 0));
  await move(0.1, 3);
  await page.mouse.down();
  await move(10, 3);
  await write("\x1b[4;1H\x1b[2K");
  assert.ok((await state()).highlighted, "a redraw cannot interrupt an unfinished drag");
  await move(10, 5);
  await page.mouse.up();
  await paint();
  const multi = { ...selected, copies: [command, "\nfirst\nsecond"] };
  assert.deepEqual(await state(), multi);
  await write("\x1b[5;1H\x1b[2K");
  assert.deepEqual(await state(), multi, "keep the selection while any selected text remains");
  await write("\x1b[6;1H\x1b[2K");
  assert.deepEqual(await state(), { ...multi, selected: false, highlighted: false });

  await write("\x1b[?1000h\x1b[?1006h");
  await move(0.1, 3);
  await page.mouse.down();
  await move(10, 3);
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.quote), undefined);
  assert.equal(await page.evaluate(() => {
    reader.nativeCopy("CLI selection");
    reader.nativeCopy("unrelated clipboard event");
    return window.quote;
  }), "CLI selection", "only the first native copy after a drag is eligible");
  await page.evaluate(() => reader.dispose());
  console.log("Terminal selection passed: blank release, copy, redraw, erase, command box and multiline scrollback.");
} finally {
  await browser.close();
}
