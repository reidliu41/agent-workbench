// Real folder browsing; private browser preferences and all files use isolated fixtures.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || 'puppeteer-core');
const { base, token, project, statePath, logPath } = JSON.parse(process.argv[2]);
assert.ok(project.startsWith('/tmp/aw-'));
const backend = statePath ? 'codex' : 'claude';
const key = 'agent-workbench.favorite-folders.v1';
const paths = ['Sample one', 'Sample two', 'Sample three', 'Sample four', 'Sample long folder '.repeat(9).trimEnd(), '测试目录'].map((name) => join(project, name));
for (const path of paths) { await mkdir(path, { recursive: true }); await writeFile(join(path, 'preserve.txt'), 'Keep this fictional project file.'); }
const api = async (path) => { const response = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}token=${token}`); assert.equal(response.status, 200); return response.json(); };
const directory = (path) => api(`/api/filesystem/directories?path=${encodeURIComponent(path)}`);
const homeData = await directory(project), delayedData = await directory(paths[0]);
const events = async () => (await readFile(statePath ? `${statePath}.log` : logPath, 'utf8')).split('\n').filter(Boolean).map(JSON.parse);
const starts = async () => (await events()).filter((event) => event.kind === (statePath ? 'tty.start' : 'start')).length;
const startsBefore = await starts();
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1500, height: 950 }, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const dialog = '.new-native-session-dialog', input = '[aria-label="Folder path"]', add = '[aria-label="Add current folder to favorites"]';
const list = '.new-session-favorites-list', openButtons = '.new-session-favorite-open';
const reads = [], writes = [], creations = [], errors = [], timers = new Set(); let deny = false, delayed = false;
page.on('pageerror', (error) => errors.push(error.message));
await page.setRequestInterception(true);
page.on('request', (request) => {
  const url = new URL(request.url());
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) && url.pathname.startsWith('/api/')) writes.push(url.pathname);
  if (request.method() === 'POST' && url.pathname === '/api/native-sessions/open') {
    creations.push(JSON.parse(request.postData()));
    void request.respond({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Fictional create intercepted for verification.' }) }); return;
  }
  if (url.pathname === '/api/filesystem/directories') {
    const path = url.searchParams.get('path'); reads.push(path);
    if (!path) { void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(homeData) }); return; }
    if (deny && path === paths[0]) { deny = false; void request.respond({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Fictional favorite folder access denied.' }) }); return; }
    if (delayed && path === paths[0]) {
      delayed = false;
      const timer = setTimeout(() => { timers.delete(timer); void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(delayedData) }).catch(() => undefined); }, 500);
      timers.add(timer); return;
    }
  }
  void request.continue();
});
const url = `${base}/?token=${token}&backend=${backend}&view=board`;
const saved = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '[]'), key);
const shown = () => page.$$eval(openButtons, (buttons) => buttons.map((button) => button.title));
const checked = () => page.$$eval('.new-session-favorite', (rows) => rows.filter((row) => row.querySelector('input').checked).map((row) => row.querySelector('.new-session-favorite-open').title));
const close = async () => { await page.click(`${dialog} [aria-label="Close"]`); await page.waitForSelector(dialog, { hidden: true }); };
async function selected(path) {
  await page.waitForFunction(({ path, dialog }) => document.querySelector(`${dialog} footer small`)?.textContent === path
    && document.querySelector('.new-session-folder-list')?.getAttribute('aria-busy') === 'false'
    && !document.querySelector(`${dialog} footer button:last-child`)?.disabled, {}, { path, dialog });
}
async function open() { await page.click('[aria-label="New session"]'); await selected(project); }
async function fill(selector, value) {
  await page.$eval(selector, (element, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); }, value);
}
async function browse(path) { await fill(input, path + '/'); await selected(path); }
async function favorite(path, remove = false) {
  await page.$$eval(remove ? '.new-session-favorite-remove' : openButtons, (buttons, path) => {
    const button = buttons.find((button) => button.getAttribute('aria-label').endsWith(path));
    if (!button) throw new Error('Missing favorite'); button.click();
  }, path);
}
let phase = 'empty favorites and validated selection';
try {
  await page.goto(url, { waitUntil: 'networkidle0' }); await open();
  assert.deepEqual(await shown(), []); assert.equal(reads.at(-1), null, 'opening still starts at Home');
  await fill(input, join(project, 'missing-folder')); await page.waitForFunction(() => document.querySelector('.new-session-folder-list')?.getAttribute('aria-busy') === 'false');
  assert.equal(await page.$eval(add, (button) => button.disabled), true, 'unvalidated paths cannot be saved');
  await page.$$eval(`${dialog} button`, (buttons) => buttons.find((button) => button.textContent === 'Home').click()); await selected(project);
  const beforeAdd = reads.length;
  await page.click(add); assert.deepEqual(await saved(), [project]); assert.equal(reads.length, beforeAdd, 'saving does not browse or scan');
  assert.equal(await page.$eval(add, (button) => button.disabled), true);
  await page.$eval(add, (button) => button.click()); assert.deepEqual(await saved(), [project], 'duplicates are not added');

  phase = 'more than four entries scroll inside the list';
  for (const path of paths) { await browse(path); const count = reads.length; await page.click(add); assert.equal(reads.length, count); }
  assert.deepEqual(await shown(), [project, ...paths]); assert.deepEqual(await saved(), [project, ...paths]);
  const geometry = await page.$eval(list, (element) => ({ height: element.clientHeight, scroll: element.scrollHeight, row: element.firstElementChild.offsetHeight, overflow: getComputedStyle(element).overflowY }));
  assert.equal(geometry.height, geometry.row * 4); assert.ok(geometry.scroll > geometry.height); assert.equal(geometry.overflow, 'auto');
  await page.$eval(list, (element) => { element.scrollTop = element.scrollHeight; });
  assert.ok(await page.$eval(list, (element) => element.scrollTop > 0));
  const long = await page.$$eval(openButtons, (buttons, path) => { const span = buttons.find((button) => button.title === path).querySelector('span'); return { clipped: span.scrollWidth > span.clientWidth, whiteSpace: getComputedStyle(span).whiteSpace }; }, paths[4]);
  assert.equal(long.clipped, true); assert.equal(long.whiteSpace, 'nowrap');
  await page.screenshot({ path: `/tmp/aw-favorite-folders-${backend}.png` });

  phase = 'small checkboxes select one directory and can clear it';
  const checkboxSize = await page.$eval('.new-session-favorite-check', (element) => { const box = element.getBoundingClientRect(); return { width: box.width, height: box.height }; });
  assert.deepEqual(checkboxSize, { width: 12, height: 12 }); assert.deepEqual(await checked(), [paths.at(-1)]);
  await page.$$eval('.new-session-favorite-check', (inputs, path) => inputs.find((input) => input.getAttribute('aria-label').endsWith(path)).click(), paths[1]);
  await selected(paths[1]); assert.deepEqual(await checked(), [paths[1]]);
  await page.$$eval('.new-session-favorite-check', (inputs, path) => inputs.find((input) => input.getAttribute('aria-label').endsWith(path)).click(), paths[1]);
  await page.waitForFunction(() => document.querySelector('[aria-label="Folder path"]')?.value === '' && document.querySelector('.new-session-folder-list')?.getAttribute('aria-busy') === 'false');
  assert.deepEqual(await checked(), []);
  assert.equal(await page.$eval(`${dialog} footer button:last-child`, (button) => button.disabled), true);
  assert.deepEqual(await saved(), [project, ...paths], 'deselecting does not remove the favorite');
  await page.$$eval('.new-session-favorite-check', (inputs, path) => inputs.find((input) => input.getAttribute('aria-label').endsWith(path)).focus(), paths[0]);
  await page.keyboard.press('Space'); await selected(paths[0]); assert.deepEqual(await checked(), [paths[0]]);
  assert.deepEqual(creations, []); assert.deepEqual(writes, []);

  phase = 'favorite navigation preserves name and exact creation directory';
  await fill('[aria-label="Session name"]', 'Fictional favorite task');
  await favorite(paths[2]); await selected(paths[2]);
  assert.deepEqual(await checked(), [paths[2]], 'clicking the path also synchronizes the checkbox');
  assert.equal(await page.$eval(input, (element) => element.value), paths[2]);
  assert.equal(await page.$eval('[aria-label="Session name"]', (element) => element.value), 'Fictional favorite task');
  assert.equal(await page.$$eval(openButtons, (buttons) => buttons.filter((button) => button.getAttribute('aria-current') === 'location').length), 1);
  assert.deepEqual(creations, []); assert.deepEqual(writes, []);
  await page.click(`${dialog} footer button:last-child`);
  await page.waitForSelector(`${dialog} [role="alert"]`);
  assert.deepEqual(creations, [{ backendId: backend, cwd: paths[2], launch: { network: "auto" }, saveDefault: false }]);
  assert.equal(await page.$eval('[aria-label="Session name"]', (element) => element.value), 'Fictional favorite task');
  assert.deepEqual(writes, ['/api/native-sessions/open']);

  phase = 'removing a shortcut preserves the directory and reload persists';
  const beforeRemove = reads.length;
  await favorite(paths[2], true); assert.equal(reads.length, beforeRemove);
  assert.equal(await readFile(join(paths[2], 'preserve.txt'), 'utf8'), 'Keep this fictional project file.');
  const expected = [project, ...paths.filter((path) => path !== paths[2])];
  assert.deepEqual(await saved(), expected);
  await close(); await open(); assert.deepEqual(await shown(), expected);
  await close(); await page.reload({ waitUntil: 'networkidle0' }); await open(); assert.deepEqual(await shown(), expected);

  phase = 'permission errors and stale responses retain validation';
  deny = true; await favorite(paths[0]);
  await page.waitForFunction(() => document.querySelector('.new-native-session-dialog [role="alert"]')?.textContent.includes('access denied'));
  assert.equal(await page.$eval(`${dialog} footer button:last-child`, (button) => button.disabled), true);
  assert.deepEqual(await shown(), expected, 'a temporarily inaccessible favorite is retained');
  await favorite(paths[1]); await selected(paths[1]);
  delayed = true; const count = reads.filter((path) => path === paths[0]).length;
  await favorite(paths[0]); await page.waitForFunction(() => document.querySelector('.new-session-folder-list')?.getAttribute('aria-busy') === 'true');
  assert.equal(reads.filter((path) => path === paths[0]).length, count + 1);
  await favorite(paths[3]); await selected(paths[3]);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(await page.$eval(input, (element) => element.value), paths[3]);

  phase = 'short windows keep actions reachable';
  await page.setViewport({ width: 700, height: 600 });
  await page.$eval(`${dialog} footer button:last-child`, (button) => button.scrollIntoView({ block: 'nearest' }));
  const footer = await page.$eval(`${dialog} footer`, (element) => { const box = element.getBoundingClientRect(); return { top: box.top, bottom: box.bottom }; });
  assert.ok(footer.top >= 0 && footer.bottom <= 600);
  await page.setViewport({ width: 1500, height: 950 }); await close();

  phase = 'cross-tab preference updates do not browse';
  await open(); const beforeStorage = reads.length;
  const other = await browser.newPage(); await other.goto(url, { waitUntil: 'networkidle0' });
  await other.evaluate((key) => localStorage.setItem(key, JSON.stringify(['/workspace/fictional-shortcut'])), key);
  await page.waitForFunction(() => document.querySelectorAll('.new-session-favorite-open').length === 1 && document.querySelector('.new-session-favorite-open')?.title === '/workspace/fictional-shortcut');
  assert.equal(reads.length, beforeStorage); await other.close(); await close();

  phase = 'malformed preferences and blocked storage do not break the picker';
  await page.evaluate((key) => localStorage.setItem(key, '{invalid'), key); await open(); assert.deepEqual(await shown(), []); await close();
  await page.evaluateOnNewDocument((key) => {
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
    Storage.prototype.getItem = function (name) { if (name === key) throw new DOMException('Blocked test storage', 'SecurityError'); return get.call(this, name); };
    Storage.prototype.setItem = function (name, value) { if (name === key) throw new DOMException('Blocked test storage', 'SecurityError'); return set.call(this, name, value); };
  }, key);
  await page.reload({ waitUntil: 'networkidle0' }); await open(); await page.click(add);
  assert.deepEqual(await shown(), [project]); assert.ok(await page.$('.new-session-favorites [role="status"]'));
  await favorite(project, true); assert.deepEqual(await shown(), []);
  assert.equal(await page.$eval(`${dialog} footer button:last-child`, (button) => button.disabled), false);
  await page.keyboard.press('Escape'); await page.waitForSelector(dialog, { hidden: true });
  assert.equal(await starts(), startsBefore, 'favorites never launch an agent'); assert.deepEqual(errors, []);
  for (const path of paths) assert.equal(await readFile(join(path, 'preserve.txt'), 'utf8'), 'Keep this fictional project file.');
  console.log(`Favorite folders passed (${backend}): add/dedup/remove, 12px checkbox selection/clear/keyboard controls, exact validated browsing and creation cwd, four-row scrolling, Unicode/long paths, persistence, cross-tab updates, permission errors/stale replies, short windows, malformed/blocked storage, no folder deletion and no implicit agent startup or extra directory reads.`);
} catch (error) { await page.screenshot({ path: `/tmp/aw-favorite-folders-failure-${backend}.png` }).catch(() => undefined); throw new Error(`Favorite folders phase: ${phase}`, { cause: error }); }
finally { for (const timer of timers) clearTimeout(timer); await browser.close(); }
