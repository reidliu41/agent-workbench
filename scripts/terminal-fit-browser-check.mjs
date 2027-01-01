// Run through scripts/native-smoke.mjs with an isolated Codex CLI and a real PTY.
import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { WebSocket } from "ws";

const { base, token, statePath } = JSON.parse(process.argv[2]);
assert.ok(statePath.startsWith("/tmp/aw-native-smoke-"));
const id = "00000000-0000-4000-8000-000000000003";
const url = base + "/?token=" + token + "&backend=codex&session=" + id;
const browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
const context = await browser.newContext();
const sender = new WebSocket(base.replace("http", "ws") + "/ws?token=" + token);
const events = [];
const gridSize = /esc latest (\d+)x(\d+)/;
async function tab(width) {
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width, height: 960 });
  await page.addInitScript(() => localStorage.setItem("agent-workbench.terminal-zoom", "130"));
  page.on("websocket", socket => socket.on("framesent", ({ payload }) => {
    const msg = JSON.parse(String(payload));
    if (["terminal.open", "terminal.resize"].includes(msg.type)) events.push([width, msg.type, msg.cols, msg.rows]);
  }));
  await page.goto(url);
  return page;
}
const screen = ".native-terminal-cli .xterm-screen";
const footer = page => page.locator(screen + " .xterm-rows > :last-child");
async function widthOf(page) {
  return page.locator(screen).evaluate(el => Math.round(el.getBoundingClientRect().width));
}
// Headless Chromium can leave every page visible, even after bringToFront.
async function visibility(page, active, hidden = !active) {
  await page.evaluate(({ active, hidden }) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: hidden ? "hidden" : "visible" });
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => active });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event(active ? "focus" : "blur"));
  }, { active, hidden });
}
try {
  if (sender.readyState !== WebSocket.OPEN) await once(sender, "open");
  const small = await tab(1240);
  await small.locator(screen + " .xterm-rows").filter({ hasText: "SESSION" }).waitFor();
  const tasks = await fetch(base + "/api/tasks", { headers: { authorization: "Bearer " + token } });
  const task = (await tasks.json()).find(task => task.agentSessionId === id);
  const command = data => sender.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data: data + "\r" }));
  command("AW_LINES_START");
  await small.locator(screen + " .xterm-rows").filter({ hasText: "缓存" }).waitFor();
  command("AW_LINES_DIGITS");
  await footer(small).filter({ hasText: gridSize }).waitFor();
  const narrowWidth = await widthOf(small);
  const narrow = await footer(small).innerText();
  await visibility(small, false);

  const hiddenFrom = events.length;
  const wide = await tab(2020);
  await footer(wide).filter({ hasText: gridSize }).waitFor();
  await visibility(small, false, false); // A visible but unfocused window.
  await wide.reload();
  await footer(wide).filter({ hasText: gridSize }).waitFor();
  await small.setViewportSize({ width: 1130, height: 850 });
  await small.setViewportSize({ width: 1240, height: 960 });
  await wide.waitForTimeout(250);
  const wideWidth = await widthOf(wide);
  const full = await footer(wide).innerText();
  assert.ok(Number(full.match(gridSize)[1]) > Number(narrow.match(gridSize)[1]) && wideWidth > narrowWidth + 650, JSON.stringify({ narrowWidth, wideWidth, narrow, full, events }));
  assert.ok(!events.slice(hiddenFrom).some(([width, type]) => width === 1240 && type === "terminal.resize"),
    "background status and layout changes must not resize the shared PTY");
  await wide.getByRole("button", { name: "Zoom in", exact: true }).click();
  await wide.waitForFunction(old => {
    const text = document.querySelector(".native-terminal-cli .xterm-rows > :last-child")?.innerText;
    return text !== old && /esc latest \d+x\d+/.test(text);
  }, full);
  assert.ok(Math.abs(await widthOf(wide) - wideWidth) < 20);
  await wide.getByRole("button", { name: "Zoom out", exact: true }).click();
  await footer(wide).filter({ hasText: full }).waitFor();

  await visibility(wide, false);
  await visibility(small, true);
  await footer(small).filter({ hasText: narrow }).waitFor();
  assert.equal(await widthOf(small), narrowWidth);
  await visibility(small, false);
  await visibility(wide, true);
  await footer(wide).filter({ hasText: full }).waitFor();
  assert.equal(await widthOf(wide), wideWidth);
  const count = events.length;
  await visibility(wide, true);
  await wide.waitForTimeout(200);
  assert.equal(events.length, count, "no redundant resize on focus or resize loop");

  await small.addInitScript(() => {
    Object.defineProperty(document, "hidden", { value: true });
    Object.defineProperty(document, "hasFocus", { value: () => false });
  });
  await small.reload();
  await footer(small).filter({ hasText: gridSize }).waitFor();
  assert.equal(await footer(small).innerText(), full, "a background reload must use the existing PTY dimensions");
  assert.equal(await widthOf(wide), wideWidth, "a background reload must not take control");
} finally {
  sender.close();
  await browser.close();
}
