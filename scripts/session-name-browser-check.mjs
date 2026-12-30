// Run through native-smoke.mjs or claude-smoke.mjs; all sessions use temporary mock CLIs.
import { selectWorkspaceView } from "./workspace-views.mjs";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, project, statePath, home } = JSON.parse(process.argv[2]);
const backend = statePath ? "codex" : "claude";
const api = async (path) => {
  const response = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}token=${token}`);
  assert.equal(response.status, 200); return response.json();
};
const catalog = () => api(`/api/native-sessions?backendId=${backend}&refresh=1`);
const original = (await catalog()).sessions;
const nativeBefore = statePath ? JSON.parse(await readFile(statePath, "utf8")).threads : undefined;
async function transcripts(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await transcripts(path));
    else if (entry.name.endsWith(".jsonl")) files.push([path, await readFile(path, "utf8")]);
  }
  return files;
}
const nativeFiles = home ? await transcripts(join(home, "projects")) : [];
const directoryData = await api(`/api/filesystem/directories?path=${encodeURIComponent(project)}`);
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1500, height: 950 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const dialog = ".new-native-session-dialog", nameInput = '[aria-label="Session name"]';
const errors = [], creations = [], renames = [], directoryReads = [];
let phase = "discovery", failCreation = false, failName = false;
page.on("pageerror", (error) => errors.push(error.message));
await page.setRequestInterception(true);
page.on("request", (request) => {
  const url = new URL(request.url());
  if (url.pathname === "/api/filesystem/directories") {
    directoryReads.push(request.url());
    if (!url.searchParams.has("path")) {
      void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(directoryData) }); return;
    }
  }
  if (request.method() === "POST" && url.pathname === "/api/native-sessions/open") {
    const body = JSON.parse(request.postData());
    if (body.cwd) {
      creations.push(body);
      if (failCreation) {
        failCreation = false;
        void request.respond({ status: 503, contentType: "application/json", body: '{"error":"Fictional creation failure."}' }); return;
      }
    }
  }
  if (request.method() === "PATCH" && url.pathname === "/api/native-sessions/customization") {
    renames.push(JSON.parse(request.postData()));
    if (failName) {
      failName = false;
      void request.respond({ status: 503, contentType: "application/json", body: '{"error":"Fictional name save failure."}' }); return;
    }
  }
  void request.continue();
});
const value = (selector) => page.$eval(selector, (element) => element.value);
async function fill(selector, text) {
  await page.$eval(selector, (element, text) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, text);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, text);
}
async function click(selector, text) {
  await page.$$eval(selector, (buttons, text) => buttons.find((button) => button.textContent.trim() === text)?.click(), text);
}
async function open() {
  await page.click('[aria-label="New session"]');
  await page.waitForFunction(() => document.querySelector('[aria-label="Folder path"]')?.disabled === false);
  assert.equal(await value('[aria-label="Folder path"]'), project);
  assert.equal(await value(nameInput), "New session");
  assert.equal(await page.$eval(nameInput, (element) => element.maxLength), 200);
}
async function title(id, text) {
  await page.waitForFunction(({ id, text }) => document.querySelector('.native-session-heading code')?.textContent === id &&
    document.querySelector('.native-session-heading h2')?.textContent === text &&
    document.querySelector(`.native-session-row[data-session-id="${id}"] strong`)?.textContent === text, {}, { id, text });
}
async function create(text) {
  const response = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/native-sessions/open" &&
    response.request().method() === "POST" && JSON.parse(response.request().postData()).cwd && response.status() === 200);
  // Two clicks in one task must still create only one native session.
  await page.$eval(`${dialog} footer button:last-child`, (button) => { button.click(); button.click(); });
  const task = await (await response).json();
  await page.waitForSelector(dialog, { hidden: true });
  await title(task.agentSessionId ?? task.id, text ?? task.title);
  return task;
}
async function rename(id, text) {
  await page.click(`.native-session-row[data-session-id="${id}"] .session-actions-button`);
  await click('.session-actions-menu button', "Rename");
  await page.waitForSelector('.session-action-dialog input');
  await fill('.session-action-dialog input', text);
  await click('.session-action-dialog footer button', "Save");
  await page.waitForSelector('.session-action-dialog', { hidden: true }); await title(id, text);
}
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}`, { waitUntil: "networkidle0" });
  for (const session of original) {
    const shown = await page.$eval(`.native-session-row[data-session-id="${session.id}"] strong`, (element) => element.textContent);
    assert.equal(shown, session.displayName, "native discovery must keep the existing title");
  }
  assert.equal(creations.length, 0); assert.equal(renames.length, 0);
  await open(); const reads = directoryReads.length;
  await fill(nameInput, "  Sample task  ");
  assert.equal(directoryReads.length, reads, "editing a name must not browse directories");
  phase = "creation failure preserves editable name";
  failCreation = true; await click(`${dialog} footer button`, "Create session");
  await page.waitForFunction(() => document.querySelector('.new-native-session-dialog [role="alert"]')?.textContent.includes('creation failure'));
  assert.equal(await value(nameInput), "  Sample task  "); assert.equal(renames.length, 0);
  phase = "named creation and duplicate click protection";
  const named = await create("Sample task"), namedId = named.agentSessionId ?? named.id;
  assert.equal(creations.length, 2); assert.equal(renames.length, 1);
  assert.deepEqual(renames[0], { backendId: backend, sessionId: namedId, name: "Sample task" });
  let saved = (await catalog()).sessions.find((session) => session.id === namedId);
  assert.equal(saved.customization.name, "Sample task"); assert.notEqual(saved.originalDisplayName, "Sample task");
  await page.reload({ waitUntil: "networkidle0" }); await title(namedId, "Sample task");
  await selectWorkspaceView(page, "Board");
  await page.waitForFunction((id) => document.querySelector(`.session-board-card[data-session-id="${id}"] strong`)?.textContent === "Sample task", {}, namedId);
  await page.click(`.session-board-card[data-session-id="${namedId}"] .session-board-card-open`); await title(namedId, "Sample task");
  phase = "inline rename keeps the draft after a failed save and retries on blur";
  const row = `.native-session-row[data-session-id="${namedId}"]`;
  const input = row + ' input[aria-label="Rename session"]';
  await page.click(row + " strong", { count: 2 });
  await page.waitForSelector(input);
  assert.equal(await page.$eval(input, el => el.value.slice(el.selectionStart, el.selectionEnd)), "Sample task");
  await fill(input, "Quick rename"); failName = true;
  await page.keyboard.press("Enter");
  await page.waitForSelector(row + ' [role="alert"]');
  assert.equal(await value(input), "Quick rename");
  await page.focus(input);
  await page.click('.session-search');
  await title(namedId, "Quick rename");
  assert.equal(renames.length, 3);
  phase = "menu rename";
  await rename(namedId, "Updated sample task"); await page.reload({ waitUntil: "networkidle0" }); await title(namedId, "Updated sample task");

  phase = "default and blank keep native naming";
  let patches = renames.length;
  await open(); await create(); assert.equal(renames.length, patches);
  await open(); await fill(nameInput, "   "); await create(); assert.equal(renames.length, patches);
  phase = "failed name save keeps one created session and allows Rename";
  await open(); await fill(nameInput, "Unsaved sample task"); failName = true;
  const failed = await create(); const failedId = failed.agentSessionId ?? failed.id;
  await page.waitForFunction(() => [...document.querySelectorAll('[role="alert"], .error')].some((node) => node.textContent.includes('Session created, but its name could not be saved')));
  await rename(failedId, "Recovered sample task"); await page.reload({ waitUntil: "networkidle0" }); await title(failedId, "Recovered sample task");
  assert.equal(creations.length, 5, "one failed request and four created sessions; never duplicate after name-save failure");
  const final = (await catalog()).sessions;
  assert.equal(final.length, original.length + 4);
  for (const session of original) assert.deepEqual(final.find((item) => item.id === session.id), session, "existing native sessions must remain unchanged");
  if (nativeBefore) {
    const after = JSON.parse(await readFile(statePath, "utf8")).threads;
    for (const thread of nativeBefore) assert.deepEqual(after.find((item) => item.id === thread.id), thread);
  }
  for (const [path, contents] of nativeFiles) assert.equal(await readFile(path, "utf8"), contents, "original native transcript was changed");
  await open(); await page.screenshot({ path: `/tmp/aw-new-session-name-${backend}.png` });
  await page.click(`${dialog} [aria-label="Close"]`); assert.equal(creations.length, 5);
  assert.deepEqual(errors, []);
  console.log(`${backend} session names passed: native discovery unchanged, editable default, trimmed private aliases, duplicate protection, creation retry, reload/Board/Rename persistence, blank fallback and partial-failure recovery.`);
} catch (error) {
  await page.screenshot({ path: `/tmp/aw-session-name-failure-${backend}.png` }).catch(() => undefined);
  throw new Error(`Session name browser phase: ${backend} ${phase}`, { cause: error });
} finally { await browser.close(); }
