// Run through native-smoke.mjs; all terminal content and sessions are fictional.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { WebSocket } from "ws";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath } = JSON.parse(process.argv[2]);
const sessionId = "00000000-0000-4000-8000-000000000002";
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1500, height: 950 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], dialogs = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
const tasks = await fetch(`${base}/api/tasks?token=${token}`).then((r) => r.json());
const task = tasks.find((item) => item.agentSessionId === sessionId); assert.ok(task);
const socket = new WebSocket(`${base.replace("http", "ws")}/ws?token=${token}`);
await new Promise((done, reject) => { socket.once("open", done); socket.once("error", reject); });
const events = async () => (await readFile(`${statePath}.log`, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const starts = (await events()).filter((item) => item.kind === "tty.start").length;
const nativeState = await readFile(statePath, "utf8");
const rows = ".native-session-output .xterm-rows";
const panel = ".terminal-link-popover";
const pagesBefore = (await browser.pages()).length;
const destination = base + "/api/health?source=terminal-link#L92";
let phase = "open session";
let rendered = 0;
async function render(mode, url, label = "OPEN_SAMPLE_LINK", prefix = "", mouse = false) {
  const marker = `LINK_SAMPLE_${++rendered}`;
  const data = Buffer.from(JSON.stringify({ url, label, prefix, marker, mouse })).toString("base64");
  socket.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data: `AW_LINK ${mode} ${data}\r` }));
  await page.waitForFunction((marker) => document.querySelector(".native-session-output .xterm-rows")?.textContent.includes(marker), {}, marker);
}
async function clickText(text) {
  const point = await page.$eval(rows, (element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes = []; let content = "";
    while (walker.nextNode()) { const node = walker.currentNode; nodes.push({ node, start: content.length, end: content.length + node.textContent.length }); content += node.textContent.replace(/\u00a0/g, " "); }
    const index = content.indexOf(text), endIndex = index + Math.min(text.length, 12);
    const start = nodes.find((item) => item.start <= index && item.end > index), end = nodes.find((item) => item.start < endIndex && item.end >= endIndex);
    if (index >= 0 && start && end) {
      const range = document.createRange(); range.setStart(start.node, index - start.start); range.setEnd(end.node, endIndex - end.start);
      const rect = [...range.getClientRects()].find((rect) => rect.width > 0 && rect.height > 0);
      if (rect) return { x: rect.x + Math.min(rect.width / 2, 20), y: rect.y + rect.height / 2 };
    }
    throw new Error("Visible sample link not found");
  }, text);
  await page.mouse.move(point.x, point.y);
  await new Promise((done) => setTimeout(done, 80));
  await page.mouse.click(point.x, point.y);
}
async function preview(text, expected) {
  await clickText(text); await page.waitForSelector(panel);
  await page.waitForFunction(() => document.activeElement?.matches('.terminal-link-open'));
  assert.equal(await page.$eval('.terminal-link-open', (element) => element.href), expected);
  assert.equal(await page.$eval('.terminal-link-host', (element) => element.textContent.trim()), new URL(expected).host);
  assert.equal((await browser.pages()).length, pagesBefore, "previewing must not open a browser tab");
  assert.deepEqual(dialogs, [], "never fall back to a browser confirm dialog");
}
try {
  await page.goto(`${base}/?token=${token}&backend=codex&session=${sessionId}`, { waitUntil: "networkidle0" });
  await page.waitForFunction((id) => document.querySelector(".native-session-heading code")?.textContent === id, {}, sessionId);
  await page.waitForSelector(rows);
  phase = "OSC link preview and native new-tab navigation";
  await render("osc", destination); await preview("OPEN_SAMPLE_LINK", destination);
  const opened = browser.waitForTarget((target) => target.type() === "page" && target.url() === destination, { timeout: 10000 }).then((target) => target.page());
  await page.click('.terminal-link-open');
  const target = await opened;
  await target.waitForFunction((url) => location.href === url, {}, destination);
  assert.equal(await target.evaluate(() => window.opener), null);
  assert.equal(page.url().includes(`session=${sessionId}`), true);
  await target.close(); await page.bringToFront(); await page.waitForSelector(panel, { hidden: true });

  phase = "normal URL wrapping, Unicode prefix and Escape";
  const long = base + "/api/health?sample=" + "component-".repeat(24) + "#L92";
  await render("plain", long, "", "中🙂 "); await preview(base.slice(0, 20), long);
  const beforeEscape = (await events()).filter((item) => item.kind === "tty.input").length;
  await page.keyboard.press("Escape"); await page.waitForSelector(panel, { hidden: true });
  assert.equal((await events()).filter((item) => item.kind === "tty.input").length, beforeEscape, "dismissal must not send Escape into the agent");

  phase = "keyboard activation stays outside the agent input";
  await render("osc", destination, "KEYBOARD_SAMPLE_LINK"); await preview("KEYBOARD_SAMPLE_LINK", destination);
  const beforeEnter = (await events()).filter((item) => item.kind === "tty.input").length;
  const keyboardTab = browser.waitForTarget((item) => item.type() === "page" && item.url() === destination, { timeout: 10000 }).then((item) => item.page());
  await page.keyboard.press("Enter"); const keyboardPage = await keyboardTab;
  assert.equal(await keyboardPage.evaluate(() => window.opener), null);
  await keyboardPage.close(); await page.bringToFront(); await page.waitForSelector(panel, { hidden: true });
  assert.equal((await events()).filter((item) => item.kind === "tty.input").length, beforeEnter, "opening a link with Enter must not submit the agent composer");

  phase = "hyperlink destination wins over a URL-shaped label";
  const misleadingLabel = "https://label.example.test/visible-text";
  await render("osc", destination, misleadingLabel); await preview("https://label.example", destination);
  await page.click('.native-session-heading h2'); await page.waitForSelector(panel, { hidden: true });

  phase = "compact theme, long address, small viewport and close button";
  const sample = "https://example.com/docs/native-sessions/" + "sample-component/".repeat(18) + "#L92";
  await render("osc", sample, "Review the sample documentation"); await preview("Review the sample", sample);
  await page.screenshot({ path: "/tmp/aw-terminal-link-preview.png" });
  assert.ok(await page.$eval(panel, (element) => getComputedStyle(element).backgroundImage.includes("gradient")));
  await page.setViewport({ width: 920, height: 520 });
  await page.waitForFunction(() => { const r = document.querySelector('.terminal-link-popover')?.getBoundingClientRect(); return r && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
  await page.click('[aria-label="Close link preview"]'); await page.waitForSelector(panel, { hidden: true });
  await page.setViewport({ width: 1500, height: 950 });

  phase = "link lookups must not become terminal mouse input";
  await render("osc", destination, "MOUSE_REPORT_LINK", "", true);
  const beforeMouse = (await events()).filter((item) => item.kind === "tty.input").length;
  await preview("MOUSE_REPORT_LINK", destination);
  const mouseInputs = (await events()).filter((item) => item.kind === "tty.input").slice(beforeMouse);
  assert.equal(mouseInputs.some((item) => /\x1b\[<\d+;\d+;1[Mm]/.test(item.data)), false, "synthetic lookup movements on row 1 must never reach the CLI");
  await page.keyboard.press("Escape"); await page.waitForSelector(panel, { hidden: true });

  phase = "unsupported link protocols";
  for (const value of ["javascript:alert('sample')", "data:text/html,sample", "file:///tmp/sample-link"]) {
    await render("osc", value, "UNSUPPORTED_SAMPLE_LINK"); await clickText("UNSUPPORTED_SAMPLE_LINK");
    assert.equal(await page.$(panel), null); assert.equal((await browser.pages()).length, pagesBefore);
  }

  phase = "close on session change";
  await render("osc", destination, "SWITCH_SESSION_LINK"); await preview("SWITCH_SESSION_LINK", destination);
  const next = "00000000-0000-4000-8000-000000000001";
  await page.evaluate((id) => document.querySelector(`[data-session-id="${id}"] .native-session-row-open`)?.click(), next);
  await page.waitForFunction((id) => document.querySelector(".native-session-heading code")?.textContent === id, {}, next);
  await page.waitForSelector(panel, { hidden: true });
  assert.deepEqual(dialogs, []); assert.deepEqual(errors, []);
  assert.equal((await events()).filter((item) => item.kind === "tty.start").length, starts, "link interactions must not restart the agent");
  assert.equal(await readFile(statePath, "utf8"), nativeState, "link previews must not change native session data");
  console.log("Terminal link browser checks passed: native and plain URLs, wrapped Unicode text, themed preview, exact target in a new tab with no opener, no browser dialogs, Escape/outside/close dismissal, viewport bounds, session changes and no CLI restart.");
} catch (error) {
  console.error("Open browser page paths:", (await browser.pages()).map((item) => new URL(item.url()).pathname));
  await page.screenshot({ path: "/tmp/aw-terminal-link-failure.png" }).catch(() => undefined);
  throw new Error(`Terminal link browser phase: ${phase}`, { cause: error });
} finally { socket.close(); await browser.close(); }
