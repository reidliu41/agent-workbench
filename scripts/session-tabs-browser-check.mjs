// Run with AGENT_WORKBENCH_BROWSER_CHECK via native-smoke.mjs (isolated sessions).
import { selectWorkspaceView } from "./workspace-views.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, project } = JSON.parse(process.argv[2]);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
async function api(path, body) {
  const response = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}token=${token}`, {
    method: body ? "PATCH" : "GET", headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, 200, await response.clone().text()); return response.json();
}
const graph = () => api("/api/session-graph?backendId=codex");
let organization = await graph();
async function change(operation) { organization = await api("/api/session-graph", { backendId: "codex", revision: organization.revision, operation }); }
await change({ type: "stack.create", name: "Tab navigation", sessionIds: [id(2), id(3), id(4)] });
const stack = organization.stacks[0].id;
await change({ type: "tag.create", name: "Visible sessions", color: "#9dbd84" });
const tag = organization.tags[0].id;
await change({ type: "tags.assign", sessionIds: [id(2), id(3), id(4), id(5)], tagIds: [tag] });
const boardBefore = await api("/api/session-board?backendId=codex");
const nativeBefore = await readFile(statePath, "utf8");
const events = async () => (await readFile(`${statePath}.log`, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const startsBefore = (await events()).filter((entry) => entry.kind === "tty.start").length;
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1680, height: 1050 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(12000);
const errors = [], parentOpens = [];
const ticketTargets = new Set();
let authenticated = 0;
page.on("request", request => {
  const url = new URL(request.url());
  if (url.origin !== base) return;
  if (request.headers().referer?.includes(token)) errors.push("Token in referrer");
  if (!url.pathname.startsWith("/api/") || url.pathname === "/api/health") return;
  if (url.searchParams.has("token")) errors.push("Token in API URL");
  if (request.headers().authorization !== "Bearer " + token) errors.push("Missing API bearer");
  else authenticated++;
  if (url.pathname === "/api/ws-ticket") ticketTargets.add(JSON.parse(request.postData()).target);
});
const network = await page.createCDPSession();
await network.send("Network.enable");
network.on("Network.webSocketCreated", ({ url }) => {
  if (url.includes(token) || new URL(url).searchParams.has("ticket")) errors.push("Credential in socket URL");
});
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/api/native-sessions/open")) parentOpens.push(request.postData()); });
let phase = "open source session";
async function waitSession(target, n) {
  await target.waitForFunction((session) => document.querySelector(".native-session-heading code")?.textContent === session, {}, id(n));
  await target.waitForFunction(() => document.querySelector(".native-agent-controls .terminal-status")?.textContent === "running");
  await target.waitForFunction((session) => document.querySelector(".native-session-row.selected")?.dataset.sessionId === session, {}, id(n));
}
async function openTab(selector, n, context = false, keyboard = false, reload = false) {
  await page.bringToFront();
  const sourceUrl = page.url(), sourceOpens = parentOpens.length;
  const sourceView = await page.$eval('.session-browser-header .view-trigger[data-active]', (el) => el.dataset.active);
  await page.click(context ? selector : `${selector} .session-actions-button`, context ? { button: "right" } : {});
  await page.waitForSelector('.session-actions-menu a[role="menuitem"]');
  const link = await page.$eval('.session-actions-menu a[role="menuitem"]', (el) => ({ href: el.href, target: el.target, rel: el.rel, text: el.textContent }));
  const url = new URL(link.href);
  assert.equal(url.origin, base); assert.equal(url.searchParams.get("backend"), "codex"); assert.equal(url.searchParams.get("session"), id(n));
  assert.equal(url.searchParams.has("token"), false); assert.equal(url.searchParams.has("view"), false);
  for (const key of ["stack", "tags", "returnView"]) assert.equal(url.searchParams.has(key), false);
  assert.equal(link.target, "_blank"); assert.ok(link.rel.split(" ").includes("noopener")); assert.equal(link.text, "Open in new tab");
  const created = browser.waitForTarget((target) => target.type() === "page" && target.url() === link.href, { timeout: 12000 });
  if (keyboard) {
    await page.keyboard.press("Home"); await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Pin");
    await page.keyboard.press("ArrowUp");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Open in new tab");
    await page.keyboard.press("Enter");
  } else await page.click('.session-actions-menu a[role="menuitem"]');
  const child = await (await created).page(); child.setDefaultTimeout(12000); child.on("pageerror", (error) => errors.push(error.message));
  await child.bringToFront(); await waitSession(child, n);
  assert.equal(await child.evaluate(() => window.opener === null), true);
  assert.equal(await child.$eval('[aria-label="Search sessions"]', (el) => el.value), "");
  assert.equal(new URL(child.url()).searchParams.has("tags"), false);
  if (reload) { await child.reload({ waitUntil: "networkidle0" }); await waitSession(child, n); }
  assert.equal(page.url(), sourceUrl); assert.equal(parentOpens.length, sourceOpens);
  assert.equal(await page.$eval('.session-browser-header .view-trigger[data-active]', (el) => el.dataset.active), sourceView);
  assert.equal(await page.$eval(".native-session-heading code", (el) => el.textContent), id(2));
  assert.equal(await page.$eval(".native-session-row.selected", (el) => el.dataset.sessionId), id(2));
  assert.equal(await page.$eval('[aria-label="Search sessions"]', (el) => el.value), "Saved Codex");
  await page.waitForSelector(".session-actions-menu", { hidden: true }); await child.close();
}
try {
  await page.goto(`${base}/?token=${token}&backend=codex&session=${id(2)}&stack=${stack}&tags=${tag}`, { waitUntil: "networkidle0" });
  assert.equal(new URL(page.url()).searchParams.has("token"), false);
  assert.ok(authenticated > 0 && ticketTargets.has("/ws") && ticketTargets.has("/ws?activity=1"));
  await waitSession(page, 2); await page.type('[aria-label="Search sessions"]', "Saved Codex");
  await selectWorkspaceView(page, "Board"); await page.waitForSelector(".session-board-card");
  phase = "sidebar three dots, same session and reload";
  await openTab(`.native-session-row[data-session-id="${id(2)}"]`, 2, false, false, true);
  assert.equal((await events()).filter((entry) => entry.kind === "tty.start").length, startsBefore, "opening an already attached session must reuse its CLI");
  phase = "sidebar right click with keyboard navigation";
  await openTab(`.native-session-row[data-session-id="${id(3)}"]`, 3, true, true);
  phase = "Board three dots";
  await openTab(`.session-board-card[data-session-id="${id(4)}"]`, 4);
  phase = "Board right click";
  await openTab(`.session-board-card[data-session-id="${id(5)}"]`, 5, true);
  await page.bringToFront(); await selectWorkspaceView(page, "Graph"); await page.waitForSelector(".graph-stack-summary");
  phase = "Graph three dots";
  await openTab(`.graph-node[data-graph-node="${id(2)}"]`, 2);
  phase = "Graph right click";
  await openTab(`.graph-node[data-graph-node="${id(3)}"]`, 3, true);
  assert.deepEqual(await graph(), organization); assert.deepEqual(await api("/api/session-board?backendId=codex"), boardBefore);
  assert.equal(await readFile(statePath, "utf8"), nativeBefore);
  const starts = (await events()).filter((entry) => entry.kind === "tty.start");
  assert.equal(starts.length, startsBefore + 3);
  for (const n of [2, 3, 4, 5]) { const matching = starts.filter((entry) => entry.id === id(n)); assert.equal(matching.length, 1); assert.equal(matching[0].cwd, project); }
  assert.deepEqual(errors, []);
  console.log("Session tab browser regression passed: all three views, right-click and three-dot menus, keyboard activation, exact session/backend/auth, automatic selected sidebar and terminal attach, reload, no opener, unchanged source tab/search/filter, one CLI per session and preserved native data.");
} catch (error) { console.error(`Session tab check failed during: ${phase}`); throw error; }
finally { await browser.close(); }
