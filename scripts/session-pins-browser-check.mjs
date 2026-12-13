// Verify the existing shared session Pin menu using isolated native profiles.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || 'puppeteer-core');
const { base, token, statePath, logPath, project } = JSON.parse(process.argv[2]);
assert.ok(project.startsWith('/tmp/aw-'));
const backend = statePath ? 'codex' : 'claude';
const id = (n) => `${statePath ? '0' : '1'}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [a, b, c] = [id(2), id(3), id(1)];
async function api(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}token=${token}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  assert.equal(response.status, 200, await response.clone().text()); return response.json();
}
const catalog = await api(`/api/native-sessions?backendId=${backend}`);
for (const session of catalog.sessions) await api('/api/native-sessions/customization', { backendId: backend, sessionId: session.id, pinned: false }, 'PATCH');
for (const [sessionId, column] of [[c, 'doing'], [b, 'doing'], [a, 'todo']]) await api('/api/session-board', { backendId: backend, sessionId, column }, 'PATCH');
const boardBefore = await api(`/api/session-board?backendId=${backend}`), promptsBefore = await api('/api/prompts'), commandsBefore = await api('/api/shell-commands');
const events = async () => (await readFile(statePath ? `${statePath}.log` : logPath, 'utf8')).split('\n').filter(Boolean).map(JSON.parse);
const countStarts = async () => (await events()).filter((entry) => entry.kind === (statePath ? 'tty.start' : 'start')).length;
const startsBefore = await countStarts();
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1540, height: 1000 }, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], opened = [], pins = []; let failNext = false;
page.on('pageerror', (error) => errors.push(error.message));
await page.setRequestInterception(true);
page.on('request', (request) => {
  const path = new URL(request.url()).pathname;
  if (path === '/api/native-sessions/open') opened.push(request.postData());
  if (path === '/api/native-sessions/customization' && request.method() === 'PATCH') {
    pins.push(JSON.parse(request.postData()));
    if (failNext) { failNext = false; void request.respond({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Temporary test failure. Retry Pin.' }) }); return; }
  }
  void request.continue();
});
const row = (surface, sessionId) => `${surface === 'sidebar' ? '.native-session-list .native-session-row' : '.session-board-card'}[data-session-id="${sessionId}"]`;
const menuButton = (label) => page.$$eval('.session-actions-menu button', (els, label) => { const button = els.find((el) => el.textContent === label); if (!button) throw new Error('Missing ' + label); button.click(); }, label);
async function menu(surface, sessionId, context = false) {
  await page.$eval(row(surface, sessionId), (el) => el.scrollIntoView({ block: 'nearest' }));
  await page.click(row(surface, sessionId) + (context ? '' : ' .session-actions-button'), context ? { button: 'right' } : {});
  await page.waitForSelector('.session-actions-menu');
}
async function pinned(surface, sessionId, expected) { await page.waitForFunction((selector, expected) => Boolean(document.querySelector(selector + ' [aria-label="Pinned"]')) === expected, {}, row(surface, sessionId), expected); }
let phase = 'sidebar three-dot Pin and shared Board state';
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}&view=board`, { waitUntil: 'networkidle0' });
  await page.waitForSelector(row('board', a)); await page.waitForSelector(row('board', b));
  await menu('sidebar', a);
  assert.equal(await page.$$eval('.session-actions-menu button', (els) => els.filter((el) => el.textContent === 'Pin').length), 1, 'there is one Pin entry, not a duplicate');
  assert.ok((await page.$$eval('.session-actions-menu button', (els) => els.find((el) => el.textContent === 'Pin').title)).includes('Board column'));
  await menuButton('Pin'); await page.waitForSelector('.session-actions-menu', { hidden: true });
  await pinned('sidebar', a, true); await pinned('board', a, true);
  assert.equal(await page.$eval('.native-session-list .native-session-row', (el) => el.dataset.sessionId), a);
  assert.equal(await page.$eval('[data-column="todo"] .session-board-card', (el) => el.dataset.sessionId), a);

  phase = 'Board three-dot Pin preserves column, selection and collapse state';
  await menu('board', b); await menuButton('Pin'); await page.waitForSelector('.session-actions-menu', { hidden: true });
  await pinned('sidebar', b, true); await pinned('board', b, true);
  assert.equal(await page.$eval('[data-column="doing"] .session-board-card', (el) => el.dataset.sessionId), b);
  assert.equal(await page.$eval(row('board', b), (el) => el.closest('[data-column]').dataset.column), 'doing');
  const firstTwo = await page.$$eval('.native-session-list .native-session-row', (els) => els.slice(0, 2).map((el) => el.dataset.sessionId));
  assert.deepEqual(new Set(firstTwo), new Set([a, b]));
  assert.equal(await page.$eval(row('board', b), (el) => el.classList.contains('is-collapsed')), true);
  assert.equal(await page.$eval(row('sidebar', b), (el) => el.classList.contains('is-collapsed')), true);
  assert.equal(await page.$('.board-drag-preview'), null); assert.equal(new URL(page.url()).searchParams.get('view'), 'board');
  assert.deepEqual(await api(`/api/session-board?backendId=${backend}`), boardBefore, 'pinning changes display order, not stored Board order or status');
  await page.reload({ waitUntil: 'networkidle0' }); await pinned('sidebar', a, true); await pinned('board', b, true);
  await menu('board', b); assert.equal(await page.$$eval('.session-actions-menu button', (els) => els.some((el) => el.textContent === 'Unpin')), true);
  await page.keyboard.press('Escape'); await page.waitForSelector('.session-actions-menu', { hidden: true });
  await page.screenshot({ path: `/tmp/aw-session-pins-${backend}.png` });

  phase = 'right-click Unpin and original order restoration';
  await menu('sidebar', b, true); await menuButton('Unpin'); await page.waitForSelector('.session-actions-menu', { hidden: true });
  await pinned('sidebar', b, false); await pinned('board', b, false);
  assert.equal(await page.$eval('.native-session-list .native-session-row', (el) => el.dataset.sessionId), a);
  const doing = await page.$$eval('[data-column="doing"] .session-board-card', (els) => els.map((el) => el.dataset.sessionId));
  assert.deepEqual(doing, boardBefore.doing);

  phase = 'failed pin leaves state unchanged; retry succeeds';
  failNext = true; await menu('board', b); await menuButton('Pin'); await page.waitForSelector('.session-actions-menu [role="alert"]');
  assert.equal(await page.$(row('board', b) + ' [aria-label="Pinned"]'), null);
  const afterFailure = (await api(`/api/native-sessions?backendId=${backend}`)).sessions.find((session) => session.id === b);
  assert.equal(Boolean(afterFailure.customization?.pinned), false);
  await menuButton('Pin'); await page.waitForSelector('.session-actions-menu', { hidden: true }); await pinned('board', b, true);
  await menu('board', a); await menuButton('Unpin'); await page.waitForSelector('.session-actions-menu', { hidden: true });
  await page.reload({ waitUntil: 'networkidle0' }); await pinned('sidebar', a, false); await pinned('board', b, true);

  assert.equal(await countStarts(), startsBefore, 'Pin/Unpin never opens or restarts an agent');
  assert.deepEqual(opened, []); assert.deepEqual(errors, []);
  for (const patch of pins) assert.deepEqual(Object.keys(patch).sort(), ['backendId', 'pinned', 'sessionId']);
  assert.deepEqual(await api('/api/prompts'), promptsBefore); assert.deepEqual(await api('/api/shell-commands'), commandsBefore);
  assert.deepEqual(await api(`/api/session-board?backendId=${backend}`), boardBefore);
  console.log(`Session Pin verified (${backend}): sidebar/Board three-dot and right-click menus, single Pin/Unpin entry, shared markers, within-column pinning, persistence, unpin order, failure/retry, unchanged columns/collapse state/Prompts/Commands and no agent starts.`);
} catch (error) { await page.screenshot({ path: `/tmp/aw-session-pins-failure-${backend}.png` }).catch(() => undefined); throw new Error(`Session Pin phase: ${phase}`, { cause: error }); }
finally { await browser.close(); }
