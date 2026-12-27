import { selectWorkspaceView } from "./workspace-views.mjs";
import { selectAgent } from "./browser-agent.mjs";
// Isolated fictional catalogs and browser preferences; never use a real agent.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, logPath, project } = JSON.parse(process.argv[2]);
assert.ok(project.startsWith("/tmp/aw-"));
const backend = statePath ? "codex" : "claude";
const api = async (path, body) => {
  const response = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}token=${token}`, {
    method: body ? "PATCH" : "GET", headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, 200, await response.clone().text()); return response.json();
};
const sessions = (await api(`/api/native-sessions?backendId=${backend}`)).sessions;
assert.ok(sessions.length >= 2);
const [first, second] = sessions;
let graph = await api(`/api/session-graph?backendId=${backend}`);
graph = await api("/api/session-graph", { backendId: backend, revision: graph.revision, operation: { type: "stack.create", name: "Card display sample", sessionIds: [first.id, second.id] } });
const stack = graph.stacks.at(-1);
await api("/api/session-board", { backendId: backend, sessionId: second.id, column: "todo" });
await api("/api/session-board", { backendId: backend, sessionId: first.id, column: "todo" });
const nativeBefore = statePath ? await readFile(statePath, "utf8") : undefined;
const events = async () => (await readFile(statePath ? `${statePath}.log` : logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const starts = async () => (await events()).filter((event) => event.kind === (statePath ? "tty.start" : "start")).length;
const startsBefore = await starts();
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
  defaultViewport: { width: 1600, height: 960 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], opens = [], writes = [];
const boardReads = [], boardMoves = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  if (new URL(request.url()).pathname === "/api/session-board") {
    if (request.method() === "GET") boardReads.push(request.url());
    if (request.method() === "PATCH") boardMoves.push(JSON.parse(request.postData()));
  }
  if (request.method() === "POST" && request.url().includes("/api/native-sessions/open")) opens.push(request.postData());
  if (["POST", "PATCH", "DELETE"].includes(request.method()) && request.url().includes("/api/")) writes.push(new URL(request.url()).pathname);
});
const url = (view = "board") => `${base}/?token=${token}&backend=${backend}&view=${view}${view === "graph" ? `&stack=${stack.id}` : ""}`;
const row = (id) => `.native-session-row[data-session-id="${id}"]`;
const card = (id) => `.session-board-card[data-session-id="${id}"]`;
const visible = (selector) => page.$eval(selector, (element) => element.getClientRects().length > 0);
async function allCollapsed(selector, collapsed) {
  await page.waitForFunction(({ selector, collapsed }) => [...document.querySelectorAll(selector)].every((element) => element.classList.contains("is-collapsed") === collapsed), {}, { selector, collapsed });
}
async function single(selector, collapse, context = false) {
  await page.$eval(selector, (element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (context) await page.click(`${selector} strong`, { button: "right" });
  else await page.click(`${selector} .session-actions-button`);
  await page.waitForSelector('.session-actions-menu');
  const text = collapse ? "Collapse card" : "Expand card";
  await page.$$eval('.session-actions-menu [role="menuitem"]', (items, text) => {
    const item = items.find((element) => element.textContent === text);
    if (!item) throw new Error(`Missing ${text}; menu: ${items.map((element) => element.textContent).join(', ')}`); item.click();
  }, text);
  await page.waitForSelector('.session-actions-menu', { hidden: true });
  await page.waitForFunction(({ selector, collapse }) => document.querySelector(selector)?.classList.contains('is-collapsed') === collapse, {}, { selector, collapse });
}
async function checkTime(selector, session) {
  const actual = await page.$eval(selector, (element) => ({ value: element.getAttribute('datetime'), title: element.title, text: element.textContent }));
  assert.equal(actual.value, session.lastUpdated);
  assert.ok(actual.title.startsWith("Last updated:"));
  const expected = await page.evaluate((date) => new Intl.DateTimeFormat(undefined, { day: "2-digit", hour: "2-digit", minute: "2-digit", month: "short" }).format(Date.parse(date)), session.lastUpdated);
  assert.equal(actual.text, expected);
}
async function moveFromSidebar(from, to, inspect = false) {
  const reads = boardReads.length, moves = boardMoves.length, before = page.url();
  const menu = '.session-actions-menu[data-surface="sidebar"]';
  const choices = menu + ' .session-board-choices';
  await page.click(row(second.id) + ' .session-actions-button');
  await page.waitForSelector(menu);
  if (inspect) {
    assert.ok(await page.$eval(menu, el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
    const sidebarTop = await page.$eval('.native-session-list', el => el.scrollTop);
    await page.hover(menu);
    await page.mouse.wheel({ deltaY: 600 });
    await page.waitForFunction(menu => document.querySelector(menu)?.scrollTop > 0, {}, menu);
    assert.equal(await page.$eval('.native-session-list', el => el.scrollTop), sidebarTop);
    await page.keyboard.press("End");
    await page.waitForFunction(menu => document.querySelector(menu)?.scrollTop > 0, {}, menu);
    assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), "Delete");
    await page.keyboard.press("Home");
    assert.equal(boardReads.length, reads, "opening and scrolling the menu do not load Board");
  }
  await page.click(menu + ' [aria-expanded="false"]');
  await page.waitForSelector(choices + ' [aria-checked="true"]');
  assert.equal(await page.$eval(choices + ' [aria-checked="true"]', el => el.textContent), from);
  await page.click(choices + ' [aria-checked="true"]');
  assert.equal(boardMoves.length, moves, "clicking the current column must not reorder it");
  const labels = ["To do", "Doing", "Done"];
  if (inspect) {
    await page.screenshot({ path: `/tmp/aw-sidebar-board-${backend}.png` });
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), to);
    await page.keyboard.press("Enter");
  } else await page.click(choices + ` button:nth-child(${labels.indexOf(to) + 1})`);
  await page.waitForSelector(menu, { hidden: true });
  assert.equal(page.url(), before);
  assert.deepEqual(boardMoves.slice(moves), [{ backendId: backend, sessionId: second.id, column: ["todo", "doing", "done"][labels.indexOf(to)] }]);
}
let phase = "default collapsed cards";
try {
  await page.goto(url(), { waitUntil: "networkidle0" }); await page.waitForSelector(card(first.id));
  await allCollapsed('.native-session-row', true); await allCollapsed('.session-board-card', true);
  assert.equal(await visible(`${row(first.id)} > .native-session-row-open > small`), false);
  assert.equal(await visible(`${card(first.id)} footer`), false);
  assert.equal(await visible(`${card(first.id)} strong`), true);
  await page.screenshot({ path: `/tmp/aw-card-details-collapsed-${backend}.png` });
  const historyBefore = await page.evaluate(() => history.length);

  phase = "independent bulk controls";
  await page.click('[aria-label="Expand all sidebar cards"]'); await allCollapsed('.native-session-row', false);
  await allCollapsed('.session-board-card', true); await checkTime(`${row(first.id)} time`, first);
  await page.click('[aria-label="Expand all Board cards"]'); await allCollapsed('.session-board-card', false);
  await checkTime(`${card(first.id)} footer time`, first); assert.equal(await visible(`${card(first.id)} footer time`), true);
  await page.screenshot({ path: `/tmp/aw-card-details-expanded-${backend}.png` });
  await page.click('[aria-label="Collapse all sidebar cards"]'); await allCollapsed('.native-session-row', true); await allCollapsed('.session-board-card', false);

  phase = "per-card controls, context menu and isolated surfaces";
  await single(row(first.id), false);
  assert.equal(await page.$eval(row(second.id), (element) => element.classList.contains('is-collapsed')), true);
  await single(card(first.id), true, true);
  assert.equal(await page.$eval(row(first.id), (element) => element.classList.contains('is-collapsed')), false);
  assert.equal(await page.$eval(card(second.id), (element) => element.classList.contains('is-collapsed')), false);
  await single(card(first.id), false); await single(row(first.id), true);
  assert.deepEqual(writes, [], 'card display controls do not write to the gateway');
  assert.deepEqual(opens, [], 'card display controls do not open a session');
  assert.equal(await starts(), startsBefore);
  assert.equal(await page.evaluate(() => history.length), historyBefore, 'density changes do not add navigation entries');

  phase = "scrollable sidebar actions and immediate Board placement";
  await moveFromSidebar("To do", "Doing", true);
  await page.waitForSelector('[data-column="doing"] ' + card(second.id), { timeout: 1500 });
  await moveFromSidebar("Doing", "Done");
  await page.waitForSelector('[data-column="done"] ' + card(second.id), { timeout: 1500 });
  assert.ok((await api(`/api/session-board?backendId=${backend}`)).done.includes(second.id));
  assert.deepEqual(opens, []);
  assert.equal(await starts(), startsBefore);

  phase = "refresh, mixed state and bulk commands reset individual overrides";
  await single(card(second.id), true); await single(row(first.id), false);
  await page.reload({ waitUntil: 'networkidle0' }); await page.waitForSelector(card(first.id));
  assert.equal(await page.$eval(row(first.id), (element) => element.classList.contains('is-collapsed')), false);
  assert.equal(await page.$eval(row(second.id), (element) => element.classList.contains('is-collapsed')), true);
  assert.equal(await page.$eval(card(first.id), (element) => element.classList.contains('is-collapsed')), false);
  assert.equal(await page.$eval(card(second.id), (element) => element.classList.contains('is-collapsed')), true);
  await page.click('[aria-label="Expand all Board cards"]'); await allCollapsed('.session-board-card', false);
  await page.click('[aria-label="Collapse all Board cards"]'); await allCollapsed('.session-board-card', true);
  await page.reload({ waitUntil: 'networkidle0' }); await page.waitForSelector(card(first.id)); await allCollapsed('.session-board-card', true);
  assert.equal(await visible(`${row(first.id)} time`), true, 'Board batch changes leave sidebar overrides alone');

  phase = "saved view preferences synchronize without mixing surfaces or backends";
  const mirror = await browser.newPage();
  await mirror.goto(url(), { waitUntil: 'networkidle0' }); await mirror.waitForSelector(card(first.id));
  await mirror.click('[aria-label="Expand all Board cards"]'); await allCollapsed('.session-board-card', false);
  assert.equal(await visible(`${row(first.id)} time`), true);
  await page.bringToFront(); await page.click('[aria-label="Collapse all Board cards"]');
  await mirror.waitForFunction(() => [...document.querySelectorAll('.session-board-card')].every((element) => element.classList.contains('is-collapsed')), { polling: 100, timeout: 10000 });
  await mirror.close();
  if (statePath) {
    // This harness supplies an empty, temporary Claude home. Do not discover a
    // real profile while checking that changing providers cannot mix settings.
    const otherKey = 'agent-workbench.card-details.v1.sidebar.claude';
    await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ expanded: true, overrides: {} })), otherKey);
    await selectAgent(page, 'claude');
    await page.waitForFunction(() => new URL(location.href).searchParams.get('backend') === 'claude');
    await page.waitForFunction(() => document.querySelector('.native-session-list-tools small')?.textContent === '0 sessions');
    assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).expanded, otherKey), true);
    await selectAgent(page, backend); await page.waitForSelector(card(first.id));
    assert.equal(await visible(`${row(first.id)} time`), true); await allCollapsed('.session-board-card', true);
  }

  phase = "Graph update times without changing node dimensions or its menu";
  await page.goto(url('graph'), { waitUntil: 'networkidle0' });
  await page.waitForSelector(`[data-graph-node="${first.id}"] .graph-node-time`);
  await checkTime(`[data-graph-node="${first.id}"] .graph-node-time`, first);
  assert.equal(await page.$eval(`[data-graph-node="${first.id}"]`, (element) => element.style.height), '148px');
  await page.click(`[data-graph-node="${first.id}"] .session-actions-button`); await page.waitForSelector('.session-actions-menu');
  assert.equal(await page.$$eval('.session-actions-menu button', (items) => items.some((element) => /^(Expand|Collapse) card$/.test(element.textContent))), false);
  await page.keyboard.press('Escape'); await page.screenshot({ path: `/tmp/aw-card-details-graph-${backend}.png` });
  assert.deepEqual(opens, []); assert.equal(await starts(), startsBefore);

  phase = "sidebar moves immediately update Graph";
  await page.waitForSelector(`[data-graph-node="${second.id}"] .graph-node-status.done`);
  await moveFromSidebar("Done", "To do");
  await page.waitForSelector(`[data-graph-node="${second.id}"] .graph-node-status.todo`, { timeout: 1500 });

  phase = "collapsed cards still drag between columns";
  await page.goto(url(), { waitUntil: 'networkidle0' }); await page.waitForSelector(card(first.id));
  const bounds = await (await page.$(`${card(first.id)} strong`)).boundingBox();
  const target = await (await page.$('[data-column="doing"] .session-board-cards')).boundingBox();
  await page.mouse.move(bounds.x + 10, bounds.y + 8); await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + 20, { steps: 14 }); await page.mouse.up();
  await page.waitForFunction((id) => Boolean(document.querySelector(`[data-column="doing"] [data-session-id="${id}"]`)), {}, first.id);
  assert.ok((await api(`/api/session-board?backendId=${backend}`)).doing.includes(first.id));
  assert.deepEqual(opens, []);

  phase = "expanded status controls and collapsed title navigation";
  await single(card(first.id), false); await page.select(`${card(first.id)} select`, 'done');
  await page.waitForFunction((id) => Boolean(document.querySelector(`[data-column="done"] [data-session-id="${id}"]`)), {}, first.id);
  assert.ok((await api(`/api/session-board?backendId=${backend}`)).done.includes(first.id));
  // Completing a linked source must retain the existing handoff review flow.
  await page.waitForSelector('.handoff-dialog');
  await page.click('.handoff-dialog > header button');
  await page.waitForSelector('.handoff-dialog', { hidden: true });
  await single(card(first.id), true);
  await page.click(`${card(first.id)} .session-board-card-open`);
  await page.waitForFunction((id) => document.querySelector('.native-session-heading code')?.textContent === id, {}, first.id);
  await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === 'running');
  const terminal = await page.$('.native-terminal-surface .xterm-helper-textarea');
  assert.ok(terminal);
  const startsWhileOpen = await starts();
  phase = "move another session without disturbing the active terminal";
  await moveFromSidebar("To do", "Doing");
  await page.click('[aria-label="Expand all sidebar cards"]'); await allCollapsed('.native-session-row', false);
  await page.click('[aria-label="Collapse all sidebar cards"]'); await allCollapsed('.native-session-row', true);
  assert.equal(await terminal.evaluate((element) => element === document.querySelector('.native-terminal-surface .xterm-helper-textarea')), true, 'density controls preserve the current terminal DOM and input');
  assert.equal(await starts(), startsWhileOpen, 'density controls do not restart the active CLI');
  await selectWorkspaceView(page, "Board"); await page.waitForSelector(card(first.id));
  assert.equal(await page.$eval(card(first.id), (element) => element.classList.contains('is-collapsed')), true);
  assert.equal(opens.length, 1, 'only the explicit title click opens the native session');
  assert.deepEqual(await api(`/api/session-graph?backendId=${backend}`), graph);

  phase = "unavailable or malformed browser storage keeps display controls usable";
  const context = await browser.createBrowserContext(), isolated = await context.newPage();
  await isolated.evaluateOnNewDocument((backend) => {
    const key = `agent-workbench.card-details.v1.sidebar.${backend}`;
    localStorage.setItem(key, '{malformed');
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { if (key.startsWith('agent-workbench.card-details.')) throw new DOMException('Unavailable', 'QuotaExceededError'); return original.call(this, key, value); };
  }, backend);
  await isolated.goto(url(), { waitUntil: 'networkidle0' }); await isolated.waitForSelector('.native-session-row');
  assert.equal(await isolated.$$eval('.native-session-row', (items) => items.every((element) => element.classList.contains('is-collapsed'))), true);
  await isolated.click('[aria-label="Expand all sidebar cards"]');
  await isolated.waitForFunction(() => [...document.querySelectorAll('.native-session-row')].every((element) => !element.classList.contains('is-collapsed')));
  await context.close();
  if (nativeBefore) assert.equal(await readFile(statePath, 'utf8'), nativeBefore);
  assert.deepEqual(errors, []);
  console.log(`Card details passed (${backend}): default compact view, separate batch/individual controls, right-click menus, reload persistence, no native starts or server writes from toggles, readable native update timestamps, original Graph size/menu, collapsed drag, expanded status select, explicit session opening, malformed/unavailable storage, preserved native history.`);
} catch (error) {
  await page.screenshot({ path: `/tmp/aw-card-details-failure-${backend}.png` }).catch(() => undefined);
  throw new Error(`Card details phase: ${phase}`, { cause: error });
} finally { await browser.close(); }
