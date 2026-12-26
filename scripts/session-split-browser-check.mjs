// AGENT_WORKBENCH_BROWSER_CHECK=scripts/session-split-browser-check.mjs npm run smoke:native
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const { base, token, statePath } = JSON.parse(process.argv[2]);
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
const page = await browser.newPage({ viewport: { width: 1840, height: 900 } });
page.setDefaultTimeout(7000);
const errors = [], opens = [], stops = [];
let healthChecks = 0;
page.on("pageerror", error => errors.push(error.message));
page.on("request", request => {
  if (new URL(request.url()).pathname === "/api/health") healthChecks++;
  if (request.method() === "POST" && request.url().includes("/api/native-sessions/open")) opens.push(request.postDataJSON().sessionId);
});
page.on("websocket", socket => socket.on("framesent", ({ payload }) => {
  if (/terminal\.stop|shell\.stop/.test(String(payload))) stops.push(payload);
}));
const row = n => page.locator(`.native-session-row[data-session-id="${id(n)}"]`);
const pane = n => page.locator(`.session-pane[data-session-id="${id(n)}"]`);
const close = n => pane(n).locator(".pane-close").click();
const drag = n => row(n).locator(".native-session-row-open").dragTo(page.locator(".native-session-view"));
const events = async () => (await readFile(`${statePath}.log`, "utf8")).trim().split("\n").map(JSON.parse);
const starts = async n => (await events()).filter(event => event.kind === "tty.start" && event.id === id(n)).length;
const screenshot = async name => {
  if (process.env.AW_SPLIT_PREVIEW) await page.screenshot({ path: `${process.env.AW_SPLIT_PREVIEW}/aw-split-${name}.png` });
};
async function expectAlignedHeaders() {
  const offsets = await page.locator(".session-pane").evaluateAll(items => items.map(p => {
    const header = p.querySelector(".session-pane-heading").getBoundingClientRect();
    const output = p.querySelector(".native-session-output").getBoundingClientRect();
    const shell = p.querySelector(".native-project-terminal")?.getBoundingClientRect();
    return [header.left - output.left, header.right - (shell ?? output).right];
  }));
  assert.ok(offsets.flat().every(offset => Math.abs(offset) < 0.5), `Pane edge offsets (px): ${JSON.stringify(offsets)}`);
}
async function expectPanes(numbers, selected) {
  await page.waitForFunction(({ ids, active }) => {
    const panes = [...document.querySelectorAll(".session-pane")];
    return panes.length === ids.length && panes.every((p, i) =>
      p.dataset.sessionId === ids[i] && p.dataset.active === String(ids[i] === active) &&
      p.querySelector(".native-agent-controls .terminal-status")?.textContent === "running" &&
      p.querySelector(".native-session-output .xterm-rows")?.textContent.replace(/\s/g, "").includes("SESSION" + ids[i]));
  }, { ids: numbers.map(id), active: id(selected) });
  assert.equal(new URL(page.url()).searchParams.get("session"), id(selected));
  assert.equal(await page.locator(".session-pane-heading").count(), numbers.length > 1 ? numbers.length : 0);
  if (numbers.length > 1) {
    const widths = await page.locator(".session-pane").evaluateAll(items => items.map(p => p.getBoundingClientRect().width));
    assert.ok(Math.max(...widths) - Math.min(...widths) <= 1 && Math.min(...widths) >= 360, widths.join(","));
    await expectAlignedHeaders();
  }
}
let phase = "initial";
try {
  await page.goto(`${base}/?token=${token}&backend=codex&session=${id(1)}`);
  await expectPanes([1], 1);
  const first = await pane(1).locator(".native-session-output .xterm").elementHandle();
  const initialChecks = healthChecks;
  phase = "cancel drag";
  const start = await row(2).boundingBox();
  await page.mouse.move(start.x + 20, start.y + 20);
  await page.mouse.down();
  await page.mouse.move(850, 460, { steps: 12 });
  await page.locator(".session-drop-preview").waitFor();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.locator(".session-drop-preview").waitFor({ state: "detached" });
  await expectPanes([1], 1);
  phase = "drag two, then three";
  await drag(2);
  await expectPanes([1, 2], 2);
  await screenshot("two");
  await pane(2).getByLabel("Toggle shell").click();
  await pane(2).locator(".native-shell-controls .terminal-status.running").waitFor();
  await expectAlignedHeaders();
  await pane(2).getByLabel("Toggle shell").click();
  await expectAlignedHeaders();
  await drag(3);
  await expectPanes([1, 2, 3], 3);
  await screenshot("three");
  assert.equal(await first.evaluate(element => element.isConnected), true);
  assert.equal(await page.locator(".session-drop-preview").count(), 0);
  assert.equal(healthChecks, initialChecks);
  phase = "duplicate and keyboard isolation";
  await drag(2);
  await expectPanes([1, 2, 3], 2);
  assert.equal(await page.evaluate(() => document.activeElement.closest(".session-pane")?.dataset.sessionId), id(2));
  assert.deepEqual(opens, [id(1), id(2), id(3)]);
  await pane(1).locator(".pane-title").click();
  await page.keyboard.insertText("pane-one-input");
  await expectPanes([1, 2, 3], 1);
  await pane(3).locator(".pane-title").click();
  await page.keyboard.insertText("pane-three-input");
  await expectPanes([1, 2, 3], 3);
  await page.waitForFunction(() => document.querySelector('.session-pane[data-active="true"] .xterm-rows').textContent.includes("pane-three-input"));
  const inputs = (await events()).filter(e => e.kind === "tty.input" && e.data.includes("pane-"));
  assert.deepEqual(inputs.map(e => e.id), [id(1), id(3)]);
  phase = "separate summaries";
  await pane(3).locator(".session-summary-toggle").click();
  await pane(3).getByLabel("Edit session summary").click();
  await pane(3).getByLabel("Session summary text").fill("Third session only");
  await pane(3).getByRole("button", { name: "Save", exact: true }).click();
  await pane(3).getByText("Third session only").waitFor();
  assert.equal(await pane(1).locator(".session-summary-text").textContent(), "Keep native notes");
  await pane(3).locator(".session-summary-toggle").click();
  phase = "rename an unopened session without replacing a pane";
  const title = row(4).locator(".session-row-title strong");
  const name = row(4).getByRole("textbox", { name: "Rename session" });
  const original = await title.innerText();
  await title.dblclick();
  assert.equal(await name.inputValue(), original);
  await name.fill("Discard this title");
  await name.press("Escape");
  assert.equal(await title.innerText(), original);
  await title.dblclick();
  await name.fill("  分屏笔记  ");
  await name.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(await name.isVisible(), true);
  await name.press("Enter");
  assert.equal(await title.innerText(), "分屏笔记");
  await expectPanes([1, 2, 3], 3);
  assert.deepEqual(opens, [id(1), id(2), id(3)]);
  assert.equal(await starts(4), 0);
  phase = "normal click replaces one pane";
  await title.click();
  await expectPanes([1, 2, 4], 4);
  assert.equal(await pane(4).locator(".pane-title strong").innerText(), "分屏笔记");
  await pane(2).locator(".session-actions-button").click();
  await page.locator(".session-actions-menu").waitFor();
  await page.keyboard.press("Escape");
  await close(4);
  await expectPanes([1, 2], 2);
  const count = await starts(2);
  await close(2);
  await expectPanes([1], 1);
  assert.ok(await first.evaluate(element => element.isConnected), "first terminal was remounted");
  assert.equal(await page.evaluate(() => document.activeElement.closest(".session-pane")?.dataset.sessionId), id(1));
  phase = "menu, background process and refresh";
  await row(2).locator(".session-actions-button").click();
  await page.getByRole("menuitem", { name: "Open to the right" }).click();
  await expectPanes([1, 2], 2);
  assert.equal(await starts(2), count, "closing a pane stopped the CLI");
  assert.ok(!page.url().includes(id(1)), "other session leaked into the URL");
  await page.reload();
  await expectPanes([1, 2], 2);
  assert.equal(await title.innerText(), "分屏笔记");
  phase = "narrow desktop";
  await page.setViewportSize({ width: 1120, height: 740 });
  await drag(3);
  await expectPanes([1, 2, 3], 3);
  await screenshot("narrow");
  assert.ok(await pane(3).evaluate(p => p.getBoundingClientRect().right <= window.innerWidth));
  await pane(3).getByLabel("Toggle shell").click();
  await pane(3).locator(".native-shell-controls .terminal-status.running").waitFor();
  assert.equal(await page.locator(".native-project-terminal").count(), 1);
  assert.ok(await pane(3).evaluate(p => p.querySelector(".native-project-terminal").getBoundingClientRect().top >=
    p.querySelector(".native-session-output").getBoundingClientRect().bottom));
  await screenshot("shell");
  await expectAlignedHeaders();
  await pane(3).getByLabel("Toggle shell").click();
  await expectAlignedHeaders();
  phase = "close a pending pane and retry a failed one";
  await page.setViewportSize({ width: 1840, height: 900 });
  const path = "**/api/native-sessions/open*";
  let resolve;
  const promise = new Promise(release => { resolve = release; });
  await page.route(path, async route => { await promise; await route.continue(); }, { times: 1 });
  const pending = page.waitForRequest(req => req.url().includes("/api/native-sessions/open"));
  await drag(5);
  await pending;
  await pane(5).getByText("Opening session…").waitFor();
  await close(5);
  resolve();
  await expectPanes([1, 2, 3], 3);
  await page.route(path, route => route.fulfill({ status: 500, json: { message: "Temporary failure" } }), { times: 1 });
  await drag(4);
  await pane(4).getByRole("button", { name: "Retry" }).click();
  await expectPanes([1, 2, 3, 4], 4);
  assert.equal(await starts(5), 0);
  phase = "independent terminal scrollbars";
  const history = n => pane(n).getByRole("scrollbar", { name: "Session history" });
  for (const n of [2, 3]) {
    await pane(n).locator(".pane-title").click();
    await page.keyboard.insertText("AW_HISTORY");
    await page.keyboard.press("Enter");
    await history(n).waitFor();
  }
  const track = await history(2).boundingBox();
  await page.mouse.click(track.x + track.width / 2, track.y + 4);
  await page.waitForFunction(id => Number(document.querySelector(`[data-session-id="${id}"].session-pane [role=scrollbar]`)?.getAttribute("aria-valuenow")) < 100, id(2));
  assert.equal(await history(3).getAttribute("aria-valuenow"), "100");
  assert.notEqual(await history(2).getAttribute("aria-controls"), await history(3).getAttribute("aria-controls"));
  assert.deepEqual(stops, []);
  assert.deepEqual(errors, []);
} catch (error) {
  await screenshot("failure");
  console.error(phase, errors, await page.locator(".session-pane").evaluateAll(ps => ps.map(p =>
    [p.dataset.sessionId, p.dataset.active, p.querySelector(".terminal-status")?.textContent, p.querySelector(".error")?.textContent])));
  throw error;
} finally {
  await browser.close();
}
