// Temporary native profiles and a real isolated Bash. No model requests.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WebSocket } from 'ws';
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || 'puppeteer-core');
const { base, token, statePath, project } = JSON.parse(process.argv[2]);
assert.ok(project.startsWith('/tmp/aw-'));
const backend = statePath ? 'codex' : 'claude', sessionId = `${statePath ? '0' : '1'}0000000-0000-4000-8000-000000000002`;
async function api(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}token=${token}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  assert.equal(response.status, 200, await response.clone().text()); return response.json();
}
const task = await api('/api/native-sessions/open', { backendId: backend, sessionId });
assert.ok(task.worktreePath.startsWith('/tmp/aw-'));
const resultPath = join(task.worktreePath, 'saved-command-result.txt');
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const content = `printf '%s\\n' 'FIRST' > ${quote(resultPath)}\nprintf '%s\\n' 'SECOND' >> ${quote(resultPath)}`;
const p1 = await api('/api/prompts', { title: 'First prompt', content: 'Keep the first prompt.' });
const p2 = await api('/api/prompts', { title: 'Common prompt', content: 'Keep the common prompt.' });
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1600, height: 1000 }, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], runs = []; let commandReads = 0, phase = 'hover without stealing focus or starting Shell', socket;
page.on('pageerror', (error) => errors.push(error.message));
page.on('request', (request) => { const url = new URL(request.url()); if (url.pathname === '/api/shell-commands' && request.method() === 'GET') commandReads++; if (url.pathname.endsWith('/shell/selection') && request.method() === 'POST') runs.push(JSON.parse(request.postData())); });
await page.evaluateOnNewDocument(() => { window.__commandAgentInputs = []; const Original = window.WebSocket; window.WebSocket = class extends Original { send(data) { const message = JSON.parse(data); if (message.type === 'terminal.input') window.__commandAgentInputs.push(message.data); return super.send(data); } }; });
const trigger = '[aria-label="Select commands for Shell"]', panel = '.shell-command-library';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function open() { await page.mouse.move(24, 24); await delay(180); await page.hover(trigger); await page.waitForSelector(panel); await page.waitForFunction(() => document.querySelector('[aria-label="Saved Shell commands"]')?.getAttribute('aria-busy') === 'false'); }
async function fill(selector, value) { await page.click(selector); await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); if (value) await page.type(selector, value); }
async function titles() { return page.$$eval('.shell-command-row .shell-command-open strong', (els) => els.map((el) => el.textContent)); }
async function confirm() { await page.waitForFunction(() => [...document.querySelectorAll('.shell-selection-dialog footer button')].some((el) => el.textContent.includes('Run in Shell') && !el.disabled)); await page.$$eval('.shell-selection-dialog footer button', (els) => els.find((el) => el.textContent.includes('Run in Shell')).click()); }
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}&session=${sessionId}`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === 'running');
  await page.focus('.native-terminal-cli .xterm-helper-textarea'); await open();
  assert.equal(await page.$eval('.native-terminal-cli .xterm-helper-textarea', (el) => document.activeElement === el), true);
  assert.equal(await page.$('[aria-label="Shell"]'), null); assert.equal(runs.length, 0);
  const initialReads = commandReads; await delay(400); assert.equal(commandReads, initialReads, 'hover never polls the library');
  await page.click(trigger); await page.waitForSelector('.terminal-command-selector'); await page.waitForSelector(panel, { hidden: true });
  await page.keyboard.press('Escape'); await page.waitForSelector('.terminal-command-selector', { hidden: true });

  phase = 'two-field editor and exact multiline storage';
  await open(); await page.$$eval(`${panel} > header button`, (els) => els.find((el) => el.textContent === '+ New command').click());
  await page.waitForSelector('[aria-label="Command name"]');
  assert.equal(await page.$$eval(`${panel} form input, ${panel} form textarea`, (els) => els.length), 2);
  await fill('[aria-label="Command name"]', 'Build sample'); await fill('[aria-label="Shell command"]', content);
  await page.mouse.move(24, 24); await delay(250); assert.ok(await page.$('[aria-label="Shell command"]'));
  await page.click(`${panel} button[type="submit"]`); await page.waitForSelector('[aria-label="Run command Build sample"]');
  const saved = (await api('/api/shell-commands'))[0]; assert.equal(saved.content, content); assert.equal(runs.length, 0);
  const second = await api('/api/shell-commands', { title: 'Common command', content: "printf 'COMMON_SAMPLE\\n'" });
  await page.click('[aria-label="Close command library"]'); await open();
  const layout = await page.$eval('[aria-label="Run command Build sample"]', (el) => { const span = el.querySelector('span'), strong = el.querySelector('strong'); return { children: el.children.length, height: span.getBoundingClientRect().height, line: parseFloat(getComputedStyle(span).lineHeight), whiteSpace: getComputedStyle(span).whiteSpace, overflow: getComputedStyle(span).textOverflow, titleSpace: getComputedStyle(strong).whiteSpace }; });
  assert.equal(layout.children, 2); assert.equal(layout.whiteSpace, 'nowrap'); assert.equal(layout.titleSpace, 'nowrap'); assert.equal(layout.overflow, 'ellipsis'); assert.ok(layout.height <= layout.line + 1);
  await page.hover('[aria-label="Run command Build sample"]'); await page.waitForSelector('[aria-label="Command preview: Build sample"]');
  assert.equal(await page.$eval('[aria-label="Command preview: Build sample"] > div', (el) => el.textContent), content);
  await page.hover('[aria-label="Command preview: Build sample"] > div'); await delay(250); assert.ok(await page.$(panel));
  await page.mouse.move(24, 24); await page.waitForSelector(panel, { hidden: true });

  phase = 'command pin position, stable sorting and refresh persistence';
  await open(); await page.click('[aria-label="Pin Common command"]'); await page.waitForSelector('[aria-label="Unpin Common command"]');
  assert.deepEqual(await titles(), ['Common command', 'Build sample']); assert.equal(runs.length, 0);
  const pinPosition = await page.$eval('[aria-label="Unpin Common command"]', (el) => { const a = el.getBoundingClientRect(), b = el.closest('article').querySelector('strong').getBoundingClientRect(); return { right: a.right, titleLeft: b.left, title: el.title }; });
  assert.ok(pinPosition.right < pinPosition.titleLeft); assert.equal(pinPosition.title, 'Unpin');
  await page.reload({ waitUntil: 'networkidle0' }); await open(); assert.deepEqual(await titles(), ['Common command', 'Build sample']);
  await page.click('[aria-label="Unpin Common command"]'); await page.waitForSelector('[aria-label="Pin Common command"]'); assert.deepEqual(await titles(), ['Build sample', 'Common command']);
  await page.click('[aria-label="Edit command Build sample"]'); await fill('[aria-label="Command name"]', 'Run sample'); await page.click(`${panel} button[type="submit"]`);
  await page.waitForSelector('[aria-label="Run command Run sample"]'); assert.equal((await api('/api/shell-commands')).find((el) => el.id === saved.id).content, content);
  await page.screenshot({ path: `/tmp/aw-saved-commands-${backend}.png` });

  phase = 'confirmation/cancel and real reviewed execution';
  await page.click('[aria-label="Run command Run sample"]'); await page.waitForSelector('.shell-selection-dialog');
  assert.equal(await page.$eval('[aria-label="Shell command to run"]', (el) => el.value), content);
  assert.equal(runs.length, 0); assert.equal(await page.$('[aria-label="Shell"]'), null);
  await page.$$eval('.shell-selection-dialog footer button', (els) => els.find((el) => el.textContent === 'Cancel').click());
  await page.waitForSelector('.shell-selection-dialog', { hidden: true }); assert.equal(runs.length, 0);
  await open(); await page.click('[aria-label="Run command Run sample"]'); await page.waitForSelector('[aria-label="Shell command to run"]');
  const reviewed = content.replace("'SECOND'", "'SECOND_REVIEWED'"); await fill('[aria-label="Shell command to run"]', reviewed); await confirm();
  await page.waitForSelector('[aria-label="Shell"]');
  for (let i = 0; i < 100; i++) { if (await readFile(resultPath, 'utf8').catch(() => '') === 'FIRST\nSECOND_REVIEWED\n') break; await delay(40); }
  assert.equal(await readFile(resultPath, 'utf8'), 'FIRST\nSECOND_REVIEWED\n'); assert.equal(runs.length, 1); assert.equal(runs[0].content, reviewed); assert.equal(runs[0].target.cwd, task.worktreePath);
  assert.equal((await api('/api/shell-commands')).find((el) => el.id === saved.id).content, content, 'one-time review edits never overwrite the saved command');

  phase = 'unfinished Shell input is protected';
  const destination = () => api(`/api/sessions/${task.id}/shell/selection`);
  for (let i = 0; i < 100; i++) { if ((await destination()).state === 'ready') break; await delay(40); }
  socket = new WebSocket(`${base.replace('http:', 'ws:')}/ws?token=${token}`); await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  socket.send(JSON.stringify({ type: 'shell.input', taskId: task.id, data: 'unfinished-input' })); await delay(150);
  await open(); await page.click('[aria-label="Run command Run sample"]'); await page.waitForFunction(() => document.querySelector('.shell-selection-dialog .shell-selection-destination')?.textContent.includes('unfinished input'));
  assert.equal(await page.$$eval('.shell-selection-dialog footer button', (els) => els.find((el) => el.textContent.includes('Run in Shell')).disabled), true); assert.equal(runs.length, 1);
  await page.$$eval('.shell-selection-dialog footer button', (els) => els.find((el) => el.textContent === 'Cancel').click());
  socket.send(JSON.stringify({ type: 'shell.input', taskId: task.id, data: '\x15' }));

  phase = 'Prompt pin between checkbox and temporary-content triangle';
  await page.hover('.native-agent-controls [aria-label="Prompt library"]'); await page.waitForSelector('[aria-label="Pin Common prompt"]');
  const promptPin = await page.$eval('[aria-label="Pin Common prompt"]', (el) => { const root = el.closest('.prompt-library-row-controls'), a = root.querySelector('input').getBoundingClientRect(), b = el.getBoundingClientRect(), c = root.querySelector('.prompt-library-temporary-toggle').getBoundingClientRect(); return { top: b.top, bottom: b.bottom, checkBottom: a.bottom, triangleTop: c.top, width: b.width, title: el.title }; });
  assert.ok(promptPin.top > promptPin.checkBottom && promptPin.bottom < promptPin.triangleTop); assert.ok(promptPin.width <= 16); assert.equal(promptPin.title, 'Pin to top');
  await page.click('[aria-label="Pin Common prompt"]'); await page.waitForSelector('[aria-label="Unpin Common prompt"]');
  assert.equal(await page.$eval('[aria-label="Saved prompts"] .prompt-library-insert strong', (el) => el.textContent), 'Common prompt');
  assert.equal(runs.length, 1);
  await page.screenshot({ path: `/tmp/aw-prompt-pin-${backend}.png` });
  await page.reload({ waitUntil: 'networkidle0' }); await page.hover('.native-agent-controls [aria-label="Prompt library"]'); await page.waitForSelector('[aria-label="Unpin Common prompt"]');
  await page.click('[aria-label="Unpin Common prompt"]'); await page.waitForSelector('[aria-label="Pin Common prompt"]');
  assert.equal(await page.$eval('[aria-label="Saved prompts"] .prompt-library-insert strong', (el) => el.textContent), 'First prompt');
  assert.equal((await api('/api/prompts')).find((el) => el.id === p1.id).content, p1.content); assert.equal((await api('/api/prompts')).find((el) => el.id === p2.id).content, p2.content);
  await page.click('[aria-label="Close prompt library"]');

  phase = 'confirmed delete, bounded scrolling and keyboard access';
  await open(); await page.click('[aria-label="Delete command Common command"]'); await page.waitForSelector('.library-delete-dialog[open]');
  await page.$$eval('.library-delete-dialog button', (els) => els.find((el) => el.textContent === 'Cancel').click()); assert.equal((await api('/api/shell-commands')).length, 2);
  await page.click('[aria-label="Delete command Common command"]'); await page.$$eval('.library-delete-dialog button', (els) => els.find((el) => el.textContent === 'Delete command').click()); await page.waitForSelector('[aria-label="Run command Common command"]', { hidden: true });
  assert.equal((await api('/api/shell-commands')).some((el) => el.id === second.id), false);
  for (let i = 0; i < 24; i++) await api('/api/shell-commands', { title: `Command ${i}`, content: 'printf sample' });
  await page.click('[aria-label="Close command library"]'); await open();
  const list = await page.$eval('[aria-label="Saved Shell commands"]', (el) => ({ scroll: el.scrollHeight, height: el.clientHeight, bottom: el.getBoundingClientRect().bottom })); assert.ok(list.scroll > list.height && list.bottom < 1000);
  await fill('[aria-label="Search commands"]', 'Run sample SECOND');
  await page.waitForFunction(() => document.querySelectorAll('.shell-command-row').length === 1 && document.querySelector('.shell-command-open strong')?.textContent === 'Run sample');
  assert.deepEqual(await titles(), ['Run sample']);
  await page.click('[aria-label="Close command library"]'); await page.focus(trigger); await page.keyboard.press('ArrowDown'); await page.waitForSelector(panel); await page.keyboard.press('Escape'); await page.waitForSelector(panel, { hidden: true });
  assert.equal(await page.evaluate(() => window.__commandAgentInputs.some((text) => text === '\r' || text.startsWith('\x1b[200~') || /SECOND_REVIEWED|printf|unfinished-input/.test(text))), false, 'commands and pins never submit, paste or send text to the AI input');
  assert.deepEqual(errors, []);
  console.log(`Command list and Pins passed (${backend}): hover/focus, unchanged selection click, two-line rows, private multiline CRUD, shared preview, persistent pin/unpin positions/order, confirmation/cancel, real exact reviewed Shell execution, draft protection, separate AI input, bounded scrolling, search and keyboard. No model calls.`);
} catch (error) { await page.screenshot({ path: `/tmp/aw-command-list-failure-${backend}.png` }).catch(() => undefined); throw new Error(`Command list phase: ${phase}`, { cause: error }); }
finally { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'shell.stop', taskId: task.id })); socket?.close(); await browser.close(); }
