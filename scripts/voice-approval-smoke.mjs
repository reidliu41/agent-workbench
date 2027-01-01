// Run after the web build with node --import tsx scripts/voice-approval-smoke.mjs
// Real isolated gateway, Unix RPC bridge and Chromium. Both speech and the
// Codex peer are fixtures. Never authorize a host command in this test.
import { selectWorkspaceView } from "./workspace-views.mjs";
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
import { VOICE_WINDOW_MS } from "@agent-workbench/protocol";
import "./approval-gateway-smoke.mjs";

const root = await mkdtemp(join(tmpdir(), "aw-voice-smoke-"));
const state = join(root, "state.json");
const command = join(root, "fixture");
const socketDir = join(root, "app-server-control");
const server = createServer();
const wss = new WebSocketServer({ server });
const token = randomUUID();
const threads = [1, 2].map(i => ({ id: randomUUID(), name: "Sample " + i, cwd: root,
  path: join(root, i + ".jsonl"), preview: "Example", createdAt: 1700000000, updatedAt: 1700000000 }));
const terminals = [], replies = [], errors = [];
let browser, app, page;
try {
  await mkdir(socketDir);
  await writeFile(state, JSON.stringify({ threads }));
  await writeFile(command, (await readFile(new URL("fixtures/codex-cli.mjs", import.meta.url), "utf8"))
    .replace("0.174.0", "0.177.4"), { mode: 0o755 });
  await new Promise(resolve => server.listen(join(socketDir, "app-server-control.sock"), resolve));
  Object.assign(process.env, { HOME: root, CODEX_HOME: root, CODEX_CLI_COMMAND: command, AGENT_WORKBENCH_TEST_CODEX_STATE: state,
    AGENT_WORKBENCH_TEST_SKILLS_HOME: root, AGENT_WORKBENCH_CAPTURE_DIR: join(root, "captures") });
  const { createWorkbenchServer } = await import("../apps/server/src/index.ts");
  ({ app } = await createWorkbenchServer({ token, port: 0, storePath: join(root, "work.json"), worktreeRoot: join(root, "projects"), skillHome: root }));
  const base = "http://127.0.0.1:" + app.server.address().port;
  const { features } = await (await fetch(base + "/api/health")).json();
  assert.equal(features.voiceWindowMs, VOICE_WINDOW_MS);
  assert.equal(features.approvalChoices, 1);
  const unauthorized = new WebSocket(base.replace("http:", "ws:") + "/ws/voice?token=invalid");
  assert.equal((await once(unauthorized, "close"))[0], 1008);

  browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
  const context = await browser.newContext({ viewport: { width: 1440, height: 840 } });
  page = await context.newPage();
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(7000);
  const messages = [];
  page.on("websocket", ws => {
    if (new URL(ws.url()).pathname === "/ws/voice") ws.on("framereceived", e => messages.push(JSON.parse(e.payload)));
  });
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url, ...args) {
        super(url, ...args);
        if (new URL(url).searchParams.has("activity")) window.activitySocket = this;
      }
    };
    window.readers = [];
    window.announcements = [];
    window.devices = 0;
    window.micRequests = 0;
    window.peak = 0;
    window.speechAvailable = true;
    window.voiceAvailable = true;
    window.SpeechRecognition = class {
      get processLocally() { return this.local; }
      set processLocally(value) { this.local = value; }
      static async available(config) { return config.processLocally && window.speechAvailable ? "available" : "unavailable"; }
      start() {
        if (!this.local || this.lang !== "en-US" || window.talking) throw new Error("Unsafe microphone start");
        window.readers.push(this);
        window.peak = Math.max(window.peak, ++window.devices);
        this.onstart();
      }
      abort() { --window.devices; this.onend(); }
    };
    Object.defineProperty(window, "speechSynthesis", { value: Object.assign(new EventTarget(), {
      getVoices: () => [{ lang: "en-US", localService: window.voiceAvailable }],
      speak: message => {
        window.talking = true;
        window.announcements.push(message.text);
        window.playback = setTimeout(() => { window.talking = false; message.onend(); }, 50);
      },
      cancel: () => { clearTimeout(window.playback); window.talking = false; },
    }) });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    navigator.mediaDevices.getUserMedia = async () => {
      window.micRequests++;
      return { getTracks: () => [{ stop() {} }] };
    };
  });
  const [a, b] = threads.map(t => t.id);
  const row = id => page.locator('.native-session-row[data-session-id="' + id + '"]');
  const toggle = async (id, mode = "Voice Approval") => {
    await row(id).locator(".session-actions-button").click();
    await page.getByRole("menuitemcheckbox", { name: mode }).click();
  };
  const indicator = id => row(id).locator(".voice-mic");
  const card = page.locator(".voice-popup");
  const rows = card.locator(".approval-request");
  const front = rows.first();
  let lastTicket;
  const inspect = async command => {
    await page.waitForFunction(previous => {
      const first = document.querySelector(".approval-request");
      return first && first.dataset.ticket !== previous && first.querySelector('[role="timer"]');
    }, lastTicket);
    lastTicket = await front.getAttribute("data-ticket");
    await front.locator(".approval-name").evaluate(el => {
      if (el.getAttribute("aria-expanded") === "false") el.click();
    });
    assert.equal(await front.locator("pre").textContent(), command);
  };
  const countdown = card.getByRole("timer");
  const skip = front.getByRole("button", { name: "Skip", exact: true });
  const after = front.getByRole("checkbox", { name: "After 3 min" });
  const immediately = front.getByRole("checkbox", { name: "Immediately" });
  const checkHeader = async () => {
    assert.equal(await skip.innerText(), "Skip");
    assert.equal(await countdown.textContent(), "3:00 left");
    assert.equal(await card.locator(".voice-progress").count(), 0);
  };
  const remaining = time => countdown.filter({ hasText: time + " left" });
  const say = (text, index = -1, final = true) => page.evaluate(([text, index, final]) =>
    window.readers.at(index).onresult({ results: [Object.assign([{ transcript: text }], { isFinal: final })] }), [text, index, final]);
  const listen = async cmd => {
    await inspect(cmd);
    await card.getByText("Listening", { exact: true }).waitFor();
    await checkHeader();
  };
  const endAttempt = async (error = "no-speech") => page.evaluate(error => {
    const last = window.readers.at(-1);
    if (error) last.onerror({ error });
    --window.devices;
    last.onend();
    return window.readers.length - 1;
  }, error);
  // Headless tabs can all be visible at once. Exercise the same DOM signals
  // deterministically, including late recognition events from the old mic.
  const setHidden = hidden => page.evaluate(hidden => {
    if (hidden) Object.defineProperty(document, "hidden", { configurable: true, value: true });
    else delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  const wait = async test => {
    for (let i = 0; i < 150; i++) { if (test()) return; await delay(20); }
    throw new Error("Timed out waiting for voice messages");
  };
  const url = base + "/?token=" + token + "&backend=codex&session=" + a;
  const graph = base + "/api/session-graph?token=" + token + "&backendId=codex";
  const { revision } = await (await fetch(graph)).json();
  assert.ok((await fetch(graph, { method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ backendId: "codex", revision, operation: { type: "stack.create", name: "Test", sessionIds: [a, b] } }) })).ok);
  await page.goto(url);
  await page.locator(".terminal-status.running").first().waitFor();
  const tty = (await readFile(state + ".log", "utf8")).trim().split("\n").map(JSON.parse).find(e => e.kind === "tty.start");
  async function attach(threadId) {
    const peer = once(wss, "connection");
    const ui = new WebSocket("ws+unix://" + tty.args[1].slice(7) + ":/rpc");
    terminals.push(ui);
    const open = once(ui, "open");
    const [daemon] = await peer;
    await open;
    const resume = { id: 1, method: "thread/resume", params: { threadId, excludeTurns: true } };
    const received = once(daemon, "message");
    ui.send(JSON.stringify(resume));
    assert.deepEqual(JSON.parse(String((await received)[0])), resume, "modern resume unchanged");
    daemon.on("message", raw => replies.push({ threadId, ...JSON.parse(raw) }));
    const nativePrompts = [];
    ui.on("message", raw => {
      const message = JSON.parse(String(raw));
      if (message.method === "item/commandExecution/requestApproval") nativePrompts.push(message.id);
    });
    return {
      ui, nativePrompts, send: msg => daemon.send(JSON.stringify(msg)),
      request(id, command, extra = {}) {
        this.send({ id, method: "item/commandExecution/requestApproval",
          params: { threadId, command, cwd: "/sample", itemId: "item" + id, turnId: "test", ...extra } });
      },
    };
  }
  const one = await attach(a), two = await attach(b);
  await wait(() => messages.some(m => m.type === "ready"));
  assert.equal(await page.locator(".voice-mic").count(), 0);
  await page.evaluate(() => window.voiceAvailable = false);
  const buttons = front.locator(".approval-buttons button");
  const prefix = ["sample", "--check", "https://example.invalid/path/" + "a".repeat(480)];
  const rule = { acceptWithExecpolicyAmendment: { execpolicy_amendment: prefix } };
  const offered = { availableDecisions: ["accept", rule, "cancel"], proposedExecpolicyAmendment: prefix };
  const result = async (threadId, id, decision) => {
    await wait(() => replies.length === 1);
    assert.deepEqual(replies.shift(), { threadId, id, result: { decision } });
  };
  const popup = async (command, middle) => {
    await inspect(command);
    assert.deepEqual(await buttons.allTextContents(), middle ? ["Yes", middle, "No"] : ["Yes", "No"]);
    assert.equal(await card.getByText("Listening").count(), 0);
    await checkHeader();
  };
  const cli = page.locator('.session-pane[data-session-id="' + a + '"] .native-terminal-cli .xterm-helper-textarea');
  const status = page.locator(".agent-shortcuts .view-trigger");
  const controls = page.getByRole("group", { name: "Session controls" });
  const approve = controls.getByRole("button", { name: "Approve", exact: true });
  const action = name => controls.getByRole("button", { name, exact: true });
  const badge = row(a).locator(".auto-yes-indicator");
  const working = (...ids) => page.evaluate(ids => window.activitySocket.dispatchEvent(new MessageEvent("message", {
    data: JSON.stringify({ type: "session.activity", activity: ids.map(sessionId => ({ sessionId, taskId: sessionId, backendId: "codex" })) }),
  })), ids);
  const openApprovals = async () => {
    await status.hover();
    await approve.hover();
    await controls.locator(".session-approvals").waitFor();
  };
  await cli.focus();
  await openApprovals();
  assert.ok(await cli.evaluate(el => el === document.activeElement));
  assert.deepEqual(await controls.locator(":scope > button").allTextContents(), ["Token Usage", "Reconnect", "Stop", "Approve"]);
  assert.ok(await page.locator(".native-agent-controls .running").evaluate(el =>
    el.offsetWidth <= 1 && el.offsetHeight <= 1 && getComputedStyle(el).position === "absolute"));
  const options = controls.locator(".session-approvals");
  await action("Immediately").hover();
  await delay(240);
  assert.ok(await options.isVisible(), "moving from Approve to its options keeps them open");
  await action("Reconnect").hover();
  await options.waitFor({ state: "hidden", timeout: 1500 });
  assert.ok(await controls.isVisible(), "leaving Approve collapses only its section");
  await approve.click();
  await options.waitFor();
  await action("Stop").hover();
  await options.waitFor({ state: "hidden", timeout: 1500 });
  await approve.hover();
  await options.waitFor();
  assert.equal(await badge.count(), 0, "hovering over an approval option never activates it");
  assert.equal(await action("Immediately").getAttribute("aria-pressed"), "false");
  await action("Yes").click();
  await page.keyboard.press("Escape");
  one.request(80, "pwd", offered);
  one.request(81, "pwd again");
  await result(a, 80, "accept");
  await popup("pwd again");
  assert.equal(await badge.count(), 0);
  await skip.click();
  await card.waitFor({ state: "hidden" });

  await openApprovals();
  await action("Yes, remember").click();
  one.request(82, "sample --check", offered);
  await popup("sample --check", "Yes, remember");
  assert.equal(await card.locator(".approval-rule code").textContent(), prefix.join(" "));
  assert.equal(replies.length, 0, "a future rule must be reviewed before saving");
  await action("Yes, remember").click();
  await result(a, 82, rule);
  await card.waitFor({ state: "hidden" });
  await controls.waitFor({ state: "hidden" });
  await openApprovals();
  await action("Yes").click();
  one.request(83, "git push");
  await popup("git push");
  assert.equal(await badge.innerText(), "Manual");
  assert.equal(await action("Yes, remember").count(), 0);
  await action("No").click();
  await result(a, 83, "cancel");
  await card.waitFor({ state: "hidden" });
  await openApprovals();
  assert.equal(await action("Yes").getAttribute("aria-pressed"), "false", "a blocked request consumes the one-shot setting");

  await action("After 3 min").click();
  await page.keyboard.press("Escape");
  two.request(84, "pwd");
  await popup("pwd");
  assert.ok(!await after.isChecked() && !await immediately.isChecked());
  await skip.click();
  one.request(85, "ls");
  await popup("ls");
  assert.ok(await after.isChecked());
  await after.uncheck();
  await skip.click();
  await card.waitFor({ state: "hidden" });
  await openApprovals();
  await action("Immediately").click();
  await page.keyboard.press("Escape");
  await working(a);
  await badge.filter({ hasText: "Auto Yes" }).waitFor();
  await working(b);
  await badge.waitFor({ state: "hidden" });
  await working(a);
  await badge.filter({ hasText: "Auto Yes" }).waitFor();
  // A check after the decision alone would miss a popup mounted for one frame.
  await page.evaluate(() => {
    window.flashed = false;
    window.watchApproval = new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node instanceof Element && node.matches(".voice-popup, .approval-request")) window.flashed = true;
      }
    });
    window.watchApproval.observe(document.body, { childList: true, subtree: true });
  });
  one.request(86, "git status", offered);
  await result(a, 86, "accept");
  assert.equal(await page.evaluate(() => { window.watchApproval.disconnect(); return window.flashed; }), false);
  one.request(87, "git commit -m sample");
  await popup("git commit -m sample");
  await wait(() => one.nativePrompts.includes(87));
  assert.ok(!one.nativePrompts.includes(86), "an immediate decision never opens the native prompt");
  assert.equal(await badge.innerText(), "Manual");
  assert.equal(await row(b).locator(".auto-yes-indicator").count(), 0);
  await buttons.last().click();
  await result(a, 87, "cancel");
  await card.waitFor({ state: "hidden" });
  await badge.filter({ hasText: "Auto Yes" }).waitFor();
  await openApprovals();
  await action("Immediately").click();
  await page.keyboard.press("Escape");
  await badge.waitFor({ state: "hidden" });
  await cli.focus();
  one.request(90, "keyboard once", offered);
  one.request(91, "next request");
  await popup("keyboard once", "Yes, remember");
  await buttons.nth(1).hover();
  await page.keyboard.down("Enter");
  await result(a, 90, "accept");
  await popup("next request");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await delay(70);
  assert.equal(replies.length, 0, "a held Enter must not approve the next ticket");
  assert.ok(await cli.evaluate(el => el === document.activeElement), "approval keeps focus in the terminal");
  assert.ok(!(await readFile(state + ".log", "utf8")).trim().split("\n").map(JSON.parse)
    .some(e => e.kind === "tty.input" && e.data.includes("\r")), "never send the approval keystroke to the PTY as well");

  const search = page.getByRole("searchbox", { name: "Search sessions" });
  await search.press("Enter");
  await after.press("Enter");
  await card.locator("pre").click();
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Control+Enter");
  await buttons.last().press("Enter");
  await result(a, 91, "cancel");
  await card.waitFor({ state: "hidden" });

  await cli.focus();
  two.request(92, "another session");
  await popup("another session");
  await page.keyboard.press("Enter");
  await delay(70);
  assert.equal(replies.length, 0, "an unrelated terminal owns its own Enter");
  await card.locator("pre").click();
  await page.keyboard.press("Enter");
  await result(b, 92, "accept");
  await card.waitFor({ state: "hidden" });

  await cli.focus();
  one.request(93, "native navigation", offered);
  await popup("native navigation", "Yes, remember");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await skip.press("Enter");
  await card.waitFor({ state: "hidden" });
  assert.equal(replies.length, 0, "after native navigation Enter must not override the CLI choice");

  one.request(94, "page focus");
  await popup("page focus");
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Enter");
  await result(a, 94, "accept");
  await card.waitFor({ state: "hidden" });

  const sample = prefix.join(" ") + " --output /dev/null";
  one.request(100, sample, { ...offered, reason: "Read the response status for this sample." });
  two.request(100, "second", { availableDecisions: ["accept", "cancel"] });
  await popup(sample, "Yes, remember");
  assert.ok(await after.isEnabled() && await immediately.isEnabled());
  assert.ok(!await after.isChecked() && !await immediately.isChecked());
  assert.ok((await buttons.nth(1).getAttribute("title")).endsWith(prefix.join(" ")));
  assert.match(await buttons.nth(2).getAttribute("title"), /interrupt the turn/);
  for (const [width, height] of [[1440, 840], [320, 568], [740, 375], [375, 740]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
    assert.ok(await skip.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
    assert.ok(await buttons.evaluateAll(items => items.every(button =>
      button.offsetTop === items[0].offsetTop && button.scrollWidth <= button.clientWidth &&
      button.getBoundingClientRect().bottom <= button.closest(".voice-popup").getBoundingClientRect().bottom)),
      "All three choices must be visible on one line at " + width + "px");
  }
  await buttons.nth(1).click();
  await result(a, 100, rule);
  await popup("second");
  const [yes, no] = await buttons.evaluateAll(items => items.map(button => button.getBoundingClientRect().toJSON()));
  assert.equal(yes.top, no.top);
  assert.ok(Math.abs(yes.width - no.width) <= 1);
  await buttons.nth(1).click();
  await result(b, 100, "cancel");
  await page.setViewportSize({ width: 1440, height: 840 });
  one.request(101, "legacy", { proposedExecpolicyAmendment: ["sample", "a b"] });
  await popup("legacy", "Yes, remember");
  assert.ok((await buttons.nth(1).getAttribute("title")).endsWith("sample 'a b'"));
  await buttons.nth(2).click();
  await result(a, 101, "cancel");
  one.request(102, "temporary", { availableDecisions: ["accept", "acceptForSession", "cancel"] });
  await popup("temporary", "Yes, this session");
  await buttons.nth(1).click();
  await result(a, 102, "acceptForSession");
  one.request(103, "explicit choices", { availableDecisions: ["accept", "decline"], proposedExecpolicyAmendment: prefix });
  await popup("explicit choices");
  assert.match(await buttons.nth(1).getAttribute("title"), /continue without running it/);
  await buttons.nth(1).click();
  await result(a, 103, "decline");
  one.request(105, "once");
  await popup("once");
  await buttons.nth(0).click();
  await result(a, 105, "accept");
  one.request(104, "skip");
  await popup("skip");
  await skip.click();
  await card.waitFor({ state: "hidden" });
  assert.equal(replies.length, 0, "Skip must leave the command pending in Codex");
  const pending = n => card.locator("header").getByText(n + " pending", { exact: true }).waitFor();
  // Keep reading B while A waits at its native prompt. The terminal signal
  // may arrive even if no browser received the original actionable request.
  const activityControl = new WebSocket(base.replace("http:", "ws:") + "/ws?token=" + token);
  terminals.push(activityControl);
  await once(activityControl, "open");
  const taskA = (await (await fetch(base + "/api/tasks?token=" + token)).json()).find(t => t.agentSessionId === a);
  const activity = state => activityControl.send(JSON.stringify({ type: "terminal.input", taskId: taskA.id, data: "AW_ACTIVITY " + state + "\r" }));
  await row(b).locator(".native-session-row-open").click();
  const selected = id => page.locator('.native-session-row.selected[data-session-id="' + id + '"]');
  await selected(b).waitFor();
  const reminder = card.locator(".approval-reminder");
  activity("permission");
  await reminder.waitFor();
  await pending(1);
  assert.equal(await reminder.locator("strong").innerText(), "Sample 1");
  assert.deepEqual(await reminder.locator("button").allTextContents(), ["Open in new tab", "Dismiss"]);
  if (process.env.AW_APPROVAL_PREVIEW) await card.screenshot({ path: process.env.AW_APPROVAL_PREVIEW + ".reminder.png" });
  assert.ok(await selected(b).isVisible(), "a reminder does not interrupt reading");
  await reminder.getByText("Dismiss").click();
  await card.waitFor({ state: "hidden" });
  activity("question");
  await delay(550);
  assert.equal(await card.count(), 0, "questions do not open the approval queue");
  activity("permission");
  await reminder.waitFor();
  activity("done");
  await card.waitFor({ state: "hidden" });

  const readCommand = "curl -fsSL https://example.invalid/pulls/1 | jq '{number,title,body:(.body|.[0:1400])}'";
  one.request(130, readCommand, offered);
  activity("permission");
  await front.locator(".approval-preview").waitFor();
  await delay(550);
  await pending(1);
  assert.equal(await reminder.count(), 0, "the active ticket suppresses the fallback");
  assert.equal(await front.locator(".approval-preview code").textContent(), readCommand);
  const reader = await context.newPage();
  reader.setDefaultTimeout(7000);
  reader.on("pageerror", e => errors.push(e.message));
  await reader.goto(base + "/?token=" + token + "&backend=codex&session=" + b);
  await reader.locator('.native-session-row.selected[data-session-id="' + b + '"]').waitFor();
  const otherReminder = reader.locator(".approval-reminder");
  await otherReminder.waitFor();
  assert.equal(await reader.locator(".approval-buttons").count(), 0, "another tab can navigate but cannot approve this ticket");
  const openTab = otherReminder.getByRole("button", { name: "Open in new tab" });
  const readingUrl = reader.url();
  await reader.evaluate(() => {
    window.originalOpen = window.open;
    window.open = () => null;
  });
  await openTab.click();
  await reader.locator(".voice-toast").filter({ hasText: "Allow pop-ups" }).getByText("Dismiss").click();
  assert.ok(await openTab.isVisible(), "a blocked tab leaves the reminder available to retry");
  await reader.evaluate(() => { window.open = window.originalOpen; });
  const [review] = await Promise.all([reader.waitForEvent("popup"), openTab.click()]);
  review.setDefaultTimeout(7000);
  await review.locator('.native-session-row.selected[data-session-id="' + a + '"]').waitFor();
  assert.equal(new URL(review.url()).searchParams.has("token"), false);
  assert.equal(await review.evaluate(() => window.opener === null), true);
  assert.equal(reader.url(), readingUrl);
  assert.ok(await reader.locator('.native-session-row.selected[data-session-id="' + b + '"]').isVisible());
  await otherReminder.waitFor({ state: "hidden" });
  assert.equal(replies.length, 0, "opening the session in another tab must not answer the request");
  await review.close();
  // Headless browsers may report both windows as focused. Make the first
  // one lose focus while it continues to own the previous request.
  await page.evaluate(() => {
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
    window.dispatchEvent(new Event("blur"));
  });
  await reader.bringToFront();
  await reader.evaluate(() => {
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
    window.dispatchEvent(new Event("focus"));
  });
  await delay(100);
  two.request(131, "focused window");
  await reader.locator(".approval-preview").getByText("focused window").waitFor();
  await pending(1);
  await reader.getByRole("button", { name: "Skip", exact: true }).click();
  await reader.locator(".voice-popup").waitFor({ state: "hidden" });
  await reader.close();
  await page.bringToFront();
  await page.evaluate(() => {
    delete document.hasFocus;
    window.dispatchEvent(new Event("focus"));
  });
  await skip.click();
  await delay(550);
  assert.equal(await card.count(), 0, "Skip does not bring back the same prompt");
  activity("done");
  await row(a).locator(".native-session-row-open").click();
  await selected(a).waitFor();
  assert.equal(replies.length, 0, "reminders never answer the native CLI");
  console.log("Cross-session approvals passed: notification, deduplication, dismissal, second tab, navigation and native resolution.");
  const longCommand = "npm run test -- --reporter=verbose --filter=approval-queue --maxWorkers=2";
  const multiCommand = "git status --short\ngit diff --stat";
  one.request(120, longCommand, offered);
  await pending(1);
  const originalCard = await card.elementHandle();
  two.request(120, "rm sample.txt");
  await pending(2);
  one.request(121, multiCommand, offered);
  one.request(122, "node --version");
  one.request(123, "pwd", offered);
  await pending(5);
  assert.deepEqual(await rows.locator(".approval-name").allTextContents(), ["Sample 1", "Sample 2", "Sample 1", "Sample 1", "Sample 1"]);
  assert.equal(await card.locator("pre").count(), 0);
  const preview = front.locator(".approval-preview");
  assert.deepEqual(await rows.locator(".approval-preview code").allTextContents(),
    [longCommand, "rm sample.txt", "git status --short ↵ git diff --stat", "node --version", "pwd"]);
  assert.ok(await preview.locator("code").evaluate(el => el.scrollWidth > el.clientWidth &&
    getComputedStyle(el).textOverflow === "ellipsis" && el.scrollHeight === el.clientHeight));
  assert.equal(await rows.nth(1).locator(".manual").innerText(), "Manual");
  assert.equal(await card.locator(".approval-auto").count(), 1);
  assert.ok(await after.isVisible() && await immediately.isVisible());
  await after.check();
  assert.ok(!await immediately.isChecked());
  await after.uncheck();
  assert.equal(replies.length, 0);
  assert.equal(await countdown.count(), 1);
  assert.ok(await card.locator(".approval-list").evaluate(el =>
    el.scrollHeight > el.clientHeight && el.children[3].getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1));
  if (process.env.AW_APPROVAL_PREVIEW) await card.screenshot({ path: process.env.AW_APPROVAL_PREVIEW });
  await preview.click();
  assert.equal(await front.locator("pre").textContent(), longCommand);
  await page.keyboard.press("Enter");
  await preview.waitFor();
  assert.equal(replies.length, 0, "toggling the preview cannot approve a command");
  for (const id of [b, a]) {
    await row(id).locator(".native-session-row-open").click();
    await page.locator('.native-session-row.selected[data-session-id="' + id + '"]').waitFor();
    await pending(5);
  }
  await openApprovals();
  assert.equal(await controls.locator(".approval-current pre").textContent(), longCommand);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 320, height: 568 });
  assert.ok(await front.locator(".approval-auto").evaluate(el =>
    el.querySelectorAll("label")[0].offsetTop === el.querySelectorAll("label")[1].offsetTop));
  assert.ok(await preview.locator("code").evaluate(el => el.scrollWidth > el.clientWidth && el.scrollHeight === el.clientHeight));
  await rows.last().scrollIntoViewIfNeeded();
  assert.ok(await card.locator(".approval-list").evaluate(el =>
    el.scrollTop > 0 && el.scrollWidth <= el.clientWidth && el.parentElement.getBoundingClientRect().top >= 0));
  await pending(5);
  await page.setViewportSize({ width: 1440, height: 840 });
  await rows.nth(1).getByRole("button", { name: "No", exact: true }).click();
  await result(b, 120, "cancel");
  await pending(4);
  await rows.nth(1).locator(".approval-preview").click();
  assert.equal(await rows.nth(1).locator("pre").textContent(), multiCommand);
  await rows.nth(1).getByRole("button", { name: "Yes, remember" }).click();
  await result(a, 121, rule);
  await pending(3);
  one.send({ method: "serverRequest/resolved", params: { requestId: 122, threadId: a } });
  await pending(2);
  await rows.last().getByRole("button", { name: "Skip", exact: true }).click();
  await pending(1);
  assert.ok(await originalCard.evaluate(el => el.isConnected), "the popup stays mounted until the queue is empty");
  await buttons.first().click();
  await result(a, 120, "accept");
  await card.waitFor({ state: "hidden" });
  await openApprovals();
  await action("Yes").click();
  await page.keyboard.press("Escape");
  two.request(124, "wait for B");
  await pending(1);
  one.request(125, "dismiss preset");
  await pending(2);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Enter");
  await delay(70);
  assert.equal(replies.length, 0, "page Enter cannot approve a background or queued request");
  await rows.last().getByRole("button", { name: "Skip", exact: true }).click();
  await pending(1);
  await skip.click();
  await card.waitFor({ state: "hidden" });
  one.request(126, "no preset remaining");
  await popup("no preset remaining");
  assert.equal(replies.length, 0, "a decision on a queued request consumes its one-shot plan");
  await skip.click();
  await card.waitFor({ state: "hidden" });
  one.request(110, "ls -la", offered);
  await popup("ls -la", "Yes, remember");
  await front.locator(".approval-name").click();
  await preview.waitFor();
  await after.check();
  assert.ok(!await immediately.isChecked());
  await after.uncheck();
  await after.check();
  two.request(110, "ls -la");
  await immediately.click();
  await result(a, 110, "accept");
  await popup("ls -la");
  assert.ok(await immediately.isEnabled());
  assert.ok(!await after.isChecked() && !await immediately.isChecked());
  await row(a).locator(".auto-yes-indicator").waitFor();
  assert.equal(await row(b).locator(".auto-yes-indicator").count(), 0);
  one.request(135, "pwd");
  one.request(115, "git push --tags");
  await badge.filter({ hasText: "Manual" }).waitFor();
  await rows.last().getByText("git push --tags", { exact: true }).waitFor();
  assert.equal(await rows.count(), 2, "only the two requests needing interaction appear in the queue");
  await pending(2);
  assert.equal(replies.length, 0, "an immediate request still waits its turn");
  assert.equal(await card.locator("pre").textContent(), "ls -la", "a queued manual request does not replace the foreground prompt");
  await skip.click();
  await result(a, 135, "accept");
  await popup("git push --tags");
  await wait(() => one.nativePrompts.includes(115));
  assert.ok(!one.nativePrompts.includes(135), "a promptly promoted request also stays out of the CLI");
  await front.locator(".approval-name").click();
  await preview.waitFor();
  assert.ok(await after.isDisabled() && await immediately.isDisabled());
  await skip.click();
  await card.waitFor({ state: "hidden" });
  assert.equal(await badge.innerText(), "Manual", "Skip leaves the approval pending in Codex");
  await openApprovals();
  await controls.getByText("Waiting for a decision in Codex").waitFor();
  assert.equal(await action("Yes").count(), 0, "no approval action for a skipped ticket");
  await page.keyboard.press("Escape");
  one.send({ method: "serverRequest/resolved", params: { requestId: 115, threadId: a } });
  await badge.filter({ hasText: "Auto Yes" }).waitFor();
  for (const command of ["git commit -m update", "git push origin main", "rm sample", "curl -q -d x https://example.invalid"]) {
    one.request(114, command);
    await popup(command);
    assert.equal(await badge.innerText(), "Manual");
    assert.ok(await after.isDisabled() && await immediately.isDisabled());
    assert.ok(await immediately.isChecked(), "the session preference stays visible but cannot approve this command");
    await skip.click();
    await card.waitFor({ state: "hidden" });
    assert.equal(await badge.innerText(), "Manual");
    one.send({ method: "serverRequest/resolved", params: { requestId: 114, threadId: a } });
    await badge.filter({ hasText: "Auto Yes" }).waitFor();
    assert.equal(replies.length, 0);
  }
  one.request(111, "cd src && cargo test", { availableDecisions: ["accept", "acceptForSession", "cancel"] });
  await result(a, 111, "accept");
  await row(a).locator(".session-actions-button").click();
  await page.getByRole("menuitem", { name: "Turn off Auto Yes" }).click();
  one.request(112, "git status");
  await popup("git status");
  assert.ok(!await after.isChecked() && !await immediately.isChecked());
  await after.check();
  await buttons.last().click();
  await result(a, 112, "cancel");
  one.request(113, "wc -l src/file");
  await popup("wc -l src/file");
  assert.ok(await after.isChecked());
  await skip.click();
  await card.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => [window.micRequests, window.announcements.length, window.readers.length]), [0, 0, 0]);
  await toggle(b, "Popup only");
  await toggle(a, "Popup only");
  await delay(100);
  assert.equal(await row(a).locator(".auto-yes-indicator").count(), 0);
  one.request(1, "off");
  activity("permission");
  await delay(550);
  assert.equal(await card.count(), 0, "a session with alerts disabled gets neither an approval nor a reminder");
  activity("done");
  await toggle(a);
  await page.getByText(/install a local English speaking voice/i).waitFor();
  await page.getByText("Dismiss", { exact: true }).click();
  await page.evaluate(() => window.voiceAvailable = true);
  await page.evaluate(() => window.speechAvailable = false);
  await toggle(a);
  await page.getByText(/on-device English speech recognition is unavailable/i).waitFor();
  assert.equal(await indicator(a).count(), 0);
  await page.getByText("Dismiss", { exact: true }).click();
  await page.evaluate(() => window.speechAvailable = true);
  await toggle(a);
  await indicator(a).waitFor();
  await wait(() => messages.some(m => m.type === "ready"));
  assert.equal(await indicator(b).count(), 0);
  await cli.focus();
  one.request(95, "keyboard during voice");
  await listen("keyboard during voice");
  await page.keyboard.press("Enter");
  await result(a, 95, "accept");
  await card.waitFor({ state: "hidden" });
  await say("Yes");
  assert.equal(await page.evaluate(() => window.devices), 0);
  assert.equal(replies.length, 0, "a late speech result cannot double-submit a keyboard approval");
  await page.setViewportSize({ width: 320, height: 568 });
  one.request(106, "skip while listening");
  await listen("skip while listening");
  assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth));
  await skip.click();
  await card.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.devices), 0);
  await say("Yes");
  assert.equal(replies.length, 0, "A late Yes after Skip must not approve");
  await page.setViewportSize({ width: 1440, height: 840 });
  two.request(2, "off for B");
  one.request(3, "network", { networkApprovalContext: {} });
  one.request(4, "persistent", { availableDecisions: ["acceptForSession"] });
  one.request(5, "other", { threadId: b });
  one.request(6, "stdin", { kind: "writeStdin" });
  one.send({ method: "item/agentMessage/delta", params: { threadId: a, delta: "Would you like to run the following command?" } });
  one.request(7, "first");
  await listen("first");
  await say("yes", -1, false);
  await say("yesterday");
  await card.waitFor({ state: "hidden" });
  assert.equal(replies.length, 0);
  for (const [index, text] of ["Yes, but wait", "no yes", "Yes?", "yesyes", "No"].entries()) {
    one.request(20 + index, "ambiguous");
    await listen("ambiguous");
    await say(text);
    await card.waitFor({ state: "hidden" });
    assert.equal(replies.length, 0);
  }

  one.request(25, "stay open", offered);
  await listen("stay open");
  const before = await page.evaluate(() => [window.readers.length, window.announcements.length]);
  one.request(27, "waiting for a manual decision");
  await pending(2);
  await rows.last().locator(".approval-name").click();
  await rows.last().locator("pre").click();
  await page.keyboard.press("Enter");
  await result(a, 27, "accept");
  await pending(1);
  await page.mouse.move(650, 350);
  await page.locator(".agent-selector [role=option]").first().waitFor({ state: "hidden" });
  await page.getByRole("searchbox", { name: "Search sessions" }).click();
  await page.mouse.wheel(0, 400);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  for (const id of [b, a]) {
    await row(id).locator(".native-session-row-open").click();
    await page.locator('.native-session-row.selected[data-session-id="' + id + '"]').waitFor();
  }
  await selectWorkspaceView(page, "Board");
  await selectWorkspaceView(page, "Board");
  assert.deepEqual(await page.evaluate(() => [window.readers.length, window.announcements.length]), before);
  await say("reading the command");
  const unrelated = await endAttempt(null);
  await page.waitForFunction(idx => window.readers.length === idx + 2, unrelated);
  const aborted = await endAttempt("aborted");
  await page.waitForFunction(idx => window.readers.length === idx + 2, aborted);
  const old = await page.evaluate(() => window.readers.length - 1);
  await setHidden(true);
  assert.equal(await page.evaluate(() => window.devices), 0);
  await say("Yes", old);
  await delay(1100);
  await setHidden(false);
  await page.waitForFunction(idx => window.readers.length === idx + 2, old);
  await say("Yes", old);
  assert.equal(await page.evaluate(() => window.announcements.length), before[1]);
  assert.notEqual(await countdown.textContent(), "3:00 left", "The original deadline survives hiding the tab");
  assert.equal(replies.length, 0);
  await say("Yes.");
  await wait(() => replies.length === 1);
  assert.deepEqual(replies.shift(), { threadId: a, id: 25, result: { decision: "accept" } });
  await card.waitFor({ state: "hidden" });

  one.request(26, "resolved while hidden");
  await listen("resolved while hidden");
  const readyCount = () => messages.filter(m => m.type === "ready").length;
  const readyBefore = readyCount();
  await setHidden(true);
  one.send({ method: "serverRequest/resolved", params: { requestId: 26, threadId: a } });
  await card.waitFor({ state: "hidden" });
  await setHidden(false);
  await wait(() => readyCount() > readyBefore);
  assert.equal(await page.evaluate(() => window.devices), 0);
  await say("Yes");
  assert.equal(replies.length, 0);

  const checkMenu = async container => {
    await container.locator(".voice-mic").waitFor();
    await container.locator(".session-actions-button").click();
    assert.equal(await page.getByRole("menuitemcheckbox", { name: "Voice Approval" }).getAttribute("aria-checked"), "true");
    await page.keyboard.press("Escape");
  };
  await row(b).locator(".native-session-row-open").dragTo(page.locator(".native-session-view"));
  const paneA = page.locator('.session-pane[data-session-id="' + a + '"]');
  await paneA.locator(".agent-shortcuts .view-trigger").hover();
  await approve.hover();
  await action("After 3 min").click();
  await working(a);
  await badge.waitFor();
  assert.equal(await row(b).locator(".auto-yes-indicator").count(), 0, "split approval settings target the hovered pane");
  await action("After 3 min").click();
  await badge.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await checkMenu(page.locator('.session-pane[data-session-id="' + a + '"] .session-pane-heading'));
  await selectWorkspaceView(page, "Board");
  await checkMenu(page.locator('.session-board-card[data-session-id="' + a + '"]'));
  await selectWorkspaceView(page, "Graph");
  await checkMenu(page.locator('.graph-node[data-graph-node="' + a + '"]'));
  await selectWorkspaceView(page, "Settings");
  const all = page.getByRole("switch", { name: /Voice Approval/ });
  await page.locator(".voice-settings").getByText(/up to 3 minutes/).waitFor();
  const silent = page.getByRole("switch", { name: /Popup only/ });
  assert.equal(await silent.getAttribute("aria-checked"), "true");
  // Restore the global default for B before switching it to voice.
  await toggle(b, "Popup only");
  await all.click();
  assert.equal(await silent.getAttribute("aria-checked"), "false");
  await indicator(b).waitFor();
  await toggle(b);
  await indicator(b).waitFor({ state: "hidden" });
  await page.reload();
  await indicator(a).waitFor();
  assert.equal(await indicator(b).count(), 0);
  await toggle(b);
  await indicator(b).waitFor();
  await delay(120);
  one.request(8, "git status --short");
  await listen("git status --short");
  await after.check();
  const other = new WebSocket(base.replace("http:", "ws:") + "/ws/voice?token=" + token);
  terminals.push(other);
  await once(other, "open");
  other.send(JSON.stringify({ type: "subscribe", preferences: { all: true, overrides: {} } }));
  await once(other, "message");
  const ticket = messages.filter(m => m.type === "prompt").at(-1).prompt.id;
  other.send(JSON.stringify({ type: "yes", id: ticket }));
  other.on("message", () => errors.push("duplicate delivery to a second browser"));
  two.request(8, "pwd");
  const time = Date.now();
  await remaining("2:59").waitFor();
  const ended = await endAttempt();
  await page.waitForFunction(idx => window.readers.length === idx + 2, ended);
  await remaining("2:58").waitFor();
  await say("Yes", ended);
  const stale = await page.evaluate(() => window.readers.length - 1);
  await remaining("0:59").waitFor({ timeout: VOICE_WINDOW_MS });
  await remaining("0:01").waitFor({ timeout: 62_000 });
  assert.equal(replies.length, 0);
  await listen("pwd");
  await result(a, 8, "accept");
  assert.ok(!await after.isChecked(), "the second session never inherits Auto Yes");
  other.close();
  assert.ok(Date.now() - time >= VOICE_WINDOW_MS - 400);
  assert.ok(Date.now() - time < VOICE_WINDOW_MS + 1400, "Silence must not restart the deadline");
  await say("Yes", stale);
  assert.equal(replies.length, 0);
  const confirmAt = Date.now();
  await say("Yes.");
  await wait(() => replies.length === 1);
  const latency = Date.now() - confirmAt;
  assert.ok(latency < 1000, "A final Yes should be sent immediately");
  assert.deepEqual(replies[0], { threadId: b, id: 8, result: { decision: "accept" } });
  await say("YES");
  one.request(9, "cat README.md");
  await listen("cat README.md");
  assert.ok(await after.isChecked());
  await after.uncheck();
  one.ui.send(JSON.stringify({ id: 9, result: { decision: "decline" } }));
  await card.waitFor({ state: "hidden" });
  await say("Yes");
  assert.equal(replies[1].result.decision, "decline");
  one.request(14, "late confirmation");
  await listen("late confirmation");
  await remaining("2:59").waitFor();
  const quiet = await endAttempt();
  await page.waitForFunction(idx => window.readers.length === idx + 2, quiet);
  await remaining("0:03").waitFor({ timeout: VOICE_WINDOW_MS });
  await say("Yes, yes, YES!");
  await wait(() => replies.length === 3);
  assert.deepEqual(replies[2], { threadId: a, id: 14, result: { decision: "accept" } });
  await say("Yes");
  one.request(10, "cancel");
  await listen("cancel");
  const cancelled = await endAttempt();
  one.send({ method: "serverRequest/resolved", params: { requestId: 10, threadId: a } });
  await card.waitFor({ state: "hidden" });
  await delay(300);
  assert.equal(await page.evaluate(() => window.readers.length), cancelled + 1, "Cancel must stop the pending mic retry");
  await say("Yes");
  two.request(13, "disconnect");
  await listen("disconnect");
  two.ui.close();
  await card.waitFor({ state: "hidden" });
  await say("Yes");
  one.request(11, "disable");
  await listen("disable");
  await toggle(a);
  await card.waitFor({ state: "hidden" });
  await say("Yes");
  if (!await all.isVisible()) await selectWorkspaceView(page, "Settings");
  await toggle(a);
  await indicator(a).waitFor();
  await delay(100);
  one.request(12, "stop all");
  await listen("stop all");
  await page.getByText("Turn off all", { exact: true }).click();
  await card.waitFor({ state: "hidden" });
  await say("Yes");
  await delay(150);
  assert.equal(replies.length, 3);
  assert.deepEqual(await page.evaluate(() => [window.devices, window.peak]), [0, 1]);
  assert.equal(await page.locator(".voice-mic").count(), 0);
  assert.deepEqual(errors, []);
  console.log("Codex approvals passed: silent default, scoped decisions, mobile layout, no mic in popup mode, authenticated gateway, local-only speech, session/global overrides, persistence, FIFO, live countdown, three-minute deadline, silence retry, single and repeated Yes, manual cancellation, disconnect and one mic. Final Yes to mock Codex in " + latency + " ms.");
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
  for (const terminal of terminals) terminal.terminate();
  for (const peer of wss.clients) peer.terminate();
  wss.close(); server.close();
  await app?.close();
  await delay(100);
  await rm(root, { recursive: true, force: true });
}
