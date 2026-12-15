// Run through native-smoke.mjs: fake native CLI, isolated store and PTYs.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { WebSocket } from "ws";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath } = JSON.parse(process.argv[2]);
const baseline = process.env.AW_SCROLL_BASELINE === "1";
const firefox = process.env.AW_SCROLL_BROWSER === "firefox";
const sessionId = "00000000-0000-4000-8000-000000000002";
const tasks = await (await fetch(`${base}/api/tasks?token=${token}`)).json();
const task = tasks.find((task) => task.agentSessionId === sessionId);
assert.ok(task);
const nativeBefore = await readFile(statePath, "utf8");
const browser = await puppeteer.launch({ browser: firefox ? "firefox" : "chrome",
  executablePath: firefox ? "/usr/bin/firefox" : process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1680, height: 1050 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = []; page.on("pageerror", (error) => errors.push(error.message));
const socket = new WebSocket(`${base.replace("http", "ws")}/ws?token=${token}`);
await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
const send = (data) => socket.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data }));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let phase = "open session";
let promptId;
async function reset() {
  const previous = await page.$eval(".native-session-output .xterm-rows", (el) => Number(el.textContent.match(/RESET=(\d+)/)?.[1] ?? 0));
  send("AW_SCROLL_BENCH\r");
  await page.waitForFunction((previous) => Number(document.querySelector(".native-session-output .xterm-rows")?.textContent.match(/RESET=(\d+)/)?.[1] ?? 0) > previous, {}, previous);
  await page.evaluate(() => { window.__scrollInputs = []; });
}
async function gesture(deltas, options = {}) {
  if (options.trusted) {
    const point = await page.$eval('.native-session-output .xterm-screen', (el) => {
      const bounds = el.getBoundingClientRect(); return { x: bounds.x + 100, y: bounds.y + 100 };
    });
    await page.mouse.move(point.x, point.y);
  }
  return page.evaluate(async ({ deltas, options }) => {
    const screen = document.querySelector(".native-session-output .xterm-screen");
    const rows = document.querySelector(".native-session-output .xterm-rows");
    const readOffset = () => Number(rows.textContent.match(/SCROLL_OFFSET=(\d+)/)?.[1] ??
      rows.firstElementChild?.textContent.match(/(?:LONG_)?HISTORY_(\d+)/)?.[1]);
    const initial = readOffset(), bounds = screen.getBoundingClientRect();
    let firstResponse, lastResponse, lastWheel;
    const started = performance.now();
    const frames = []; let running = true, previousFrame = started;
    const frame = (now) => { frames.push(now - previousFrame); previousFrame = now; if (running) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    const observer = new MutationObserver(() => {
      if (readOffset() !== initial) { firstResponse ??= performance.now() - started; lastResponse = performance.now(); }
    });
    observer.observe(rows, { childList: true, subtree: true, characterData: true });
    window.__scrollInputs = [];
    for (const delta of deltas) {
      lastWheel = performance.now();
      if (options.trusted) await window.__physicalWheel(delta);
      else screen.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true,
        clientX: bounds.x + 100, clientY: bounds.y + 100, deltaY: delta,
        deltaMode: options.mode ?? WheelEvent.DOM_DELTA_PIXEL, deltaX: options.horizontal ?? 0,
        ctrlKey: options.ctrl ?? false, shiftKey: options.shift ?? false }));
      if (options.interval) await new Promise((resolve) => setTimeout(resolve, options.interval));
    }
    await new Promise((resolve) => setTimeout(resolve, 180));
    running = false; observer.disconnect();
    const inputs = window.__scrollInputs;
    const reports = inputs.flatMap(({ data }) => [...data.matchAll(/\x1b\[<(\d+);\d+;\d+M/g)]).map((match) => Number(match[1]));
    const sorted = frames.slice(1).sort((a, b) => a - b);
    return { distance: readOffset() - initial, firstResponseMs: firstResponse ?? null,
      tailMs: lastResponse === undefined ? null : Math.max(0, lastResponse - lastWheel),
      packets: inputs.length, wheelReports: reports.length, maxFrameMs: Math.max(...frames),
      p95FrameMs: sorted[Math.floor(sorted.length * .95)] ?? null,
      directions: reports.map((code) => code & 1 ? "down" : "up") };
  }, { deltas, options });
}
try {
  await page.exposeFunction("__physicalWheel", (deltaY) => page.mouse.wheel({ deltaY }));
  await page.evaluateOnNewDocument(() => {
    const Original = window.WebSocket;
    window.__scrollInputs = [];
    window.__scrollConnections = 0;
    window.WebSocket = class extends Original {
      constructor(...args) { super(...args); window.__scrollConnections++; }
      send(data) {
        try { const message = JSON.parse(data); if (message.type === "terminal.input") window.__scrollInputs.push({ data: message.data, at: performance.now() }); } catch {}
        return super.send(data);
      }
    };
  });
  await page.goto(`${base}/?token=${token}&backend=codex&session=${sessionId}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(".native-session-output .xterm-rows");
  const results = {};
  const cases = [
    ["smallPixel", [-20]], ["mouseNotch", [-120]], ["fastSwipe", [-600]],
    ["lineMode", [-3], { mode: 1 }], ["pageMode", [-1], { mode: 2 }],
    ["fineTrackpad", Array(30).fill(-4), { interval: 8 }],
    ["burst", Array(60).fill(-600)], ["reverseImmediately", [600, -60]],
    ["sustained", Array(60).fill(-120), { interval: 8 }],
  ];
  for (const [name, deltas, options] of cases) { phase = name; await reset(); results[name] = await gesture(deltas, options); }
  if (!baseline) {
    assert.ok(results.smallPixel.distance < 0, "small wheel events must reach the native CLI");
    assert.ok(results.mouseNotch.distance < -1, "preserve a wheel event's distance instead of one report");
    assert.ok(results.fastSwipe.distance < results.mouseNotch.distance, "fast swipes must scroll farther");
    assert.equal(results.lineMode.distance, -3); assert.ok(results.pageMode.distance < -10);
    assert.ok(results.fineTrackpad.distance < -3, "retain small trackpad deltas");
    assert.ok(results.burst.packets <= 2 && results.burst.wheelReports <= 24, "coalesce a burst without a long input backlog");
    assert.ok(results.reverseImmediately.distance < 0 && results.reverseImmediately.directions.every((direction) => direction === "up"), "new direction must replace unsent momentum");
    assert.ok(results.sustained.firstResponseMs < 100 && results.sustained.tailMs < 120, "respond promptly and stop promptly");

    phase = "browser mouse wheel input";
    await reset();
    const screen = await page.$('.native-session-output .xterm-screen'), bounds = await screen.boundingBox();
    await page.mouse.move(bounds.x + 100, bounds.y + 100); await page.mouse.wheel({ deltaY: -120 });
    await page.waitForFunction(() => Number(document.querySelector('.native-session-output .xterm-rows')?.textContent.match(/SCROLL_OFFSET=(\d+)/)?.[1]) < 5999);

    if (!firefox) {
      phase = "CPU throttling under sustained scroll";
      const cdp = await page.createCDPSession();
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      try {
        await reset(); results.cpuThrottled = await gesture(Array(90).fill(-120), { interval: 8 });
        assert.ok(results.cpuThrottled.distance < -90);
        assert.ok(results.cpuThrottled.firstResponseMs < 200 && results.cpuThrottled.tailMs < 200, "bounded response latency under CPU pressure");
        assert.ok(results.cpuThrottled.maxFrameMs < 200, "no long main-thread stall while scrolling");
      } finally { await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }); await cdp.detach(); }
    }

    phase = "horizontal and modified gestures";
    await reset(); assert.equal((await gesture([-120], { horizontal: 500 })).wheelReports, 0);
    await reset(); assert.equal((await gesture([-120], { ctrl: true })).wheelReports, 1);
    await reset(); assert.equal((await gesture([-120], { shift: true })).wheelReports, 0);

    phase = "native click and text input";
    await reset();
    const row = await page.$(".native-session-output .xterm-rows > div:nth-child(2)"); const box = await row.boundingBox();
    await page.mouse.click(box.x + 8, box.y + box.height / 2);
    await page.waitForFunction(() => document.querySelector(".native-session-output .xterm-rows")?.textContent.includes("▾ Worked for sample task"));
    await page.focus(".native-session-output .xterm-helper-textarea"); await page.keyboard.type("unsent draft");
    await page.waitForFunction(() => document.querySelector(".native-session-output .xterm-rows")?.textContent.includes("› unsent draft"));

    phase = "prompt insertion cancels queued scrolling";
    const promptContent = "A reusable test prompt.";
    const promptResponse = await fetch(`${base}/api/prompts?token=${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Scroll test", content: promptContent }) });
    assert.ok(promptResponse.ok); promptId = (await promptResponse.json()).id;
    await page.click('.native-agent-controls [aria-label="Prompt library"]');
    await page.waitForSelector('[aria-label="Insert Scroll test"]');
    await page.evaluate(() => {
      window.__scrollInputs = [];
      const screen = document.querySelector(".native-session-output .xterm-screen"), box = screen.getBoundingClientRect();
      screen.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -600, clientX: box.x + 100, clientY: box.y + 100 }));
      document.querySelector('[aria-label="Insert Scroll test"]').click();
    });
    await delay(100);
    const promptInputs = await page.evaluate(() => window.__scrollInputs.map(({ data }) => data));
    // xterm normalizes pasted LF into the terminal's CR line endings.
    assert.ok(promptInputs.includes(`\x1b[200~\r${promptContent}\r\x1b[201~`), `prompt stays a bracketed, unsent draft: ${JSON.stringify(promptInputs)}`);
    assert.equal(promptInputs.some((data) => /\x1b\[<6[45];/.test(data)), false, "stale wheel motion must not run after inserting a prompt");
    await fetch(`${base}/api/prompts/${promptId}?token=${token}`, { method: "DELETE" }); promptId = undefined;

    phase = "native Escape returns to the latest response without an AW overlay";
    await reset();
    assert.equal(await page.$('.native-session-output [aria-label="Back to bottom"]'), null);
    await page.focus(".native-session-output .xterm-helper-textarea");
    await page.evaluate(() => {
      const screen = document.querySelector(".native-session-output .xterm-screen"), box = screen.getBoundingClientRect();
      screen.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -600, clientX: box.x + 100, clientY: box.y + 100 }));
    });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector(".native-session-output .xterm-rows")?.textContent.includes("SCROLL_OFFSET=9000"));
    await delay(100);
    assert.ok(await page.$eval(".native-session-output .xterm-rows", (el) => el.textContent.includes("SCROLL_OFFSET=9000")));

    phase = "reconnect, resize and zoom";
    const connections = await page.evaluate(() => window.__scrollConnections);
    await reset(); await page.evaluate(() => [...document.querySelectorAll('.native-agent-controls button')].find((button) => button.textContent === "Reconnect").click());
    await page.waitForFunction((previous) => window.__scrollConnections > previous, {}, connections);
    await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === "running");
    await page.waitForFunction(() => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes("SCROLL_OFFSET=6000"));
    assert.ok((await gesture([-120])).distance < -1);
    await page.setViewport({ width: 1280, height: 800 }); await delay(80); await reset();
    assert.ok((await gesture([-120])).distance < -1);
    await page.click('[aria-label="Zoom in"]'); await delay(80); await reset();
    assert.ok((await gesture([-120])).distance < -1);

    phase = "ordinary terminal scrollback stays local";
    send("AW_SCROLL_OFF\r"); await page.waitForFunction(() => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes("SCROLL_BENCH_ENDED"));
    send("AW_HISTORY\r"); await page.waitForFunction(() => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes("HISTORY_299"));
    const before = await page.$eval('.native-session-output .xterm-rows > div:first-child', (el) => el.textContent);
    const ordinary = await gesture([-300], { trusted: true });
    assert.equal(ordinary.packets, 0, "normal scrollback must not send native input");
    assert.notEqual(await page.$eval('.native-session-output .xterm-rows > div:first-child', (el) => el.textContent), before);
    assert.equal(await page.$('.native-session-output [aria-label="Back to bottom"]'), null);
    await page.focus(".native-session-output .xterm-helper-textarea");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes("HISTORY_299"));

    phase = "large local scrollback";
    send("AW_LONG_HISTORY\r");
    await page.waitForFunction(() => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes("LONG_HISTORY_9999"));
    const firstLine = await page.$eval('.native-session-output .xterm-rows > div:first-child', (el) => el.textContent);
    results.largeScrollback = await gesture(Array(60).fill(-120), { interval: 8, trusted: true });
    assert.equal(results.largeScrollback.packets, 0);
    assert.ok(results.largeScrollback.maxFrameMs < 150, "large scrollback must remain responsive");
    assert.notEqual(await page.$eval('.native-session-output .xterm-rows > div:first-child', (el) => el.textContent), firstLine);
    assert.equal(await readFile(statePath, "utf8"), nativeBefore);
    assert.deepEqual(errors, []);
  }
  const report = { browser: firefox ? "firefox" : "chrome", passed: true, results };
  await writeFile(`/tmp/aw-terminal-scroll-${baseline ? "before" : firefox ? "firefox" : "after"}.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, results: Object.fromEntries(Object.entries(results).map(([name, { directions, ...metrics }]) => [name, metrics])) }));
} catch (error) { console.error(`Terminal scroll check failed during ${phase}`); throw error; }
finally {
  if (promptId) await fetch(`${base}/api/prompts/${promptId}?token=${token}`, { method: "DELETE" });
  socket.close(); await browser.close();
}
