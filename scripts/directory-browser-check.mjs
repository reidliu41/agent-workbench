// Run through native-smoke.mjs. All folders and creation requests are fictional.
import assert from "node:assert/strict";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, project, statePath } = JSON.parse(process.argv[2]);
const home = join(dirname(project), "folder-picker-home");
for (const directory of [home, join(home, "Workspace"), ...["alpha/child", "alphabet", "alpine/leaf", "alpha space", "beta/fresh", ".alpha-hidden", "delayed/obsolete", "latest/current", "测试目录/说明"].map((name) => join(project, name))]) await mkdir(directory, { recursive: true });
const directoryData = (path) => fetch(`${base}/api/filesystem/directories?path=${encodeURIComponent(path)}&token=${token}`).then((r) => r.text());
const homeData = await directoryData(home), delayedData = await directoryData(join(project, "delayed"));
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1500, height: 950 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], requests = [], creations = [], timers = new Set();
const events = async () => (await readFile(`${statePath}.log`, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const starts = (await events()).filter((item) => item.kind === "tty.start").length;
const native = await readFile(statePath, "utf8");
const input = '[aria-label="Folder path"]', dialog = '.new-native-session-dialog', folders = '.new-session-folder-list';
let phase = "initial Home", delayNext = false, denyNext = false;
await page.setRequestInterception(true);
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  const url = new URL(request.url());
  if (request.method() === "POST" && url.pathname === "/api/native-sessions/open") {
    const body = JSON.parse(request.postData());
    if (!body.cwd) { void request.continue(); return; }
    creations.push(body);
    void request.respond({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Fictional create prevented by browser test." }) }); return;
  }
  if (url.pathname !== "/api/filesystem/directories") { void request.continue(); return; }
  const path = url.searchParams.get("path"); requests.push(path);
  if (!path) { void request.respond({ status: 200, contentType: "application/json", body: homeData }); return; }
  if (delayNext && path === join(project, "delayed")) {
    delayNext = false;
    const timer = setTimeout(() => { timers.delete(timer); void request.respond({ status: 200, contentType: "application/json", body: delayedData }).catch(() => undefined); }, 500);
    timers.add(timer); return;
  }
  if (denyNext && path === join(project, "denied")) {
    denyNext = false; void request.respond({ status: 403, contentType: "application/json", body: '{"error":"Fictional folder access denied."}' }); return;
  }
  void request.continue();
});
async function fill(value) {
  await page.$eval(input, (element, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}
async function names(expected) {
  await page.waitForFunction((expected) => {
    const list = document.querySelector('.new-session-folder-list');
    return list?.getAttribute('aria-busy') === 'false' && JSON.stringify([...list.querySelectorAll('button strong')].map((node) => node.textContent).sort()) === JSON.stringify([...expected].sort());
  }, {}, expected);
}
const createDisabled = () => page.$eval(`${dialog} footer button:last-child`, (element) => element.disabled);
const pathValue = () => page.$eval(input, (element) => element.value);
async function button(label) {
  await page.evaluate((label) => [...document.querySelectorAll('.new-native-session-dialog button')].find((element) => element.textContent.trim() === label)?.click(), label);
}
async function open() {
  await page.click('[aria-label="New session"]');
  await page.waitForFunction(() => document.querySelector('[aria-label="Folder path"]')?.disabled === false);
  assert.equal(await pathValue(), home); await names(["Workspace"]);
}
try {
  await page.goto(`${base}/?token=${token}&backend=codex&session=00000000-0000-4000-8000-000000000002`, { waitUntil: "networkidle0" });
  await page.waitForSelector('[aria-label="New session"]'); await open();
  assert.equal(requests.at(-1), null, "opening the picker must request Home rather than the highlighted session's project");

  phase = "automatic browsing without Go";
  await fill(project + "/"); await names(["alpha", "alphabet", "alpine", "alpha space", "beta", "delayed", "latest", "测试目录"]);
  assert.equal(await createDisabled(), false);
  const parentReads = requests.filter((path) => path === project).length;
  phase = "immediate cached prefix filtering";
  await fill(project + "/al"); await names(["alpha", "alphabet", "alpine", "alpha space"]);
  assert.equal(await createDisabled(), true);
  await page.focus(input); await page.keyboard.type("ph"); await names(["alpha", "alphabet", "alpha space"]);
  await page.keyboard.type("a"); await names(["alpha"]);
  assert.equal(await pathValue(), join(project, "alpha")); assert.equal(await createDisabled(), false);
  assert.equal(requests.filter((path) => path === project).length, parentReads, "typing a prefix in the same directory must not issue requests per character");
  assert.equal(await page.$eval(input, (element) => element.selectionStart), join(project, "alpha").length);
  assert.equal(await page.$eval(`${folders} mark`, (element) => element.textContent), "alpha");
  await button("Create session");
  await page.waitForFunction(() => document.querySelector('.new-native-session-dialog [role="alert"]'));
  assert.deepEqual(creations, [{ backendId: "codex", cwd: join(project, "alpha"), launch: { network: "auto" }, saveDefault: false }]);

  phase = "trailing separator, Up and relative paths";
  await fill(join(project, "alpha") + "/"); await names(["child"]);
  await button("↑ Up"); await page.waitForFunction((value) => document.querySelector('[aria-label="Folder path"]')?.value === value, {}, project);
  await fill("alpha/ch"); await names(["child"]); assert.equal(await createDisabled(), true);
  await fill("alpha/child"); await names(["child"]); assert.equal(await createDisabled(), false);
  assert.equal(await page.$eval(`${dialog} footer small`, (element) => element.textContent), join(project, "alpha/child"));
  await fill(project + "/al"); await names(["alpha", "alphabet", "alpine", "alpha space"]);
  await button("Go"); assert.ok((await page.$eval(`${dialog} [role="alert"]`, (element) => element.textContent)).includes("keep typing"));
  await fill(project + "/alpha s"); await names(["alpha space"]); await page.focus(input); await page.keyboard.press("Enter");
  await page.waitForFunction((value) => document.querySelector('[aria-label="Folder path"]')?.value === value, {}, join(project, "alpha space"));
  await names([]); assert.equal(await createDisabled(), false);

  phase = "new folders, hidden folders, empty input and Home shorthand";
  const missing = join(project, "missing");
  await fill(missing); await names([]); assert.equal(await createDisabled(), false);
  assert.match(await page.$eval(folders, element => element.textContent), /will be created/);
  assert.equal(await page.$eval(`${dialog} footer small`, element => element.title), missing);
  assert.equal(await page.$eval('.new-session-favorites header button', element => element.disabled), true);
  await button("Go"); await names([]);
  await assert.rejects(stat(missing), { code: "ENOENT" });
  await button("Create session");
  await page.waitForFunction(() => document.querySelector('.new-native-session-dialog [role="alert"]'));
  assert.equal(creations.at(-1).cwd, missing);
  assert.equal(creations.at(-1).createCwd, true);
  const reads = requests.length;
  await fill(missing + "/nested"); await names([]); assert.equal(await createDisabled(), false);
  assert.equal(requests.length, reads, "filtering within a missing parent should also use the cache");
  await fill(missing + "/nested/"); await names([]); assert.equal(await createDisabled(), false);
  await button("Cancel"); await page.waitForSelector(dialog, { hidden: true });
  await assert.rejects(stat(missing), { code: "ENOENT" });
  await open();
  await fill(project + "/al/"); await names([]); assert.equal(await createDisabled(), false);
  assert.equal(await page.$eval(`${dialog} footer small`, element => element.title), join(project, "al"));
  await fill(project + "/.alpha-hidden"); await names([]); assert.equal(await createDisabled(), true);
  await fill(project + "/."); await names([]); await page.click(`${dialog} input[type="checkbox"]`); await names([".alpha-hidden"]);
  await page.click(`${dialog} input[type="checkbox"]`); await names([]);
  await fill(""); await names(["Workspace"]); assert.equal(await createDisabled(), true);
  await fill("~/Wor"); await names(["Workspace"]); await button("Go");
  await page.waitForFunction((value) => document.querySelector('[aria-label="Folder path"]')?.value === value, {}, join(home, "Workspace"));
  await button("Home"); await page.waitForFunction((value) => document.querySelector('[aria-label="Folder path"]')?.value === value, {}, home);

  phase = "late responses cannot replace a newer path";
  delayNext = true; await fill(join(project, "delayed") + "/");
  while (!requests.includes(join(project, "delayed"))) await new Promise((done) => setTimeout(done, 20));
  const latest = join(project, "latest") + "/"; await fill(latest); await names(["current"]);
  await new Promise((done) => setTimeout(done, 600)); assert.equal(await pathValue(), latest); await names(["current"]);
  phase = "permission error and recovery";
  denyNext = true; await fill(join(project, "denied") + "/");
  await page.waitForFunction(() => document.querySelector('.new-native-session-dialog [role="alert"]')?.textContent.includes('denied'));
  assert.equal(await createDisabled(), true);
  await fill(join(project, "alpha")); await names(["alpha"]); assert.equal(await createDisabled(), false);

  phase = "composition does not browse or close prematurely";
  const composed = join(project, "测试目录") + "/", count = requests.length;
  await page.$eval(input, (element, value) => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText', data: '测试目录' }));
    element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', isComposing: true }));
  }, composed);
  await new Promise((done) => setTimeout(done, 250)); assert.equal(requests.length, count); assert.ok(await page.$(dialog));
  await page.$eval(input, (element) => element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '测试目录' })));
  await names(["说明"]); assert.equal(await pathValue(), composed);

  phase = "close pending work and reopen at Home";
  delayNext = true; await fill(join(project, "delayed") + "/"); await page.click(`${dialog} [aria-label="Close"]`);
  await page.waitForSelector(dialog, { hidden: true }); await open();
  await new Promise((done) => setTimeout(done, 600)); assert.equal(await pathValue(), home);
  await page.screenshot({ path: "/tmp/aw-directory-search.png" });
  await page.click(`${dialog} [aria-label="Close"]`);
  assert.deepEqual(errors, []);
  assert.equal((await events()).filter((item) => item.kind === "tty.start").length, starts);
  assert.equal(await readFile(statePath, "utf8"), native);
  console.log("Directory browser passed: live prefix/exact matching without Go, cached typing, correct creation cwd, relative/space/Unicode paths, separators, Home/Up, hidden folders, empty/no-match states, composition, failure recovery, stale-response protection and no CLI startup.");
} catch (error) {
  await page.screenshot({ path: "/tmp/aw-directory-search-failure.png" }).catch(() => undefined);
  throw new Error(`Directory browser phase: ${phase}`, { cause: error });
} finally {
  for (const timer of timers) clearTimeout(timer);
  await browser.close();
}
