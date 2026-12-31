// Run through either native smoke harness. All content and sessions are fictional.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { WebSocket } from "ws";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, logPath } = JSON.parse(process.argv[2]);
const backend = statePath ? "codex" : "claude";
const sessionId = backend === "codex" ? "00000000-0000-4000-8000-000000000002" : "10000000-0000-4000-8000-000000000002";
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1600, height: 1000 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
await page.evaluateOnNewDocument(() => {
  Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
  window.__paneInputs = [];
  const Original = window.WebSocket;
  window.WebSocket = class extends Original {
    send(data) {
      try { const message = JSON.parse(data); if (["terminal.input", "shell.input"].includes(message.type)) window.__paneInputs.push(message); } catch {}
      return super.send(data);
    }
  };
});
const errors = [], dialogs = [], requests = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
page.on("request", (request) => requests.push(request.url()));
const shell = ".native-project-shell", shellRows = `${shell} .xterm-rows`, agentRows = ".native-session-output .xterm-rows";
const popover = ".terminal-link-popover", agentZoom = '[aria-label="Terminal zoom percentage"]', shellZoom = '[aria-label="Shell zoom percentage"]';
const destination = `${base}/api/health?source=shell-link#L92`;
const events = async () => (await readFile(statePath ? `${statePath}.log` : logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function wait(check, label) {
  for (let attempt = 0; attempt < 100; attempt++) { if (await check()) return; await delay(50); }
  throw new Error(`Timed out: ${label}`);
}
let socket, task, phase = "open session", markerCount = 0, output = "";
const font = (selector) => page.$eval(selector, (element) => parseFloat(getComputedStyle(element).fontSize));
const text = (selector) => page.$eval(selector, (element) => element.textContent);
const send = (data) => socket.send(JSON.stringify({ type: "shell.input", taskId: task.id, data }));
async function printShell(value) {
  const marker = `SHELL_LINK_FIXTURE_${++markerCount}`;
  const encoded = Buffer.from(`\x1b[2J\x1b[H${value}\r\n${marker}\r\n`).toString("base64");
  // The echoed command contains only base64; click the actual command output.
  send(`printf '%s' '${encoded}' | base64 -d\r`);
  await page.waitForFunction(({ selector, marker }) => document.querySelector(selector)?.textContent.includes(marker), {}, { selector: shellRows, marker });
}
async function clickText(value, meta = false) {
  const point = await page.$eval(shellRows, (element, value) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), nodes = []; let content = "";
    while (walker.nextNode()) {
      const node = walker.currentNode;
      nodes.push({ node, start: content.length, end: content.length + node.textContent.length });
      content += node.textContent.replace(/\u00a0/g, " ");
    }
    const index = content.indexOf(value), endIndex = index + Math.min(value.length, 12);
    const first = nodes.find((item) => item.start <= index && item.end > index), last = nodes.find((item) => item.start < endIndex && item.end >= endIndex);
    if (index >= 0 && first && last) {
      const range = document.createRange(); range.setStart(first.node, index - first.start); range.setEnd(last.node, endIndex - last.start);
      const rect = [...range.getClientRects()].find((rect) => rect.width > 0 && rect.height > 0);
      if (rect) return { x: rect.x + Math.min(rect.width / 2, 20), y: rect.y + rect.height / 2 };
    }
    throw new Error("Visible shell link not found");
  }, value);
  await page.mouse.move(point.x, point.y); await delay(80);
  if (meta) await page.keyboard.down("Meta");
  try { await page.mouse.click(point.x, point.y); } finally { if (meta) await page.keyboard.up("Meta"); }
}
async function preview(label, expected, meta = false) {
  const pageCount = (await browser.pages()).length, requestOffset = requests.length;
  await page.evaluate(() => { window.__paneInputs = []; });
  await clickText(label, meta); await page.waitForSelector(popover);
  await page.waitForFunction(() => document.activeElement?.matches(".terminal-link-open"));
  assert.equal(await page.$eval(".terminal-link-open", (element) => element.href), expected);
  assert.equal((await browser.pages()).length, pageCount, "preview alone must not open a tab");
  assert.equal(requests.slice(requestOffset).includes(expected.split("#")[0]), false, "preview must not fetch the destination");
  assert.deepEqual(await page.evaluate(() => window.__paneInputs.filter((message) => !/^\x1b\[[IO]$/.test(message.data))), [], "previewing a shell link must not send keyboard text into either pane");
  assert.deepEqual(dialogs, []);
}
async function openShell() {
  await page.click('[aria-label="Toggle shell"]');
  await page.waitForFunction(() => document.querySelector(".native-shell-controls .terminal-status")?.textContent === "running");
  await page.waitForSelector(shellZoom);
}
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}&session=${sessionId}`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.querySelector(".native-agent-controls .terminal-status")?.textContent === "running");
  const starts = (await events()).filter((event) => event.kind === (statePath ? "tty.start" : "start")).length;
  const nativeState = statePath ? await readFile(statePath, "utf8") : undefined;
  task = (await fetch(`${base}/api/tasks?token=${token}`).then((response) => response.json())).find((item) => item.agentSessionId === sessionId);
  assert.ok(task);
  socket = new WebSocket(`${base.replace("http", "ws")}/ws?token=${token}`);
  socket.on("message", (raw) => { const message = JSON.parse(String(raw)); if (message.type === "shell.output" && message.taskId === task.id) output += message.data; });
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  await openShell(); socket.send(JSON.stringify({ type: "shell.open", taskId: task.id }));
  await wait(() => output.length > 0, "shell attachment");
  send("AW_SHELL_TEST_SENTINEL=kept; printf '\\nSHELL_PID_INITIAL=%s\\n' \"$$\"\r");
  await wait(() => /SHELL_PID_INITIAL=\d+/.test(output), "initial shell PID");
  const pid = output.match(/SHELL_PID_INITIAL=(\d+)/)[1];

  phase = "plain shell URL, preview and new browser tab";
  await printShell(`remote: Create a pull request for 'sample-branch' by visiting:\r\nremote:   ${destination}`);
  await preview(destination, destination);
  assert.ok(await page.$eval(popover, (element) => getComputedStyle(element).backgroundImage.includes("gradient")));
  const opened = browser.waitForTarget((target) => target.type() === "page" && target.url() === destination).then((target) => target.page());
  await page.click(".terminal-link-open"); const child = await opened;
  assert.equal(await child.evaluate(() => window.opener), null);
  await child.close(); await page.bringToFront(); await page.waitForSelector(popover, { hidden: true });

  phase = "Cmd-click shell URL and Escape restores only Shell focus";
  await printShell(destination); await preview(destination, destination, true);
  await page.keyboard.press("Escape"); await page.waitForSelector(popover, { hidden: true });
  assert.equal(await page.$eval(`${shell} textarea.xterm-helper-textarea`, (element) => document.activeElement === element), true);
  assert.equal(await page.$eval(".native-session-output textarea.xterm-helper-textarea", (element) => document.activeElement === element), false);

  phase = "wrapped shell URL and OSC hyperlink destination";
  const wrapped = `${base}/api/health?sample=${"component-".repeat(18)}#L92`;
  await printShell(`remote: ${wrapped}`); await preview(base.slice(0, 20), wrapped);
  await page.click('[aria-label="Close link preview"]'); await page.waitForSelector(popover, { hidden: true });
  await printShell(`\x1b]8;;${destination}\x1b\\https://label.example.test/visible\x1b]8;;\x1b\\`);
  await preview("https://label.example", destination);
  await page.click(".native-project-shell-heading h3"); await page.waitForSelector(popover, { hidden: true });

  phase = "separate Shell and Agent CLI font controls";
  assert.equal(await text(agentZoom), "120%"); assert.equal(await text(shellZoom), "100%");
  const agentFont = await font(agentRows), initialShellFont = await font(shellRows);
  for (let i = 0; i < 3; i++) await page.click('[aria-label="Shell zoom in"]');
  await page.waitForFunction(() => document.querySelector('[aria-label="Shell zoom percentage"]')?.textContent === "130%");
  await wait(async () => (await font(shellRows)) > initialShellFont, "shell font growth");
  assert.equal(await text(agentZoom), "120%"); assert.equal(await font(agentRows), agentFont);
  const grownShellFont = await font(shellRows);
  await page.click('[aria-label="Zoom in"]'); await page.click('[aria-label="Zoom in"]');
  assert.equal(await text(agentZoom), "140%"); assert.equal(await text(shellZoom), "130%"); assert.equal(await font(shellRows), grownShellFont);
  for (let i = 0; i < 7; i++) await page.click('[aria-label="Shell zoom in"]');
  assert.equal(await text(shellZoom), "200%"); assert.equal(await page.$eval('[aria-label="Shell zoom in"]', (element) => element.disabled), true);
  for (let i = 0; i < 12; i++) await page.click('[aria-label="Shell zoom out"]');
  assert.equal(await text(shellZoom), "80%"); assert.equal(await page.$eval('[aria-label="Shell zoom out"]', (element) => element.disabled), true);
  for (let i = 0; i < 7; i++) await page.click('[aria-label="Shell zoom in"]');
  assert.equal(await text(shellZoom), "150%");
  const preferences = await page.evaluate(() => [localStorage.getItem("agent-workbench.terminal-zoom"), localStorage.getItem("agent-workbench.shell-zoom")]);
  assert.deepEqual(preferences, ["140", "150"]);

  phase = "link lookup after Shell zoom and small viewport bounds";
  await printShell(destination); await preview(base.slice(0, 20), destination);
  await page.setViewport({ width: 960, height: 600 });
  await page.waitForFunction(() => { const rect = document.querySelector(".terminal-link-popover")?.getBoundingClientRect(); return rect && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight; });
  await page.screenshot({ path: `/tmp/aw-shell-link-preview-${backend}.png` });
  await page.click('[aria-label="Close link preview"]'); await page.waitForSelector(popover, { hidden: true });
  await page.setViewport({ width: 1600, height: 1000 });

  phase = "collapse and reload preserve separate zoom and the shell process";
  await page.click('[aria-label="Toggle shell"]'); await page.waitForSelector(shell, { hidden: true });
  await openShell(); assert.equal(await text(shellZoom), "150%"); assert.equal(await text(agentZoom), "140%");
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(agentZoom); assert.equal(await text(agentZoom), "140%");
  // An open Shell is remembered per session, so it returns without a second toggle.
  await page.waitForSelector(shellZoom); assert.equal(await text(shellZoom), "150%");
  send("printf '\\nSHELL_PID_FINAL=%s SENTINEL=%s\\n' \"$$\" \"$AW_SHELL_TEST_SENTINEL\"\r");
  await wait(() => output.includes(`SHELL_PID_FINAL=${pid} SENTINEL=kept`), "same shell process and draft environment after zoom/collapse/reload");
  assert.equal(await page.$eval(agentRows, (element) => element.textContent.includes("SHELL_PID_FINAL")), false);
  assert.equal((await events()).filter((event) => event.kind === (statePath ? "tty.start" : "start")).length, starts);
  if (nativeState) assert.equal(await readFile(statePath, "utf8"), nativeState);
  assert.deepEqual(dialogs, []); assert.deepEqual(errors, []);
  console.log(`Shell browser checks passed (${backend}): plain/wrapped/OSC links, Cmd-click, themed preview and exact new-tab target, focus ownership, independent persisted zoom and bounds, reload/collapse, same shell PID and unchanged agent.`);
} catch (error) {
  await page.screenshot({ path: `/tmp/aw-shell-failure-${backend}.png` }).catch(() => undefined);
  throw new Error(`Shell browser phase: ${backend} ${phase}`, { cause: error });
} finally { socket?.close(); await browser.close(); }
