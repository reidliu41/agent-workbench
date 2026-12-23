import { selectAgent } from "./browser-agent.mjs";
// Run through native-smoke.mjs with temporary native sessions and store data.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath } = JSON.parse(process.argv[2]);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
async function api(path, body) {
  const response = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}token=${token}`, { method: body ? "PATCH" : "GET", headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  assert.equal(response.status, 200, await response.clone().text()); return response.json();
}
const catalog = (await api("/api/native-sessions?backendId=codex")).sessions;
const extra = catalog.find((session) => ![1, 2, 3, 4, 5].some((n) => id(n) === session.id)).id;
let graph = await api("/api/session-graph?backendId=codex");
async function change(operation) { graph = await api("/api/session-graph", { backendId: "codex", revision: graph.revision, operation }); }
await change({ type: "stack.create", name: "Navigation A", sessionIds: [id(1), id(2), id(3)] }); const stackA = graph.stacks[0].id;
await change({ type: "stack.create", name: "Navigation B", sessionIds: [id(4), id(5), extra] }); const stackB = graph.stacks[1].id;
await change({ type: "tag.create", name: "History filter", color: "#9dbd84" }); const tag = graph.tags[0].id;
await change({ type: "tags.assign", sessionIds: catalog.map((session) => session.id), tagIds: [tag] });
for (const [column, members] of Object.entries({ todo: [id(1), id(2)], doing: [id(3), id(4)], done: [id(5), extra] })) for (const sessionId of members) await api("/api/session-board", { backendId: "codex", sessionId, column });
const boardBefore = await api("/api/session-board?backendId=codex");
const nativeBefore = await readFile(statePath, "utf8");
const events = async () => (await readFile(`${statePath}.log`, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const startsBefore = (await events()).filter((entry) => entry.kind === "tty.start").length;
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1680, height: 420 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], opens = []; let phase = "initial Board";
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/api/native-sessions/open")) opens.push(JSON.parse(request.postData())); });
const view = () => new URL(page.url()).searchParams.get("view") || "session";
const scroll = () => page.$$eval(".session-board-column", (columns) => Object.fromEntries(columns.map((column) => [column.dataset.column, column.querySelector(".session-board-cards").scrollTop])));
async function waitBoard() { await page.waitForSelector(".session-board-card"); await page.waitForFunction(() => document.querySelectorAll('.session-board-card').length === 6); }
async function waitSession(n) {
  await page.waitForFunction((value) => !document.querySelector('.native-session-view').hidden && document.querySelector('.native-session-heading code')?.textContent === value, {}, id(n));
  await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === 'running');
  await page.waitForFunction((value) => document.querySelector('.native-session-output .xterm-rows')?.textContent.replace(/\s/g, '').includes(`SESSION${value}`), {}, id(n));
}
async function expectScroll(expected) {
  await page.waitForFunction((expected) => Object.entries(expected).every(([column, value]) => Math.abs(document.querySelector(`[data-column="${column}"] .session-board-cards`).scrollTop - value) < 1), {}, expected);
}
async function back() { await page.goBack(); }
async function forward() { await page.goForward(); }
try {
  await page.goto(`${base}/?token=${token}&view=board&tags=${tag}`, { waitUntil: "networkidle0" });
  // Match both "original project" and the newly created "new project" so all three columns scroll.
  await waitBoard(); await page.type('[aria-label="Search sessions"]', "project");
  // Scroll restoration is exercised with the user-selected expanded density.
  await page.click('[aria-label="Expand all Board cards"]');
  await page.evaluate(() => { window.__navigationProbe = "same-document"; });
  await page.waitForFunction(() => !document.querySelector('.session-board select')?.disabled);
  await page.$$eval('.session-board-column', (columns) => columns.forEach((column, index) => {
    const list = column.querySelector('.session-board-cards'); list.scrollTop = (list.scrollHeight - list.clientHeight) * [1, 0.6, 0.3][index];
  }));
  await new Promise((resolve) => setTimeout(resolve, 80));
  const positions = await scroll(); assert.ok(Object.values(positions).every((value) => value > 5), JSON.stringify(positions));
  const sourceUrl = page.url(), historyBefore = await page.evaluate(() => history.length);
  assert.equal(opens.length, 0); assert.equal((await events()).filter((entry) => entry.kind === 'tty.start').length, startsBefore);

  phase = "Board card -> Session -> browser Back";
  await page.click(`.session-board-card[data-session-id="${id(2)}"] .session-board-card-open`); await waitSession(2);
  assert.equal(await page.evaluate(() => history.length), historyBefore + 1);
  await back(); await waitBoard(); await expectScroll(positions);
  assert.equal(page.url(), sourceUrl); assert.equal(await page.evaluate(() => window.__navigationProbe), "same-document");
  assert.equal(await page.$eval('[aria-label="Search sessions"]', (el) => el.value), "project");
  assert.equal(new URL(page.url()).searchParams.get('tags'), tag);
  const opensAfterFirst = opens.length;

  phase = "Forward restores the session without another history entry";
  await forward(); await waitSession(2); assert.equal(opens.length, opensAfterFirst);
  assert.equal(await page.evaluate(() => history.length), historyBefore + 1);
  phase = "session-to-session Back and Forward";
  await page.click(`.native-session-row[data-session-id="${id(3)}"] .native-session-row-open`); await waitSession(3);
  await back(); await waitSession(2); await forward(); await waitSession(3);
  await back(); await waitSession(2); await back(); await waitBoard(); await expectScroll(positions);

  phase = "Board button also retains the last scroll position";
  await page.click(`.session-board-card[data-session-id="${id(2)}"] .session-board-card-open`); await waitSession(2);
  await page.click('[aria-label="Board"]'); await waitBoard(); await expectScroll(positions);
  phase = "reload Board preserves view, search, filters and column positions without hidden CLI startup";
  const countBeforeReload = opens.length;
  await page.reload({ waitUntil: 'networkidle0' }); await waitBoard(); await expectScroll(positions);
  assert.equal(view(), 'board'); assert.equal(opens.length, countBeforeReload);
  assert.equal(await page.$eval('[aria-label="Search sessions"]', (el) => el.value), 'project');
  await back(); await waitSession(2); await forward(); await waitBoard(); await expectScroll(positions);

  phase = "Graph group and node navigation";
  await page.setViewport({ width: 1680, height: 1050 }); await page.click('[aria-label="Graph"]'); await page.waitForSelector('.graph-stack-summary');
  await page.waitForFunction((value) => document.querySelector('[aria-label="Stack"]')?.value === value, {}, stackA);
  await page.select('[aria-label="Stack"]', stackB); await back();
  await page.waitForFunction((value) => document.querySelector('[aria-label="Stack"]')?.value === value, {}, stackA);
  await page.click(`.graph-node[data-graph-node="${id(2)}"] .graph-node-open`); await waitSession(2);
  const graphOpenCount = opens.length; await back(); await page.waitForSelector('.graph-stack-summary');
  assert.equal(view(), 'graph'); assert.equal(new URL(page.url()).searchParams.get('stack'), stackA); assert.equal(opens.length, graphOpenCount);

  phase = "settings and backend traversal preserve the Graph selection";
  await page.evaluate(() => [...document.querySelectorAll('.brand-actions button')].find((el) => el.textContent === 'Settings').click());
  await page.waitForFunction(() => new URL(location.href).searchParams.get('view') === 'settings'); await back(); await page.waitForSelector('.graph-stack-summary');
  await selectAgent(page, 'claude'); await page.waitForFunction(() => new URL(location.href).searchParams.get('backend') === 'claude');
  await back(); await page.waitForSelector('.graph-stack-summary');
  await page.waitForFunction((value) => document.querySelector('[aria-label="Stack"]')?.value === value, {}, stackA);
  assert.equal(await page.$eval('[aria-label="Agent"]', (el) => el.value), 'codex'); assert.equal(new URL(page.url()).searchParams.get('tags'), tag);

  phase = "Back while a session-open request is pending";
  await page.setRequestInterception(true); let release, requested;
  const gate = new Promise((resolve) => { release = resolve; }); const started = new Promise((resolve) => { requested = resolve; }); let delayNext = true;
  const intercept = async (request) => {
    if (delayNext && request.method() === 'POST' && request.url().includes('/api/native-sessions/open') && JSON.parse(request.postData()).sessionId === id(4)) {
      delayNext = false; requested(); await gate;
    }
    await request.continue();
  };
  page.on('request', intercept);
  await page.click(`.native-session-row[data-session-id="${id(4)}"] .native-session-row-open`); await started;
  await back(); await page.waitForSelector('.graph-stack-summary');
  const response = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().includes('/api/native-sessions/open'));
  release(); await response; await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(view(), 'graph'); assert.equal((await events()).some((entry) => entry.kind === 'tty.start' && entry.id === id(4)), false);
  page.off('request', intercept); await page.setRequestInterception(false); await forward(); await waitSession(4);
  assert.equal((await events()).filter((entry) => entry.kind === 'tty.start' && entry.id === id(4)).length, 1);
  assert.deepEqual(await api('/api/session-board?backendId=codex'), boardBefore);
  assert.deepEqual(await api('/api/session-graph?backendId=codex'), graph);
  assert.equal(await readFile(statePath, 'utf8'), nativeBefore); assert.deepEqual(errors, []);
  console.log('Navigation browser regression passed: native Back/Forward, Board column scroll and search/tag restoration, reload without eager CLI, session history, Board toggle, Graph groups/nodes, settings/backend traversal, pending-request cancellation and preserved native/Board/Graph data.');
} catch (error) {
  console.error(`Navigation check failed during: ${phase}`);
  console.error('route', await page.evaluate(() => ({view:new URL(location.href).searchParams.get('view'),session:new URL(location.href).searchParams.get('session'),state:history.state})));
  throw error;
} finally { await browser.close(); }
