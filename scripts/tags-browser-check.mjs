// Run through native-smoke.mjs with AGENT_WORKBENCH_BROWSER_CHECK pointing here.
// Optional: AGENT_WORKBENCH_PUPPETEER_MODULE and AGENT_WORKBENCH_CHROME_PATH.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, storePath } = JSON.parse(process.argv[2]);
const browser = await puppeteer.launch({
  executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH,
  headless: true, defaultViewport: { width: 1680, height: 1050 },
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const page = await browser.newPage();
page.setDefaultTimeout(10000);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n) => `.native-session-row[data-session-id="${id(n)}"]`;
const card = (n) => `.session-board-card[data-session-id="${id(n)}"]`;
const errors = [], opens = [];
let phase = "load";
let failAssignment = false;
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  if (request.method() === "POST" && request.url().includes("/api/native-sessions/open")) opens.push(request.url());
});
const graph = async () => (await fetch(`${base}/api/session-graph?backendId=codex&token=${token}`)).json();
const starts = async () => (await readFile(`${statePath}.log`, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse).filter((entry) => entry.kind === "tty.start").length;
async function clickText(selector, text) {
  await page.waitForFunction(({ selector, text }) => [...document.querySelectorAll(selector)].some((button) => button.textContent === text && !button.disabled), {}, { selector, text });
  await page.evaluate(({ selector, text }) => [...document.querySelectorAll(selector)].find((button) => button.textContent === text).click(), { selector, text });
}
async function edit(n, location = row) {
  await page.click(`${location(n)} .session-actions-button`);
  await page.waitForSelector(".session-actions-menu");
  await clickText(".session-actions-menu button", "Edit tags…");
  await page.waitForSelector(".tag-create-form input:not([type='color']):enabled");
}
async function save() { await clickText(".tag-editor-body footer button", "Save tags"); await page.waitForSelector(".tag-editor-body", { hidden: true }); }
async function replace(selector, text) {
  await page.click(selector); await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control"); await page.keyboard.type(text);
}
async function choose(name) {
  await page.evaluate((name) => [...document.querySelectorAll(".tag-editor-entry > label")].find((label) => label.textContent === name).querySelector("input").click(), name);
}
async function badge(selector, name, present = true) {
  await page.waitForFunction(({ selector, name, present }) => [...document.querySelectorAll(`${selector} .session-tag-badge`)].some((tag) => tag.textContent === name) === present, {}, { selector, name, present });
}
try {
  const baseline = await starts();
  await page.goto(`${base}/?token=${token}&backend=codex&view=board`, { waitUntil: "networkidle0" });
  await page.waitForSelector(card(2));
  assert.equal((await graph()).tags.length, 0);

  phase = "type a new tag and save directly from the sidebar";
  await edit(2); await page.type(".tag-create-form input:not([type='color'])", "Message queue"); await save();
  let state = await graph();
  assert.equal(state.tags.length, 1, "Save tags must not discard a typed new tag");
  const queue = state.tags[0].id;
  assert.deepEqual(state.sessionTags[id(2)], [queue]);
  await badge(row(2), "Message queue"); await badge(card(2), "Message queue");

  phase = "select the saved tag in a different session";
  await edit(3, card); await choose("Message queue");
  await page.waitForSelector('[aria-label="Remove tag Message queue"]'); await save();
  assert.deepEqual((await graph()).sessionTags[id(3)], [queue]);
  await badge(row(3), "Message queue"); await badge(card(3), "Message queue");

  phase = "create with the separate button and preview the selection";
  await edit(2); await page.type(".tag-create-form input:not([type='color'])", "gRPC");
  await clickText(".tag-create-form button", "+ Create tag");
  await page.waitForSelector('[aria-label="Remove tag gRPC"]');
  assert.equal(await page.$eval(".tag-editor-selected > small", (el) => el.textContent), "2 selected");
  await save(); state = await graph(); const grpc = state.tags.find((tag) => tag.name === "gRPC").id;
  assert.deepEqual(new Set(state.sessionTags[id(2)]), new Set([queue, grpc]));
  await badge(row(2), "gRPC");

  phase = "rename and recolor with the primary save action";
  await edit(3, card); await page.click('[aria-label="Edit tag Message queue"]');
  await replace('[aria-label="Tag name"]', "Queue");
  await page.$eval('[aria-label="Tag color"]', (input) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "#5599bb");
    input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await save(); assert.deepEqual((await graph()).tags.find((tag) => tag.id === queue), { id: queue, name: "Queue", color: "#5599bb" });
  for (const n of [2, 3]) { await badge(row(n), "Queue"); await badge(card(n), "Queue"); await badge(row(n), "Message queue", false); }

  phase = "remove a tag from one session without deleting the shared tag";
  await edit(2); await page.click('[aria-label="Remove tag Queue"]'); await save();
  state = await graph(); assert.deepEqual(state.sessionTags[id(2)], [grpc]); assert.deepEqual(state.sessionTags[id(3)], [queue]);
  await badge(row(2), "Queue", false); await badge(row(3), "Queue"); assert.equal(state.tags.length, 2);

  phase = "reuse an existing tag by name instead of creating a duplicate";
  await edit(2); await page.type(".tag-create-form input:not([type='color'])", "queue"); await save();
  state = await graph(); assert.equal(state.tags.length, 2); assert.ok(state.sessionTags[id(2)].includes(queue)); await badge(row(2), "Queue");

  phase = "uncheck and cancel selections";
  await edit(3); await choose("Queue"); await save(); assert.deepEqual((await graph()).sessionTags[id(3)], []);
  await badge(row(3), "Queue", false); await edit(3); await choose("Queue");
  await clickText(".tag-editor-body footer button", "Cancel"); await page.waitForSelector(".tag-editor-body", { hidden: true });
  assert.deepEqual((await graph()).sessionTags[id(3)], []);

  phase = "show a failed assignment and preserve the selection for retry";
  await page.setRequestInterception(true);
  page.on("request", async (request) => {
    if (failAssignment && request.method() === "PATCH" && request.url().includes("/api/session-graph") && JSON.parse(request.postData()).operation.type === "tags.assign") {
      failAssignment = false;
      await request.respond({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Assignment failed; retry" }) });
    } else await request.continue();
  });
  await edit(3); await page.type(".tag-create-form input:not([type='color'])", "Retry tag"); failAssignment = true;
  await clickText(".tag-editor-body footer button", "Save tags"); await page.waitForSelector('.tag-editor-body [role="alert"]');
  assert.match(await page.$eval('.tag-editor-body [role="alert"]', (el) => el.textContent), /Assignment failed/);
  await page.waitForSelector('[aria-label="Remove tag Retry tag"]');
  assert.deepEqual((await graph()).sessionTags[id(3)], []); await save(); await badge(row(3), "Retry tag");

  phase = "reload, filter and manage the shared library";
  await page.reload({ waitUntil: "networkidle0" }); await badge(row(2), "Queue"); await badge(card(3), "Retry tag");
  await page.click('[aria-label="Filter tags"]'); await page.waitForSelector(".tag-filter-panel");
  await page.evaluate(() => [...document.querySelectorAll(".tag-filter-list label")].find((label) => label.textContent === "Queue").querySelector("input").click());
  await page.keyboard.press("Escape"); await page.waitForFunction(() => document.querySelectorAll(".session-board-card").length === 1);
  assert.ok(await page.$(card(2))); await page.click('[aria-label="Filter tags"]');
  await clickText(".tag-filter-panel button", "Manage tags"); await page.waitForSelector(".tag-editor-body");
  await page.type(".tag-create-form input:not([type='color'])", "Library tag"); await clickText(".tag-editor-body footer button", "Done");
  await page.waitForSelector(".tag-editor-body", { hidden: true }); assert.ok((await graph()).tags.some((tag) => tag.name === "Library tag"));

  phase = "delete a shared tag and remove it from sessions and the active filter";
  await edit(2); await page.click('[aria-label="Edit tag Queue"]'); await clickText(".tag-inline-editor button", "Delete");
  await clickText(".tag-delete-confirm button", "Delete tag"); await page.waitForFunction(() => !document.querySelector('[aria-label="Edit tag Queue"]'));
  await save(); state = await graph(); assert.ok(!state.tags.some((tag) => tag.id === queue));
  assert.ok(Object.values(state.sessionTags).every((ids) => !ids.includes(queue)));
  await badge(row(2), "Queue", false); await page.waitForFunction(() => document.querySelectorAll(".session-board-card").length === 6);
  const persisted = JSON.parse(await readFile(storePath, "utf8")).sessionGraphs.codex;
  assert.deepEqual(persisted.tags, state.tags); assert.deepEqual(persisted.sessionTags, state.sessionTags);
  assert.equal(opens.length, 0); assert.equal(await starts(), baseline); assert.deepEqual(errors, []);
  console.log("Tag browser regression passed: direct Save, sidebar/Board visibility, cross-session reuse, create/preview, rename/color, remove/uncheck/cancel, duplicate reuse, failure/retry, refresh, filtering, library Save, global deletion and private persistence; zero CLI startup.");
} catch (error) {
  console.error(`Tag browser check failed during: ${phase}`);
  throw error;
} finally { await browser.close(); }
