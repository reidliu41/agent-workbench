// Use as AGENT_WORKBENCH_BROWSER_CHECK with native-smoke.mjs (temporary data only).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, storePath } = JSON.parse(process.argv[2]);
async function api(path, body, method = body ? "PATCH" : "GET") {
  const response = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}token=${token}`, {
    method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, 200, await response.clone().text()); return response.json();
}
const getGraph = () => api("/api/session-graph?backendId=codex");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let graph = await getGraph();
async function change(operation) { graph = await api("/api/session-graph", { backendId: "codex", revision: graph.revision, operation }); }
const nativeBefore = await readFile(statePath, "utf8");
const histories = await Promise.all(JSON.parse(nativeBefore).threads.map(async (thread) => [thread.path, await readFile(thread.path, "utf8")]));
const starts = async () => (await readFile(`${statePath}.log`, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse).filter((entry) => entry.kind === "tty.start").length;
const startsBefore = await starts();
await change({ type: "stack.create", name: "Remove this group", sessionIds: [id(2), id(3)] }); const first = graph.stacks.at(-1).id;
await change({ type: "stack.create", name: "Keep this group", sessionIds: [id(4), id(5)] }); const second = graph.stacks.at(-1).id;
await change({ type: "stack.create", name: "Empty group", sessionIds: [] }); const empty = graph.stacks.at(-1).id;
await change({ type: "dependency.add", source: id(3), target: id(4) });
await change({ type: "positions.update", positions: { [id(2)]: { x: 20, y: 30 }, [id(4)]: { x: 400, y: 100 } } });
await change({ type: "tag.create", name: "Shared tag", color: "#9dbd84" });
await change({ type: "tags.assign", sessionIds: [id(2), id(4)], tagIds: [graph.tags[0].id] });
await api("/api/session-board", { backendId: "codex", sessionId: id(2), column: "doing" });
const boardBefore = await api("/api/session-board?backendId=codex");
const tagsBefore = structuredClone({ tags: graph.tags, sessionTags: graph.sessionTags });
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1680, height: 1050 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], opens = []; let failDelete = false, phase = "load";
page.on("pageerror", (error) => errors.push(error.message));
await page.setRequestInterception(true);
page.on("request", async (request) => {
  if (request.method() === "POST" && request.url().includes("/api/native-sessions/open")) opens.push(request.url());
  if (failDelete && request.method() === "PATCH" && request.url().includes("/api/session-graph") && JSON.parse(request.postData()).operation.type === "stack.delete") {
    failDelete = false;
    await request.respond({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Delete failed; retry" }) });
  } else await request.continue();
});
async function click(selector, text) {
  await page.waitForFunction(({ selector, text }) => [...document.querySelectorAll(selector)].some((el) => el.textContent === text && !el.disabled), {}, { selector, text });
  await page.evaluate(({ selector, text }) => [...document.querySelectorAll(selector)].find((el) => el.textContent === text).click(), { selector, text });
}
try {
  await page.goto(`${base}/?token=${token}&backend=codex&view=graph&stack=${first}`, { waitUntil: "networkidle0" });
  phase = "cancel direct deletion";
  await click(".graph-stack-summary button", "Delete Stack"); await page.waitForSelector(".stack-delete-confirm");
  assert.match(await page.$eval(".stack-delete-confirm", (el) => el.textContent), /Remove this group/);
  assert.match(await page.$eval(".stack-delete-confirm", (el) => el.textContent), /2 sessions, conversation history, tags and Board positions are kept/);
  await click(".stack-delete-confirm button", "Keep Stack"); await page.waitForSelector(".stack-delete-confirm", { hidden: true });
  assert.deepEqual(await getGraph(), graph);

  phase = "failed deletion remains open and can be retried";
  await click(".graph-stack-summary button", "Delete Stack"); failDelete = true;
  await click(".stack-delete-confirm button", "Delete Stack"); await page.waitForSelector('.stack-delete-confirm [role="alert"]');
  assert.match(await page.$eval('.stack-delete-confirm [role="alert"]', (el) => el.textContent), /Delete failed/);
  assert.deepEqual(await getGraph(), graph);
  await click(".stack-delete-confirm button", "Delete Stack"); await page.waitForSelector(".stack-delete-confirm", { hidden: true });
  graph = await getGraph(); assert.ok(!graph.stacks.some((stack) => stack.id === first));
  assert.deepEqual(graph.dependencies, [{ source: id(4), target: id(5) }]);
  assert.deepEqual(graph.positions, { [id(4)]: { x: 400, y: 100 } });
  assert.deepEqual({ tags: graph.tags, sessionTags: graph.sessionTags }, tagsBefore);
  await page.waitForFunction((second) => document.querySelector('[aria-label="Stack"]')?.value === second, {}, second);
  assert.equal(new URL(page.url()).searchParams.get("stack"), second);
  await page.reload({ waitUntil: "networkidle0" });
  assert.equal(await page.$eval('[aria-label="Stack"]', (el) => el.value), second);
  assert.equal(await page.$(`[aria-label="Stack"] option[value="${first}"]`), null);

  phase = "delete from Edit Stack with a visible confirmation";
  await click(".graph-stack-summary button", "Edit Stack"); await page.waitForSelector(".stack-editor");
  await click(".stack-editor footer button", "Delete Stack"); await page.waitForSelector(".stack-delete-confirm");
  assert.equal(await page.$(".stack-session-picker"), null, "confirmation must not be below the long session picker");
  await click(".stack-delete-confirm button", "Keep Stack"); await page.waitForSelector(".stack-editor");
  assert.equal(await page.$eval('[name="stack-name"]', (el) => el.value), "Keep this group");
  await click(".stack-editor footer button", "Delete Stack"); await click(".stack-delete-confirm button", "Delete Stack");
  await page.waitForSelector(".graph-dialog", { hidden: true });
  await page.waitForFunction((empty) => document.querySelector('[aria-label="Stack"]')?.value === empty, {}, empty);

  phase = "delete the last, empty Stack";
  await click(".graph-stack-summary button", "Delete Stack");
  assert.match(await page.$eval(".stack-delete-confirm", (el) => el.textContent), /0 sessions/);
  await click(".stack-delete-confirm button", "Delete Stack"); await page.waitForSelector(".graph-first-use");
  await page.waitForFunction(() => !new URL(location.href).searchParams.has("stack"));
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForSelector(".graph-first-use");
  graph = await getGraph(); assert.deepEqual(graph.stacks, []); assert.deepEqual(graph.dependencies, []); assert.deepEqual(graph.positions, {});
  assert.deepEqual({ tags: graph.tags, sessionTags: graph.sessionTags }, tagsBefore);
  assert.deepEqual(await api("/api/session-board?backendId=codex"), boardBefore);
  assert.equal(await readFile(statePath, "utf8"), nativeBefore);
  for (const [path, content] of histories) assert.equal(await readFile(path, "utf8"), content);
  assert.equal((await api("/api/native-sessions?backendId=codex")).sessions.length, 6);
  assert.deepEqual(JSON.parse(await readFile(storePath, "utf8")).sessionGraphs.codex, graph);
  assert.equal(await starts(), startsBefore); assert.deepEqual(opens, []); assert.deepEqual(errors, []);
  console.log("Stack deletion browser regression passed: direct action, confirmation/cancel, failure/retry, Edit Stack action, remaining/last/empty Stack, refresh and URL cleanup, preserved native sessions/history/tags/Board positions, persisted cleanup and zero CLI startup.");
} catch (error) { console.error(`Stack deletion check failed during: ${phase}`); throw error; }
finally { await browser.close(); }
