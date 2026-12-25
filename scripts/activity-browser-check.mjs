// Real gateway + fake native CLI processes in the existing isolated harnesses.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import Database from 'better-sqlite3';
import { WebSocket } from 'ws';
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || 'puppeteer-core');
const { base, token, statePath, logPath, project } = JSON.parse(process.argv[2]);
assert.ok(project.startsWith('/tmp/aw-'));
const backend = statePath ? 'codex' : 'claude';
const ids = [2, 3].map((n) => `${statePath ? '0' : '1'}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
const sockets = [], owned = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function wait(check, label) { for (let i = 0; i < 120; i++) { if (await check()) return; await delay(40); } throw new Error(`Timed out: ${label}`); }
async function api(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}token=${token}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  assert.equal(response.status, 200, await response.clone().text()); return response.json();
}
async function socket(activity = false, authorized = true) {
  const ws = new WebSocket(`${base.replace('http:', 'ws:')}/ws?activity=${activity ? '1' : '0'}${authorized ? `&token=${token}` : ''}`);
  sockets.push(ws); const messages = [];
  ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return { ws, messages, send: (message) => ws.send(JSON.stringify(message)) };
}
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1440, height: 940 }, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = []; page.on('pageerror', (error) => errors.push(error.message));
await page.evaluateOnNewDocument(() => {
  window.__activitySockets = [];
  const Native = window.WebSocket;
  window.WebSocket = class extends Native { constructor(...args) { super(...args); if (String(args[0]).includes('activity=1')) {
    window.__activitySockets.push(this);
    this.addEventListener("message", e => { if (JSON.parse(e.data).center) window.__centerFrames = (window.__centerFrames || 0) + 1; });
  } } };
});
const icon = (id, surface = 'sidebar') => surface === 'graph'
  ? `.graph-node[data-graph-node="${id}"] .session-icon`
  : `${surface === 'sidebar' ? '.native-session-list' : '.session-board'} [data-session-id="${id}"] .session-icon`;
async function active(expected) {
  await page.waitForFunction((expected) => ['.native-session-list', '.session-board', '.graph-canvas'].every((selector) => {
    const root = document.querySelector(selector);
    if (!root) return true;
    const key = selector === '.graph-canvas' ? 'data-graph-node' : 'data-session-id';
    const shown = (selector === '.native-session-list' ? [...expected] : expected.filter((id) => root.querySelector(`[${key}="${id}"]`))).sort();
    const actual = [...root.querySelectorAll('.is-working')].map((el) => el.closest(`[${key}]`).getAttribute(key)).sort();
    return JSON.stringify(actual) === JSON.stringify(shown);
  }), {}, expected);
}
async function steady(controls, monitor) {
  const messageCount = monitor.messages.length;
  const frames = await page.evaluate(() => window.__centerFrames || 0);
  await page.evaluate(() => {
    window.__activityMutations = [];
    window.__activityObserver = new MutationObserver((records) => window.__activityMutations.push(...records.map((r) => r.type)));
    for (const root of document.querySelectorAll('.native-session-list, .session-board-columns, .graph-canvas'))
      window.__activityObserver.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  for (let i = 0; i < 50; i++) controls[0].input('noise');
  await delay(600);
  assert.equal(await page.evaluate(() => window.__centerFrames || 0), frames, '50 repaints send zero Activity updates');
  assert.equal(monitor.messages.length, messageCount, '50 repaints send zero redundant state frames');
  assert.deepEqual(await page.evaluate(() => { window.__activityObserver.disconnect(); return window.__activityMutations; }), [], 'steady animation does not mutate or rerender cards or Graph nodes');
}
async function oneConnection() {
  assert.equal(await page.evaluate(() => window.__activitySockets.length), 1, 'sidebar, Board and Graph share one activity connection across view changes');
  assert.equal(await page.evaluate(() => window.__activitySockets.filter((socket) => socket.readyState === WebSocket.OPEN).length), 1);
}
let phase = 'authentication and idle subscription';
try {
  assert.equal((await fetch(base + '/api/activity', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'readAll' }),
  })).status, 401);
  const denied = await socket(true, false);
  if (denied.ws.readyState !== WebSocket.CLOSED) assert.equal(await new Promise((resolve) => denied.ws.once('close', resolve)), 1008);
  assert.deepEqual(denied.messages, []);
  const monitor = await socket(true); monitor.send({ type: 'subscribe.activity', backendId: backend });
  await wait(() => monitor.messages.length > 0, 'initial activity snapshot');
  assert.deepEqual(monitor.messages.at(-1), { type: 'session.activity', activity: [] });
  const other = await socket(true); other.send({ type: 'subscribe.activity', backendId: backend === 'codex' ? 'claude' : 'codex' });
  await wait(() => other.messages.length > 0, 'other backend snapshot');
  const starts = async () => (await readFile(statePath ? `${statePath}.log` : logPath, 'utf8')).split('\n').filter(Boolean).map(JSON.parse).filter((e) => e.kind === (statePath ? 'tty.start' : 'start')).length;
  const initialStarts = await starts();
  await api('/api/native-sessions/customization', { backendId: backend, sessionId: ids[0], icon: 'red' }, 'PATCH');
  let graph = await api(`/api/session-graph?backendId=${backend}`);
  graph = await api('/api/session-graph', { backendId: backend, revision: graph.revision, operation: { type: 'stack.create', name: 'Activity sample', sessionIds: ids } }, 'PATCH');
  const boardBefore = await api(`/api/session-board?backendId=${backend}`);
  await page.goto(`${base}/?token=${token}&backend=${backend}&view=board`, { waitUntil: 'networkidle0' });
  await page.waitForSelector(icon(ids[0])); await page.waitForSelector(icon(ids[0], 'board')); await active([]); await oneConnection();
  assert.equal(await starts(), initialStarts, 'observing activity must not open any CLI');
  if (statePath) {
    phase = 'Codex resumed outside Workbench, no managed PTY';
    const db = new Database(join(dirname(statePath), 'codex-home', 'thread_history_1.sqlite'));
    try {
      db.pragma('journal_mode = WAL');
      db.exec('CREATE TABLE thread_turns (thread_id TEXT, turn_id TEXT, status TEXT, started_at INTEGER, PRIMARY KEY(thread_id, turn_id))');
      // The native harness already has an AW terminal on ids[0]. Only ids[1]
      // should use the external source, including when both rows change together.
      for (const id of ids) db.prepare("INSERT INTO thread_turns VALUES (?, 'external', 'inProgress', unixepoch())").run(id);
      await active([ids[1]]);
      await page.waitForSelector('.activity-trigger[title="Activity · 1 working"] .activity-pulse');
      assert.equal(await page.$('.activity-trigger b'), null);
      assert.equal(await starts(), initialStarts, 'an outside turn never launches another CLI');
      db.exec("UPDATE thread_turns SET status='completed'");
      await active([]);
      await page.waitForSelector('.activity-trigger[title="Activity · 1 unread"] b');
      assert.equal(await page.$('.activity-pulse'), null);
      await api('/api/activity', {action: 'readAll'}, 'PATCH');
      await page.waitForSelector('.activity-trigger b', { hidden: true });
    } finally { db.close(); }
  }
  for (const surface of ['sidebar', 'board']) assert.equal(await page.$eval(icon(ids[0], surface), (el) => getComputedStyle(el).animationName), 'none');
  const boardSize = await page.$eval(icon(ids[0], 'board'), (el) => { const card = el.closest('[data-session-id]'); return { width: card.offsetWidth, height: card.offsetHeight }; });

  const controls = [];
  for (const id of ids) {
    const task = await api('/api/native-sessions/open', { backendId: backend, sessionId: id }); owned.push(task.id);
    const control = await socket(); control.send({ type: 'terminal.open', taskId: task.id, cols: 100, rows: 30 });
    await wait(() => control.messages.some((m) => m.type === 'terminal.output' && m.data?.includes(id)), 'native terminal ready');
    controls.push({ ...control, task, input: (state) => control.send({ type: 'terminal.input', taskId: task.id, data: `AW_ACTIVITY ${state}\r` }) });
  }
  await active([]); // Open processes alone remain static.
  phase = 'independent live state and customized icon';
  controls[0].input('working'); await active([ids[0]]);
  assert.equal(await page.$eval(icon(ids[0]), (el) => el.dataset.icon), 'red');
  assert.equal(await page.$eval(icon(ids[0]), (el) => el.title), 'AI working');
  assert.equal(await page.$eval(icon(ids[0]), (el) => getComputedStyle(el).animationName), 'session-working-pulse');
  assert.equal(await page.$eval(icon(ids[0], 'board'), (el) => getComputedStyle(el).animationName), 'session-working-pulse');
  const brightness = await page.$eval(icon(ids[0]), el => el.getAnimations()[0].effect.getKeyframes().map(frame => frame.filter));
  assert.deepEqual(brightness, ['brightness(1.14)', 'brightness(1)', 'brightness(1.14)'], 'only brighten the pulse peak');
  assert.equal(await page.$eval(icon(ids[0], 'board'), (el) => el.dataset.icon), 'red');
  assert.deepEqual(await page.$eval(icon(ids[0], 'board'), (el) => { const card = el.closest('[data-session-id]'); return { width: card.offsetWidth, height: card.offsetHeight }; }), boardSize, 'activity never changes collapsed Board card dimensions');
  const originalOpacity = await page.$eval(icon(ids[0]), (el) => getComputedStyle(el).opacity);
  await delay(380);
  assert.notEqual(await page.$eval(icon(ids[0]), (el) => getComputedStyle(el).opacity), originalOpacity, 'CSS opacity actually pulses');
  controls[1].input('working'); await active(ids);
  await page.waitForSelector('.activity-trigger[title*="2 working"] .activity-pulse');
  assert.equal(await page.$eval('.activity-pulse', el => getComputedStyle(el).animationName), 'session-working-pulse');
  await delay(650); await active(ids); // A quiet long task stays active.
  assert.equal(other.messages.length, 1, 'working state is isolated by backend');

  phase = 'no render/notification churn while already working';
  await steady(controls, monitor);

  phase = 'Graph shares live state and leaving a view removes its indicators';
  const startsBeforeNavigation = await starts();
  await page.click('[aria-label="Graph"]'); await page.waitForSelector(icon(ids[0], 'graph')); await active(ids); await oneConnection();
  assert.equal(await page.$('.session-board'), null, 'Board is unmounted while Graph is open');
  assert.equal(await page.$eval(icon(ids[0], 'graph'), (el) => el.dataset.icon), 'red');
  assert.equal(await page.$eval(icon(ids[0], 'graph'), (el) => getComputedStyle(el).animationName), 'session-working-pulse');
  assert.deepEqual(await page.$eval(`[data-graph-node="${ids[0]}"]`, (el) => ({ width: el.style.width, height: el.style.height })), { width: '270px', height: '148px' }, 'Graph dimensions and connection geometry stay unchanged');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  assert.equal(await page.$eval('.activity-pulse', el => getComputedStyle(el).animationName), 'none');
  assert.equal(await page.$eval(icon(ids[0], 'graph'), (el) => getComputedStyle(el).animationName), 'none');
  assert.equal(await page.$eval(icon(ids[0], 'graph'), (el) => getComputedStyle(el).filter), 'none');
  assert.equal(await page.$eval(icon(ids[0], 'graph'), (el) => el.getAttribute('aria-label')), 'AI working');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await steady(controls, monitor);
  await page.screenshot({ path: `/tmp/aw-session-activity-graph-${backend}.png` });
  controls[0].input('approval'); await active([ids[1]]);
  await page.$$eval('.brand-actions button', (buttons) => buttons.find((button) => button.textContent === 'Settings').click());
  await page.waitForSelector('.settings-workspace');
  assert.equal(await page.$('.graph-canvas'), null); assert.equal(await page.$('.session-board'), null);
  controls[1].input('idle'); await active([]);
  await page.click('[aria-label="Graph"]'); await page.waitForSelector(icon(ids[0], 'graph')); await active([]); await oneConnection();
  for (const id of ids) assert.equal(await page.$eval(icon(id, 'graph'), (el) => getComputedStyle(el).animationName), 'none', 'returning to Graph reflects work completed while away');
  controls[0].input('working'); await active([ids[0]]);
  controls[1].input('working'); await active(ids);
  await page.click('[aria-label="Board"]'); await page.waitForSelector(icon(ids[0], 'board')); await active(ids); await oneConnection();
  assert.equal(await page.$('.graph-canvas'), null, 'Graph is unmounted while Board is open');
  await page.click('[aria-label="Expand all Board cards"]'); await active(ids);
  await page.click('[aria-label="Collapse all Board cards"]'); await active(ids);
  assert.equal(await starts(), startsBeforeNavigation, 'view switches never open or restart native CLIs');
  assert.deepEqual(await api(`/api/session-graph?backendId=${backend}`), graph);
  assert.deepEqual(await api(`/api/session-board?backendId=${backend}`), boardBefore);
  for (const message of monitor.messages) {
    assert.equal(message.type, 'session.activity');
    assert.deepEqual(Object.keys(message).sort(), ['activity', 'type']);
    for (const item of message.activity) assert.deepEqual(Object.keys(item).sort(), ['backendId', 'sessionId', 'taskId']);
  }

  phase = 'reload/reconnect snapshots and reduced motion';
  const beforeReload = await starts();
  await page.reload({ waitUntil: 'networkidle0' }); await active(ids);
  assert.equal(await starts(), beforeReload, 'Board refresh never resumes another CLI');
  await page.evaluate(() => window.__activitySockets.at(-1).close()); await active([]); await active(ids);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  assert.equal(await page.$eval(icon(ids[0]), (el) => getComputedStyle(el).animationName), 'none');
  assert.equal(await page.$eval(icon(ids[0], 'board'), (el) => getComputedStyle(el).animationName), 'none');
  assert.equal(await page.$eval(icon(ids[0]), (el) => el.getAttribute('aria-label')), 'AI working');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await page.screenshot({ path: `/tmp/aw-session-activity-${backend}.png` });

  phase = 'Activity panel, deferred loading, independent devices and pending decisions';
  assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").some(r => r.name.includes("/ActivityPanel-"))), false);
  const phone = await browser.newPage();
  phone.setDefaultTimeout(7000);
  await phone.setViewport({ width: 375, height: 760, isMobile: true, hasTouch: true });
  await phone.goto(`${base}/mobile/?token=${token}&backend=${backend}`);
  await phone.waitForSelector('.activity-trigger');
  await phone.waitForSelector('.activity-trigger .activity-pulse');
  await page.bringToFront();
  const trigger = '.activity-trigger';
  const approval = '.activity-item[data-state=approval]';
  const working = '.activity-item[data-state=working]';
  await page.click(trigger);
  await page.waitForSelector(working);
  assert.equal((await page.$$(working)).length, 2);
  await page.keyboard.press("Escape");
  await page.waitForSelector('.activity-panel', { hidden: true });
  await page.click(trigger);
  controls[0].input('approval'); await active([ids[1]]);
  await page.waitForSelector(approval);
  await phone.bringToFront();
  await phone.tap(trigger);
  await phone.waitForSelector(approval);
  await api('/api/native-sessions/customization', { backendId: backend, sessionId: ids[0], name: 'Cache review' }, 'PATCH');
  const shared = await socket(true);
  shared.send({ type: 'subscribe.activity', backendId: 'all', center: 'open' });
  await wait(() => shared.messages.some(m => m.center?.entries?.some(item => item.sessionId === ids[0] && item.title === 'Cache review')), 'shared title');
  shared.ws.close();
  await phone.tap(approval + ' [aria-label="Mute session"]');
  await page.bringToFront();
  await page.waitForSelector(approval + '[data-muted=true]');
  await page.click(approval + ' [aria-label="Unmute session"]');
  await phone.bringToFront();
  await phone.waitForSelector(approval + '[data-muted=false]');
  await phone.tap('.activity-filters button:nth-child(2)');
  assert.equal(await phone.$(working), null);
  await phone.tap('.activity-filters button:first-child');
  for (const width of [320, 375]) {
    await phone.setViewport({ width, height: 760, isMobile: true, hasTouch: true });
    assert.ok(await phone.$eval('.activity-panel', el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth));
  }
  await phone.screenshot({ path: `/tmp/aw-activity-center-mobile-${backend}.png` });
  await page.bringToFront();
  await page.screenshot({ path: `/tmp/aw-activity-center-${backend}.png` });
  assert.equal(await starts(), beforeReload, 'browsing activities never opens a terminal');
  await phone.close();
  await page.click('[aria-label="Close activity"]');
  phase = 'approval, completion, detached viewer and process exit';
  controls[0].input('approval'); await active([ids[1]]);
  controls[0].input('working'); await active(ids);
  if (backend === 'codex') {
    phase = 'Codex status overlay and independent background completion';
    controls[0].input('status');
    await wait(() => controls[0].messages.some(m => m.data?.includes('>_ Session status')), 'status overlay');
    await delay(450); await active(ids);
    controls[0].input('done'); await active([ids[1]]);
    await page.click(trigger);
    await page.waitForSelector('.activity-item[data-state=finished]');
    controls[0].input('question');
    await page.waitForSelector('.activity-item[data-state=input]');
    await page.click('.activity-panel header button:first-of-type');
    await page.waitForFunction(() => document.querySelector('.activity-trigger b')?.textContent === '1');
    assert.ok(await page.$('.activity-item[data-state=input]'), 'bulk read preserves unresolved input');
    await page.click('.activity-item[data-state=finished] [aria-label="Mark unread"]');
    await page.waitForFunction(() => document.querySelector('.activity-trigger b')?.textContent === '2');
    await page.click('.activity-item[data-state=finished] [aria-label="Mark read"]');
    await page.waitForFunction(() => document.querySelector('.activity-trigger b')?.textContent === '1');
    controls[0].input('status'); await active(ids);
    controls[0].input('failure'); await active([ids[1]]);
    await page.waitForSelector('.activity-item[data-state=failed]');
    await page.click('.activity-filters button:last-child');
    assert.equal((await page.$$('.activity-item')).length, 1);
    await page.click('.activity-item[data-state=failed] .activity-open');
    await page.waitForSelector(`.session-pane[data-session-id="${ids[0]}"] .xterm`);
    await page.waitForSelector('.activity-trigger b', { hidden: true });
    assert.equal(await starts(), beforeReload, 'jumping to a running session reuses its PTY');
    await page.click('[aria-label="Board"]'); await page.waitForSelector(icon(ids[0], 'board'));
    controls[0].input('status'); await active(ids);
  }
  controls[0].ws.close(); await delay(400); await active(ids);
  controls[1].input('idle'); await active([ids[0]]);
  controls[1].send({ type: 'terminal.stop', taskId: controls[0].task.id }); await active([]);
  controls[1].input('working'); await active([ids[1]]);
  const beforeRestart = controls[1].messages.length;
  controls[1].send({ type: 'terminal.restart', taskId: controls[1].task.id, cols: 100, rows: 30 }); await active([]);
  await wait(() => controls[1].messages.slice(beforeRestart).some((m) => m.type === 'terminal.output' && m.data?.includes(ids[1])), 'restarted native terminal');
  controls[1].input('working'); await active([ids[1]]);
  controls[1].send({ type: 'terminal.stop', taskId: controls[1].task.id }); await active([]);

  phase = 'independent Shell and read-only activity channel';
  const beforeShell = monitor.messages.length;
  controls[1].send({ type: 'shell.open', taskId: controls[1].task.id, cols: 100, rows: 30 });
  await wait(() => controls[1].messages.some((m) => m.type === 'shell.status' && m.terminal?.status === 'running'), 'independent Shell');
  controls[1].send({ type: 'shell.input', taskId: controls[1].task.id, data: "printf '\\n• Thinking (54s • esc to interrupt)\\n'\r" });
  await wait(() => controls[1].messages.some((m) => m.type === 'shell.output' && m.data?.includes('• Thinking')), 'Shell sample output');
  await delay(400); await active([]);
  assert.equal(monitor.messages.length, beforeShell, 'Shell output never marks the AI as working');
  const beforeReadOnly = await starts();
  monitor.send({ type: 'terminal.open', taskId: controls[1].task.id }); await delay(300);
  assert.equal(await starts(), beforeReadOnly, 'activity subscription cannot launch a terminal');
  controls[1].send({ type: 'shell.stop', taskId: controls[1].task.id });
  assert.deepEqual(errors, []);
  console.log(`Activity browser passed (${backend}): sidebar/Board/Graph live state, visible-view-only indicators, one shared connection across navigation, unchanged card/node dimensions and saved organization, idle vs working, simultaneous sessions, custom icons, actual CSS pulse, zero card/node mutations for 50 repaints, auth/backend isolation, reload/reconnect, reduced motion, approval/completion/exit/restart, independent Shell and read-only subscription. No model calls.`);
} catch (error) { await page.screenshot({ path: `/tmp/aw-session-activity-failure-${backend}.png` }).catch(() => undefined); throw new Error(`Activity phase: ${phase}`, { cause: error }); }
finally {
  for (const id of owned) { const control = sockets.find((ws) => ws.readyState === WebSocket.OPEN && !new URL(ws.url).searchParams.get('activity')?.startsWith('1')); control?.send(JSON.stringify({ type: 'terminal.stop', taskId: id })); control?.send(JSON.stringify({ type: 'shell.stop', taskId: id })); }
  for (const ws of sockets) ws.close();
  await browser.close();
}
