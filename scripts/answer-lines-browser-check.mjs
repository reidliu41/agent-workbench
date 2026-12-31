// Run via scripts/native-smoke.mjs with the isolated Codex CLI fixture.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { WebSocket } from "ws";

const { base, token, statePath } = JSON.parse(process.argv[2]);
assert.ok(statePath.startsWith("/tmp/aw-native-smoke-"));
const id = "00000000-0000-4000-8000-000000000003";
const browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
const page = await browser.newPage({ viewport: { width: 1520, height: 925 }, deviceScaleFactor: Number(process.env.AW_TEST_DPR || 1) });
const errors = [], sent = [], reads = [];
const socket = new WebSocket(base.replace("http", "ws") + "/ws?token=" + token);
try {
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  page.setDefaultTimeout(6000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => { if (msg.type() === "error" && errors.length < 4) errors.push(msg.text()); });
  page.on("request", request => { if (request.url().includes("/answer-lines?")) reads.push(request.url()); });
  page.on("websocket", socket => socket.on("framesent", ({payload}) => {
    if (/terminal\.(input|resize|open)/.test(String(payload))) sent.push(payload);
  }));
  if (process.env.AW_TEST_WEB_DIST) {
    const index = await readFile(join(process.env.AW_TEST_WEB_DIST, "index.html"), "utf8");
    await page.route("**/assets/*", route => {
      const path = new URL(route.request().url()).pathname;
      const asset = /^\/assets\/(?:main|index)-/.test(path) ?
        [...index.matchAll(/"(\/assets\/[^"]+)"/g)].find(m => m[1].endsWith(path.slice(-3)))?.[1] : path;
      if (asset !== path && path.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: 'import "' + asset + '";' });
      return route.fulfill({ path: join(process.env.AW_TEST_WEB_DIST, asset) });
    });
  }
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } });
  });
  const toggle = page.getByRole("button", { name: "Answer line numbers" });
  const surface = page.locator(".native-terminal-output .xterm-screen");
  const layer = page.locator(".terminal-answer-lines");
  const numbers = () => layer.locator("span").evaluateAll(spans => spans.map(s => s.dataset.line).filter(Boolean));
  const screen = () => surface.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height, text: [...el.querySelector(".xterm-rows").children].map(row => row.textContent) };
  });
  await page.goto(base + "/?token=" + token + "&backend=codex&session=" + id);
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("SESSION"));
  const task = (await (await fetch(base + "/api/tasks?token=" + token)).json()).find(task => task.agentSessionId === id);
  const command = value => socket.send(JSON.stringify({ type: "terminal.input", taskId: task.id, data: value + "\r" }));
  await page.locator(".native-terminal-output textarea.xterm-helper-textarea").focus();
  await command("AW_LINES_START");
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("缓存"));
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  assert.equal(await layer.count(), 0);
  assert.equal(reads.length, 0);
  const before = await screen(), messages = sent.length;
  await toggle.click();
  await layer.locator('[data-line="4"]').first().waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains("xterm-helper-textarea")), true);
  assert.deepEqual(await numbers(), ["1", "2", "3", "4", "1", "2", "3", "4"]);
  const enabled = await screen();
  assert.ok(enabled.x >= before.x + 12, "use the blank space on the right");
  assert.deepEqual(enabled, { ...before, x: enabled.x }, "changing the margin preserves the entire grid");
  assert.equal(sent.length, messages, "toggle must not write or resize the terminal");
  if (process.env.AW_TEST_SCREENSHOT) await page.screenshot({ path: process.env.AW_TEST_SCREENSHOT });
  const dy = before.height / before.text.length;
  await page.mouse.move(enabled.x + 1, before.y + dy * 2.5);
  await page.mouse.down();
  await page.mouse.move(enabled.x + 280, before.y + dy * 3.5, { steps: 6 });
  if (process.env.AW_TEST_SCREENSHOT) await surface.locator("..").screenshot({ path: process.env.AW_TEST_SCREENSHOT + "-selection.png" });
  await page.mouse.up();
  await page.waitForFunction(() => window.copied);
  assert.equal(await page.evaluate(() => window.copied.trim()), "Open the list.\n  Choose a question.");
  await command("AW_LINES_MIDDLE");
  await layer.locator('[data-line="91"]').waitFor();
  assert.deepEqual(await numbers(), Array.from({length: 18}, (_, i) => String(i + 91)));
  assert.equal(reads.length, 1, "cached viewport change needs no more requests");
  await command("AW_LINES_DIALOG");
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("Select"));
  assert.deepEqual(await numbers(), []);
  await command("AW_LINES_MIDDLE");
  await layer.locator('[data-line="91"]').waitFor();
  await command("AW_LINES_STRIP");
  await page.waitForFunction(() => !document.querySelector(".xterm-rows")?.firstElementChild.textContent.includes("缓存"));
  await page.reload();
  await layer.locator('[data-line="91"]').waitFor();
  assert.ok(new URL(reads.at(-1)).searchParams.has("match"), "resolve a blank heading from the visible answer after reload");
  assert.deepEqual(await numbers(), Array.from({length: 18}, (_, i) => String(i + 91)));
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  await command("AW_ACTIVITY status");
  await page.locator(".session-icon.is-working").first().waitFor();
  await command("AW_LINES_NEXT");
  await layer.locator('[data-line="1"]').waitFor();
  assert.deepEqual(await numbers(), ["1", "2"], "the next completed turn restarts without reopening the session");
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".terminal-zoom-controls output")?.textContent === "130%");
  await layer.locator('[data-line="1"]').waitFor();
  await command("AW_LINES_DEEP");
  await layer.locator('[data-line="2537"]').waitFor();
  assert.deepEqual(await numbers(), ["2537", "2538", "2539", "2540", "2542", "2544", "2545"]);
  const afterZoom = await screen();
  const label = await layer.locator('[data-line="2537"]').boundingBox();
  assert.ok(label.x + label.width <= afterZoom.x + 9, "at least 11px before the answer at 130%");
  assert.ok(await layer.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 15), "numbers follow terminal zoom");
  if (process.env.AW_TEST_SCREENSHOT) await page.screenshot({path: process.env.AW_TEST_SCREENSHOT + "-long.png"});
  await page.mouse.move(afterZoom.x + 1, afterZoom.y + afterZoom.height / afterZoom.text.length * 2.5);
  await page.mouse.down();
  await page.mouse.move(afterZoom.x + 300, afterZoom.y + afterZoom.height / afterZoom.text.length * 2.5, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(() => window.copied?.trim() === "从这里开始看一个例子。");
  await toggle.click();
  assert.equal(await layer.count(), 0);
  assert.deepEqual(await screen(), { ...afterZoom, x: before.x });
  await toggle.click();
  await command("AW_LINES_DIGITS");
  await layer.locator('[data-line="3808"]').waitFor();
  // A second viewer can shrink the shared PTY without resizing this pane.
  // The unused columns must stay to the right of the text.
  const footer = surface.locator(".xterm-rows > :last-child");
  const [, cols, rows] = (await footer.innerText()).match(/esc latest (\d+)x(\d+)/).map(Number);
  const initial = await screen();
  for (const columns of [cols - 5, cols]) {
    socket.send(JSON.stringify({ type: "terminal.resize", taskId: task.id, cols: columns, rows }));
    await footer.filter({ hasText: `esc latest ${columns}x${rows}` }).waitFor();
    const grid = await screen();
    const number = await layer.locator('[data-line="3808"]').boundingBox();
    const gap = grid.x + 2 * grid.width / columns - number.x - number.width;
    assert.ok(gap >= 11 && gap <= 16, "shared terminal gap at 130% was " + gap);
    assert.equal(grid.x, initial.x, "a narrower shared terminal must not move the text");
  }
  const sizes = new Map(), advances = new Map();
  async function zoomTo(target, expected, wide) {
    let zoom = parseInt(await page.locator(".terminal-zoom-controls output").textContent());
    const direction = zoom < target ? 1 : -1;
    const control = page.getByRole("button", { name: direction > 0 ? "Zoom in" : "Zoom out", exact: true });
    while (zoom !== target) {
      const footer = await surface.locator(".xterm-rows > :last-child").innerText();
      await control.click();
      zoom += direction * 10;
      // Wait for the CLI to repaint after xterm resizes the previous frame.
      await page.waitForFunction(({ previous, last }) => {
        const text = document.querySelector(".xterm-rows > :last-child")?.innerText;
        return text !== previous && /esc latest \d+x\d+/.test(text) &&
          document.querySelector(`.terminal-answer-lines [data-line="${last}"]`);
      }, { previous: footer, last: expected.at(-1) });
      assert.deepEqual(await numbers(), expected);
      const stats = await layer.evaluate(el => {
        const screen = el.parentElement.querySelector(".xterm-screen").getBoundingClientRect();
        const bounds = el.closest(".native-terminal-output").getBoundingClientRect();
        const metrics = [...el.children].filter(row => row.dataset.line).map(row => {
          const style = getComputedStyle(row, "::before");
          const width = parseFloat(style.width) * new DOMMatrix(style.transform).a;
          const rect = row.getBoundingClientRect();
          return { digit: width / row.dataset.line.length, fits: width <= rect.width && rect.left >= bounds.left, right: rect.right };
        });
        const cell = screen.width / Number(el.parentElement.querySelector(".xterm-rows > :last-child").innerText.match(/(\d+)x\d+/)[1]);
        const track = el.parentElement.querySelector(".terminal-history-track");
        return { metrics, size: parseFloat(getComputedStyle(el).fontSize), gap: screen.left + cell * 2 - metrics[0].right,
          space: bounds.right - screen.right, clear: track.hidden || track.getBoundingClientRect().left >= screen.right };
      });
      const first = stats.metrics[0];
      assert.ok(stats.metrics.every(m => m.fits && m.right === first.right && Math.abs(m.digit - first.digit) < .05), "fixed digit width at " + zoom);
      assert.ok(stats.space >= 10 && stats.clear, "keep scrollbar clear at " + zoom);
      assert.ok(stats.gap >= (wide ? 4 : zoom >= 130 ? 11 : 8), "gap before text at " + zoom + " was " + stats.gap);
      if (zoom === 130) assert.ok(first.digit >= 6.7, "four digits stay legible");
      if (sizes.has(zoom)) assert.equal(sizes.get(zoom), stats.size);
      if (advances.has(zoom)) assert.ok(Math.abs(advances.get(zoom) - first.digit) < .05, "same digits in longer answers");
      sizes.set(zoom, stats.size);
      advances.set(zoom, first.digit);
    }
  }
  for (const target of [80, 200, 130]) await zoomTo(target, ["1", "9", "10", "99", "100", "999", "1000", "3808"], false);
  assert.equal(sizes.size, 13);
  if (process.env.AW_TEST_SCREENSHOT) await page.screenshot({ path: process.env.AW_TEST_SCREENSHOT + "-digits.png" });
  await command("AW_ACTIVITY status");
  await page.locator(".session-icon.is-working").first().waitFor();
  await command("AW_LINES_WIDE");
  await layer.locator('[data-line="10000"]').waitFor();
  const windowReads = reads.length;
  for (const target of [80, 200, 130]) await zoomTo(target, ["9998", "9999", "10000", "10001", "10002", "10003"], true);
  assert.equal(reads.length, windowReads, "zooming in a long answer reuses the same page");
  await command("AW_LINES_LIMIT");
  await layer.locator('[data-line="30000"]').waitFor();
  assert.deepEqual(await numbers(), ["29997", "29998", "29999", "30000"]);
  assert.ok((await screen()).text.some(s => s.includes("Long response item 30002")), "the terminal text is not capped");
  if (process.env.AW_TEST_SCREENSHOT) await page.screenshot({ path: process.env.AW_TEST_SCREENSHOT + "-limit.png" });
  await command("AW_LINES_OVER");
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("Long response item 30006"));
  await page.waitForFunction(() => !document.querySelector('.answer-line-toggle')?.title.includes("Loading"));
  assert.deepEqual(await numbers(), []);
  await command("AW_LINES_BACK");
  await layer.locator('[data-line="8193"]').waitFor();
  assert.deepEqual(await numbers(), ["8191", "8192", "8193", "8194", "8195", "8196"]);
  await command("AW_LINES_DIGITS");
  await layer.locator('[data-line="3808"]').waitFor();
  await toggle.click();
  const secondId = id.slice(0, -1) + "4";
  const pane = key => page.locator(`.session-pane[data-session-id="${key}"]`);
  await page.locator(`.native-session-row[data-session-id="${secondId}"] .native-session-row-open`).dragTo(page.locator(".native-session-view"));
  const left = pane(id), right = pane(secondId);
  await right.locator(".xterm-rows").filter({ hasText: "SESSION" }).waitFor();
  const second = (await (await fetch(base + "/api/tasks?token=" + token)).json()).find(t => t.agentSessionId === secondId);
  socket.send(JSON.stringify({ type: "terminal.input", taskId: second.id, data: "AW_LINES_START\r" }));
  await right.locator(".xterm-rows").filter({ hasText: "缓存" }).waitFor();
  socket.send(JSON.stringify({ type: "terminal.input", taskId: second.id, data: "AW_LINES_STRIP\r" }));
  await right.locator(".xterm-rows").filter({ hasText: "Example line 91" }).waitFor();
  await right.locator(".answer-line-toggle").click();
  await right.locator('[data-line="91"]').waitFor();
  await left.locator('[data-line="1"]').waitFor();
  assert.equal(await left.locator('[data-line="91"]').count(), 0);
  assert.equal(await right.locator('[data-line="1"]').count(), 0);
  if (process.env.AW_TEST_SCREENSHOT) await page.screenshot({ path: process.env.AW_TEST_SCREENSHOT + "-split.png" });
  await right.locator(".pane-close").click();
  await left.locator('[data-line="1"]').waitFor();
  await left.locator(".answer-line-toggle").click();
  assert.equal(await layer.count(), 0);
  const events = (await readFile(statePath + ".log", "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(events.filter(e => e.kind === "tty.start" && e.id === id).length, 1);
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(errors, sent.length, reads.length, await page.evaluate(() => document.body.innerText.slice(-500)));
  throw error;
} finally { socket.close(); await browser.close(); }
