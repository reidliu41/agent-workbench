// After the web build, exercise the real gateway and UI against an isolated Codex fixture.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { WebSocket, WebSocketServer } from "ws";

const root = await mkdtemp(join(tmpdir(), "aw-side-smoke-"));
const state = join(root, "state.json");
const command = join(root, "fixture");
const socketDir = join(root, "app-server-control");
const server = createServer();
const wss = new WebSocketServer({ server });
const token = randomUUID();
const threads = [1, 2].map(i => ({ id: randomUUID(), name: "Sample " + i, cwd: root,
  path: join(root, i + ".jsonl"), preview: "Example", createdAt: 1700000000, updatedAt: 1700000000 }));
const calls = [], errors = [];
let browser, app, page;
try {
  await mkdir(socketDir);
  await writeFile(state, JSON.stringify({ threads }));
  await writeFile(command, (await readFile(new URL("fixtures/codex-cli.mjs", import.meta.url), "utf8"))
    .replace("0.174.0", "0.179.0"), { mode: 0o755 });
  await new Promise(resolve => server.listen(join(socketDir, "app-server-control.sock"), resolve));
  Object.assign(process.env, { HOME: root, CODEX_HOME: root, CODEX_CLI_COMMAND: command, AGENT_WORKBENCH_TEST_CODEX_STATE: state,
    AGENT_WORKBENCH_TEST_SKILLS_HOME: root, AGENT_WORKBENCH_CAPTURE_DIR: join(root, "captures") });
  const { createWorkbenchServer } = await import("../apps/server/src/index.ts");
  ({ app } = await createWorkbenchServer({ token, port: 0, storePath: join(root, "work.json"), worktreeRoot: join(root, "projects"), skillHome: root }));
  const base = "http://127.0.0.1:" + app.server.address().port;
  const { features } = await (await fetch(base + "/api/health")).json();
  assert.equal(features.sideChat, 1);
  const unauthorized = new WebSocket(base.replace("http:", "ws:") + "/ws/side-chat/test?token=invalid");
  assert.equal((await once(unauthorized, "close"))[0], 1008);

  browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 1440, height: 840 } });
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(7000);
  const [first, second] = threads;
  const samples = () => calls.filter(call => call.method === "thread/sample");
  const wait = async test => {
    for (let i = 0; i < 150; i++) { if (test()) return; await delay(20); }
    throw new Error("Timed out waiting for the test daemon");
  };
  wss.on("connection", ws => ws.on("message", raw => {
    const { method, params, id } = JSON.parse(String(raw));
    calls.push({ method, params });
    const reply = result => ws.send(JSON.stringify({ id, result }));
    if (method === "initialize") reply({});
    if (method === "thread/turns/list") {
      assert.deepEqual(params, { threadId: params.threadId, limit: 1, sortDirection: "desc", itemsView: "notLoaded" });
      reply({ data: [{ id: "current-" + params.threadId, status: "inProgress" }] });
    }
    if (method !== "thread/sample") return;
    assert.equal(params.expectedTurnId, "current-" + params.threadId);
    assert.ok(params.stream && params.allowInProgressTurn);
    if (params.prompt.includes("UNSUPPORTED")) {
      ws.send(JSON.stringify({ id, error: { code: -32601 } }));
      return;
    }
    if (params.prompt.includes("TIMEOUT")) {
      ws.send(JSON.stringify({ id, error: { code: -32603, message: "sample timed out (private details)" } }));
      return;
    }
    for (const [requestId, delta] of [[-1, "Wrong reply"], [id, "Answering"]])
      ws.send(JSON.stringify({ method: "thread/sample/textDelta", params: { requestId, delta } }));
    if (!params.prompt.includes("HOLD")) reply({ sourceTurnId: params.expectedTurnId, text: "Reply **" + samples().length + "**" });
  }));
  const logs = async () => (await readFile(state + ".log", "utf8")).trim().split("\n").map(JSON.parse);
  const address = "/?token=" + token + "&backend=codex&session=" + first.id;
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } });
  });
  await page.goto(base + address);
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("SESSION"));
  const toggle = page.locator(".side-toggle");
  const panel = page.getByRole("dialog", { name: "Side Chat" });
  const input = panel.getByLabel("Side question");
  const ask = async text => { await input.fill(text); await input.press("Enter"); };
  const drag = async (from, dx, dy, offset = 2) => {
    const { x, y } = await from.boundingBox();
    await page.mouse.move(x + offset, y + offset);
    await page.mouse.down();
    await page.mouse.move(x + offset + dx, y + offset + dy, { steps: 10 });
    await page.mouse.up();
  };
  const preview = async name => {
    if (process.env.AW_SIDE_PREVIEW_DIR)
      await page.screenshot({ path: join(process.env.AW_SIDE_PREVIEW_DIR, name + ".png") });
  };
  const terminal = page.locator(".xterm-screen");
  const before = await terminal.boundingBox();
  assert.equal(samples().length, 0);
  assert.ok(!await page.evaluate(() => performance.getEntriesByType("resource")
    .some(r => r.name.includes("/SideChatWindow-"))), "lazy window loaded before use");
  const tasks = await (await fetch(base + "/api/tasks?token=" + token)).json();
  const task = tasks.find(t => t.agentSessionId === first.id);
  const socketUrl = base.replace("http:", "ws:") + "/ws/side-chat/" + task.id + "?token=" + token;
  const invalid = new WebSocket(socketUrl);
  await once(invalid, "open");
  const rejected = once(invalid, "message");
  invalid.send(JSON.stringify({ question: "x".repeat(4001), history: [] }));
  assert.equal(JSON.parse(String((await rejected)[0])).type, "error");
  assert.equal(calls.length, 0, "invalid request reached the daemon");
  await drag(terminal, 62, 0);
  await page.getByText("Ask in Side Chat", { exact: true }).click();
  await input.waitFor();
  const passage = await panel.locator("blockquote").innerText();
  assert.match(passage, /^SESS/);
  assert.equal(await page.evaluate(() => window.copied.trim()), passage.trim());
  assert.equal(samples().length, 0);
  assert.deepEqual(await terminal.boundingBox(), before);
  await preview("side");
  await ask("怎么理解？");
  await panel.locator(".side-answer").waitFor();
  assert.ok(samples()[0].params.prompt.includes(passage));
  assert.equal(samples()[0].params.threadId, first.id);
  await input.fill("继续");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await input.press("Shift+Enter");
  assert.equal(samples().length, 1);
  await input.press("Enter");
  await panel.locator(".side-answer").nth(1).waitFor();
  assert.match(samples()[1].params.prompt, /怎么理解？.*Reply/);
  const original = await panel.boundingBox();
  await drag(panel.locator("header"), -60, -25, 15);
  assert.equal((await panel.boundingBox()).x, original.x - 60);
  await drag(panel.locator(".side-grip"), 28, 20);
  assert.equal((await panel.boundingBox()).width, original.width + 28);
  await panel.getByLabel("Maximize Side Chat").click();
  assert.ok((await panel.boundingBox()).width > original.width);
  await panel.getByLabel("Restore Side Chat").click();
  await input.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await toggle.click();
  assert.equal(await panel.locator(".side-answer").count(), 2);
  await ask("HOLD");
  await panel.getByText("Answering", { exact: true }).waitFor();
  const concurrent = new WebSocket(socketUrl);
  assert.equal((await once(concurrent, "close"))[0], 1013);
  await panel.getByText("Stop", { exact: true }).click();
  await wait(() => calls.some(c => c.method === "thread/sample/cancel"));
  assert.equal(await input.inputValue(), "HOLD");
  assert.equal(samples().length, 3, "Stop must not resubmit the question");
  await panel.getByText("+ New").click();
  assert.equal(await panel.locator(".side-answer").count(), 0);
  await ask("UNSUPPORTED");
  await panel.getByRole("alert").waitFor();
  assert.equal(await input.inputValue(), "UNSUPPORTED");
  await ask("TIMEOUT");
  await panel.getByRole("alert").filter({ hasText: "Codex timed out" }).waitFor();
  assert.doesNotMatch(await panel.innerText(), /private details/);
  assert.equal(await input.inputValue(), "TIMEOUT");
  await panel.getByLabel("Close Side Chat").click();
  await terminal.click();
  await page.keyboard.type("AW_HISTORY");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("HISTORY_299"));
  await page.mouse.wheel(0, -900);
  await page.waitForFunction(() => !document.querySelector(".xterm-rows").textContent.includes("HISTORY_299"));
  await delay(250);
  const reading = await terminal.innerText();
  assert.match(reading, /HISTORY_/);
  await toggle.click();
  await panel.getByText("+ New").click();
  await ask("Reading history");
  await panel.locator(".side-answer").waitFor();
  assert.equal(await terminal.innerText(), reading, "main scroll position changed");
  await panel.getByLabel("Close Side Chat").click();
  await page.locator(".native-session-row").filter({ hasText: second.name }).dragTo(page.locator(".native-session-view"));
  await page.locator(".terminal-status.running").nth(1).waitFor();
  await toggle.nth(1).click();
  assert.equal(await input.inputValue(), "");
  await ask("Different session");
  await panel.locator(".side-answer").waitFor();
  assert.equal(samples().at(-1).params.threadId, second.id);
  assert.ok(!samples().at(-1).params.prompt.includes("怎么理解"));
  await preview("split");
  assert.ok(!(await logs()).some(e => e.kind === "tty.input" && /HOLD|UNSUPPORTED|继续|怎么理解|Different session/.test(e.data)));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/mobile" + address);
  await page.locator(".terminal-status.running").first().waitFor();
  await page.locator(".mobile-tools").click();
  await preview("tools");
  await toggle.click();
  await input.waitFor();
  await preview("mobile");
  const rect = await panel.boundingBox();
  assert.ok(rect.x >= 0 && rect.x + rect.width <= 390 && rect.y >= 0 && rect.y + rect.height <= 844);
  await page.setViewportSize({ width: 390, height: 345 });
  await page.waitForFunction(() => document.querySelector(".side-log").clientHeight > 90 &&
    document.querySelector(".side-compose").getBoundingClientRect().bottom <= 345);
  await preview("keyboard");
  await ask("Mobile");
  await panel.locator(".side-answer").waitFor();
  assert.equal(samples().at(-1).params.threadId, first.id);
  assert.deepEqual(errors, []);
  console.log("Side Chat passed: auth, copy and quote, follow-ups, IME, layout, stream cancellation, unsupported CLI, split isolation and mobile.");
} catch (e) {
  console.error(errors, await page?.locator("body").innerText().then(text => text.slice(-350)).catch(() => ""));
  throw e;
} finally {
  await browser?.close();
  if (app?.server.listening) {
    const api = "127.0.0.1:" + app.server.address().port;
    const tasks = await (await fetch("http://" + api + "/api/tasks?token=" + token)).json();
    const control = new WebSocket("ws://" + api + "/ws?token=" + token);
    await once(control, "open");
    for (const task of tasks) control.send(JSON.stringify({ type: "terminal.stop", taskId: task.id }));
    control.close();
    await once(control, "close");
  }
  for (const peer of wss.clients) peer.terminate();
  wss.close(); server.close();
  await app?.close();
  await delay(100);
  await rm(root, { recursive: true, force: true });
}
