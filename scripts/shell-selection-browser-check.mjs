// Isolated fictional CLI output and a temporary real Bash; no model calls.
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, logPath, project } = JSON.parse(process.argv[2]);
assert.ok(project.startsWith("/tmp/aw-"));
const backend = statePath ? "codex" : "claude";
const sessionId = statePath ? "00000000-0000-4000-8000-000000000002" : "10000000-0000-4000-8000-000000000001";
const tasks = await fetch(`${base}/api/tasks?token=${token}`).then((r) => r.json());
const task = tasks.find((t) => t.agentSessionId === sessionId); assert.ok(task);
const endpoint = `${base}/api/sessions/${task.id}/shell/selection?token=${token}`;
const destination = () => fetch(endpoint).then((r) => r.json());
const post = (body) => fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(check, label) { for (let i = 0; i < 100; i++) { if (await check()) return; await delay(40); } throw new Error(`Timed out: ${label}`); }
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1600, height: 1050 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(12000);
const errors = [], dialogs = []; let phase = "startup", socket, output = "";
page.on("pageerror", (error) => errors.push(error.message));
page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
await page.evaluateOnNewDocument(() => {
  window.__selectionSockets = []; window.__agentInputs = [];
  const Original = window.WebSocket;
  window.WebSocket = class extends Original {
    constructor(...args) { super(...args); window.__selectionSockets.push(this); }
    send(data) { try { const m = JSON.parse(data); if (m.type === 'terminal.open') this.__agent = m.taskId; if (m.type === 'terminal.input') window.__agentInputs.push(m.data); } catch {} return super.send(data); }
  };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__selectedCopy = text; } } });
});
if (backend === 'codex') await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' }));
const rows = '.native-session-output .xterm-rows';
let selectionNumber = 0;
async function select(content, mouse = false, alternate = false, reverse = false, options = {}) {
  const marker = `END_SELECTION_SAMPLE_${++selectionNumber}_READY`;
  await page.evaluate(({ id, content, mouse, marker, alternate }) => {
    const ws = window.__selectionSockets.findLast((ws) => ws.__agent === id && ws.readyState === 1);
    if (!ws) throw new Error('No agent view');
    const data = `\x1b[?1049${alternate ? 'h' : 'l'}\x1b[2J\x1b[H${mouse ? '\x1b[?1003h\x1b[?1006h' : '\x1b[?1003l\x1b[?1006l'}Command selection sample\r\n\r\n${content.replaceAll('\n', '\r\n')}\r\n${marker}\r\n`;
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'terminal.output', taskId: id, data }) }));
  }, { id: task.id, content, mouse, marker, alternate });
  await page.waitForFunction((marker) => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes(marker), {}, marker);
  if (!options.ordinary) { await page.click('[aria-label="Select commands for Shell"]'); await page.waitForSelector('.terminal-command-selector'); }
  const points = await page.$eval(rows, (element, content) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), nodes = []; let text = '';
    while (walker.nextNode()) { const node = walker.currentNode; nodes.push({ node, start: text.length, end: text.length + node.textContent.length }); text += node.textContent.replace(/\u00a0/g, ' '); }
    const startText = content.split('\n')[0].slice(0, 25), endText = content.split('\n').at(-1).slice(-25);
    const start = text.indexOf(startText), end = text.lastIndexOf(endText) + endText.length;
    if (start < 0 || end <= start) throw new Error('Rendered selection bounds missing');
    function point(index, ending) {
      const entry = nodes.find((n) => n.start <= index && n.end > index);
      if (!entry) throw new Error('Selection glyph missing');
      const range = document.createRange(); range.setStart(entry.node, index - entry.start); range.setEnd(entry.node, index - entry.start + 1);
      const rect = range.getBoundingClientRect(); return { x: ending ? rect.right - .1 : rect.left + .1, y: rect.top + rect.height / 2, top: rect.top, bottom: rect.bottom, charWidth: rect.width };
    }
    const bounds = element.closest('.xterm-screen').getBoundingClientRect();
    return { start: point(start, false), end: point(end - 1, true), left: bounds.left, right: bounds.right };
  }, content);
  const start = options.ordinary ? points.start : { x: points.left + (options.columns?.left ?? 0) * points.start.charWidth + .1, y: points.start.top + .1 };
  const end = options.ordinary ? points.end : { x: options.columns ? points.left + options.columns.right * points.start.charWidth - .1 : points.right - .1, y: points.end.bottom - .1 };
  const from = reverse ? end : start, to = reverse ? start : end;
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 12 });
  if (!options.ordinary) {
    await page.waitForSelector('.terminal-command-selection-box');
    if (options.hold) {
      await page.evaluate((id) => {
        const ws = window.__selectionSockets.findLast((ws) => ws.__agent === id && ws.readyState === 1);
        window.__selectionRefresh = setInterval(() => ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'terminal.output', taskId: id, data: '\x1b[?1003h\x1b[?25l\x1b[?25h' }) })), 150);
      }, task.id);
      await delay(1800); assert.ok(await page.$('.terminal-command-selection-box'), 'rectangle stays highlighted while held');
      await page.screenshot({ path: `/tmp/aw-command-area-drag-${backend}.png` });
    }
    if (options.mutate) {
      await page.evaluate((id) => {
        const ws = window.__selectionSockets.findLast((ws) => ws.__agent === id && ws.readyState === 1);
        ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'terminal.output', taskId: id, data: '\x1b[3;1HCHANGED_SOURCE_DURING_SELECTION' }) }));
      }, task.id);
      await page.waitForFunction(() => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes('CHANGED_SOURCE_DURING_SELECTION'));
    }
  }
  await page.mouse.up();
  if (options.ordinary || options.invalid) return;
  await page.waitForSelector('.shell-selection-dialog');
  if (options.hold) {
    await delay(1800); assert.ok(await page.$('.shell-selection-dialog'), 'preview stays open after native refresh and pointer movement');
    await page.mouse.move(points.right - 15, points.start.y);
    assert.ok(await page.$('.shell-selection-dialog'));
    await page.evaluate(() => clearInterval(window.__selectionRefresh));
  }
}
async function preview(content, mouse = false, alternate = false, reverse = false, options = {}) {
  await select(content, mouse, alternate, reverse, options);
  await page.waitForFunction(() => !document.querySelector('.shell-selection-destination code')?.textContent.includes('Checking'));
  assert.equal(await page.$eval('[aria-label="Selected commands"]', (e) => e.value), options.expected ?? content, 'extract the selected rectangle exactly');
}
const runButton = '.shell-selection-dialog footer > div > button:last-child';
async function close() { await page.$$eval('.shell-selection-dialog button', (buttons) => buttons.find((b) => b.textContent === 'Cancel').click()); await page.waitForSelector('.shell-selection-dialog', { hidden: true }); }
const nativeEvents = async () => (await readFile(statePath ? `${statePath}.log` : logPath, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}&session=${sessionId}`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === 'running');
  const native = await nativeEvents(), nativeBefore = statePath ? await readFile(statePath, 'utf8') : undefined;
  assert.equal((await destination()).state, 'new');
  phase = 'ordinary text selection copies without starting a Shell action';
  const sample = 'rustc copy.rs -o /tmp/rust-copy\n\n/tmp/rust-copy source.txt target.txt\n/tmp/rust-copy source_dir backup_dir';
  await page.evaluate(() => { window.__agentInputs = []; });
  await select(sample, false, false, false, { ordinary: true });
  await page.waitForFunction((sample) => window.__selectedCopy === sample, {}, sample);
  assert.equal(await page.$('.shell-selection-dialog'), null, 'normal text selection only copies');
  assert.equal(await page.$('.terminal-shell-selection-action'), null, 'no transient floating action');
  assert.equal(await page.$('[aria-label="Copy selected text"]'), null, 'no extra Copy button');
  const modifier = backend === 'codex' ? 'Meta' : 'Control';
  await page.keyboard.down(modifier); await page.keyboard.press('KeyC'); await page.keyboard.up(modifier);
  await page.waitForFunction((sample) => window.__selectedCopy === sample, {}, sample);
  assert.equal(await page.evaluate(() => window.__agentInputs.some((text) => /\x1b\[<0;\d+;\d+[Mm]/.test(text))), false, 'a drag does not press native CLI controls');
  assert.equal((await destination()).state, 'new', 'copying does not start a Shell');
  phase = 'explicit rectangle, native Mac mouse mode and stable delayed preview';
  await preview(sample, true, true, false, { hold: true });
  await page.screenshot({ path: `/tmp/aw-command-area-preview-${backend}.png` });
  await close();
  await preview(sample, true, true, true); await close();
  phase = 'rectangle extracts only the selected columns';
  await preview("ignore-before | printf 'hello' | ignore-after\nignore-before | printf 'world' | ignore-after", true, true, false,
    { columns: { left: 16, right: 30 }, expected: "printf 'hello'\nprintf 'world'" });
  await close();
  phase = 'empty box and changed source cannot produce an execution request';
  await page.click('[aria-label="Select commands for Shell"]');
  const empty = await page.$eval('.native-session-output .xterm-screen', (e) => { const r = e.getBoundingClientRect(); return { x: r.right - 110, y: r.bottom - 120 }; });
  await page.mouse.move(empty.x, empty.y); await page.mouse.down(); await page.mouse.move(empty.x + 65, empty.y + 45, { steps: 5 }); await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('.terminal-command-selector-hint')?.textContent.includes('contains no text'));
  assert.equal(await page.$('.shell-selection-dialog'), null);
  await page.keyboard.press('Escape'); await page.waitForSelector('.terminal-command-selector', { hidden: true });
  await select(sample, true, true, false, { mutate: true, invalid: true });
  await page.waitForFunction(() => document.querySelector('.terminal-command-selector-hint')?.textContent.includes('output changed'));
  assert.equal(await page.$('.shell-selection-dialog'), null);
  await page.keyboard.press('Escape'); await page.waitForSelector('.terminal-command-selector', { hidden: true });
  assert.equal((await destination()).state, 'new');
  // Restore the sample used by the native click check.
  await preview(sample, true, true); await close();
  phase = 'single clicks still reach native mouse controls';
  await page.evaluate(() => { window.__agentInputs = []; });
  const point = await page.$$eval('.native-session-output .xterm-rows > div', (rows) => { const row = rows.find((e) => e.textContent.includes('rustc copy.rs')); const r = row.getBoundingClientRect(); return { x: r.left + 12, y: r.top + r.height / 2 }; });
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(() => window.__agentInputs.some((text) => /\x1b\[<0;\d+;\d+M/.test(text)) && window.__agentInputs.some((text) => /\x1b\[<0;\d+;\d+m/.test(text)));
  phase = 'live composer dragging remains owned by the native CLI';
  await page.evaluate((id) => {
    const ws = window.__selectionSockets.findLast((ws) => ws.__agent === id && ws.readyState === 1);
    const data = '\x1b[2J\x1b[HOutput above the input\r\n\r\n\x1b[48;2;43;47;48m› Native input draft\x1b[0m\r\nCOMPOSER_SAMPLE_READY\x1b[3;21H\x1b[?25h';
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'terminal.output', taskId: id, data }) }));
  }, task.id);
  await page.waitForFunction(() => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes('COMPOSER_SAMPLE_READY'));
  await page.evaluate(() => { window.__agentInputs = []; });
  const composer = await page.$$eval('.native-session-output .xterm-rows > div', (rows) => { const row = rows.find((e) => e.textContent.includes('Native input draft')); const r = row.getBoundingClientRect(); return { x: r.left + 24, y: r.top + r.height / 2 }; });
  await page.mouse.move(composer.x, composer.y); await page.mouse.down(); await page.mouse.move(composer.x + 80, composer.y, { steps: 8 }); await page.mouse.up();
  await page.waitForFunction(() => window.__agentInputs.some((text) => /\x1b\[<0;\d+;\d+M/.test(text)) && window.__agentInputs.some((text) => /\x1b\[<0;\d+;\d+m/.test(text)));
  assert.equal(await page.$('.terminal-shell-selection-action'), null, 'do not replace native composer selection with a command action');
  const marker = join(project, 'selection-result.txt');
  const ten = Array.from({ length: 10 }, (_, i) => `printf '%s\\n' 'step ${i + 1} 中文' >> ${quote(marker)}`).join('\n');
  phase = 'ten-line exact selection, normal copy and cancellation';
  await preview(ten);
  assert.equal(await page.$eval(runButton, (e) => e.disabled), false);
  assert.equal(await page.$('.native-project-shell'), null, 'preview does not start Shell');
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  await page.screenshot({ path: `/tmp/aw-shell-selection-${backend}.png` });
  await close(); assert.equal((await destination()).state, 'new');
  await preview(ten); await page.keyboard.press('Escape'); await page.waitForSelector('.shell-selection-dialog', { hidden: true });
  assert.equal(await page.$eval('.native-session-output .xterm-helper-textarea', (e) => e === document.activeElement), true);

  phase = 'real ten-line execution and automatic Shell expansion';
  await preview(ten); await page.click(runButton); await page.waitForSelector('.shell-selection-dialog', { hidden: true });
  await page.waitForSelector('.native-project-shell');
  await wait(async () => { try { return (await readFile(marker, 'utf8')).split('\n').filter(Boolean).length === 10; } catch { return false; } }, 'ten commands executed');
  assert.equal(await readFile(marker, 'utf8'), Array.from({ length: 10 }, (_, i) => `step ${i + 1} 中文\n`).join(''));
  await wait(async () => (await destination()).state === 'ready', 'empty Shell prompt');

  phase = 'variable selection lengths, including thirty executable lines';
  for (const count of [5, 6, 30]) {
    const block = Array.from({ length: count }, (_, i) => `printf '%s\\n' 'row ${i + 1}' >> thirty.txt`).join('\n');
    await preview(block);
    assert.equal(await page.$eval('.shell-selection-editor > span small', (e) => e.textContent), `${count} lines · editable`);
    if (count !== 30) { await close(); continue; }
    await page.click(runButton); await page.waitForSelector('.shell-selection-dialog', { hidden: true });
    await wait(async () => { try { return (await readFile(join(project, 'thirty.txt'), 'utf8')).split('\n').filter(Boolean).length === 30; } catch { return false; } }, 'all thirty commands executed');
    assert.equal(await readFile(join(project, 'thirty.txt'), 'utf8'), Array.from({ length: 30 }, (_, i) => `row ${i + 1}\n`).join(''));
  }
  await wait(async () => (await destination()).state === 'ready', 'ready after thirty lines');

  socket = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${token}`);
  socket.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.type === 'shell.output' && m.taskId === task.id) output += m.data; });
  await new Promise((r, j) => { socket.once('open', r); socket.once('error', j); });
  socket.send(JSON.stringify({ type: 'shell.open', taskId: task.id, cols: 60, rows: 30 }));
  const send = (data) => socket.send(JSON.stringify({ type: 'shell.input', taskId: task.id, data }));
  await wait(() => output.length > 0, 'Shell attachment');
  phase = 'soft-wrapped long command, quotes and explicit continuation';
  const long = `printf '%s\\n' '${'long-value-'.repeat(30)}'`;
  await preview(long); await close();
  const multiline = "printf '%s\\n' \\\n  'first quoted argument' \\\n  '第二个参数'";
  await preview(multiline); await close();
  await preview("printf '%s\\n' 'native mouse selection'", true); await close();

  phase = 'edited commands and real directory after cd';
  const directory = join(project, 'selection subdirectory'); await mkdir(directory);
  send(`cd ${quote(directory)}\r`);
  await wait(async () => { const t = await destination(); return t.state === 'ready' && t.cwd === directory; }, 'actual cwd');
  await preview("printf '%s\\n' 'original selection'");
  assert.equal(await page.$eval('.shell-selection-destination code', (e) => e.textContent), directory);
  const editedMarker = join(directory, 'edited.txt');
  await page.$eval('[aria-label="Selected commands"]', (e) => { const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(e, "printf '%s' 'EDITED' > edited.txt"); e.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.click(runButton); await page.waitForSelector('.shell-selection-dialog', { hidden: true });
  await wait(async () => { try { return await readFile(editedMarker, 'utf8') === 'EDITED'; } catch { return false; } }, 'edited command');
  await wait(async () => (await destination()).state === 'ready', 'ready after edit');

  phase = 'busy process and unfinished Shell draft are blocked';
  send('sleep 2\r'); await wait(async () => (await destination()).state === 'blocked', 'busy Shell');
  await preview("printf '%s' 'MUST_NOT_RUN'"); assert.equal(await page.$eval(runButton, (e) => e.disabled), true); await close();
  await wait(async () => (await destination()).state === 'ready', 'sleep ended');
  send('printf unfinished'); await wait(async () => (await destination()).state === 'blocked', 'Shell draft');
  await preview("printf '%s' 'MUST_NOT_RUN'"); assert.equal(await page.$eval(runButton, (e) => e.disabled), true); await close();
  phase = 'clearing a draft restores an empty prompt without pressing Enter';
  send('\x15'); await wait(async () => (await destination()).state === 'ready', 'Ctrl+U restores readiness');
  await preview("printf '%s' 'RECOVERED' > recovered.txt");
  assert.equal(await page.$eval(runButton, (e) => e.disabled), false, 'Run is enabled after clearing the Shell draft');
  await page.screenshot({ path: `/tmp/aw-shell-ready-recovered-${backend}.png` });
  await page.click(runButton); await page.waitForSelector('.shell-selection-dialog', { hidden: true });
  await wait(async () => { try { return await readFile(join(directory, 'recovered.txt'), 'utf8') === 'RECOVERED'; } catch { return false; } }, 'execution at the recovered prompt');
  await wait(async () => (await destination()).state === 'ready', 'ready after recovered execution');
  send('draft'); await wait(async () => (await destination()).state === 'blocked', 'draft before moving cursor');
  send('\x01'); await delay(100); assert.equal((await destination()).state, 'blocked', 'moving to the beginning does not make a nonempty draft ready');
  send('\x05' + '\x7f'.repeat(5)); await wait(async () => (await destination()).state === 'ready', 'Backspace restores readiness');
  send('\x1b[200~line one\nline two\x1b[201~'); await wait(async () => (await destination()).state === 'blocked', 'multiline draft remains blocked');
  send('\x03'); await wait(async () => (await destination()).state === 'ready', 'draft cancelled');

  phase = 'nested Shell directory and foreground REPL detection';
  send('/bin/bash --noprofile --norc\r'); await wait(async () => (await destination()).state === 'ready', 'nested Bash prompt');
  send(`cd ${quote(project)}\r`); await wait(async () => { const t = await destination(); return t.state === 'ready' && t.cwd === project; }, 'nested Shell actual directory');
  await preview("printf '%s\\n' 'nested shell'");
  assert.equal(await page.$eval('.shell-selection-destination code', (e) => e.textContent), project); await close();
  send('exit\r'); await wait(async () => { const t = await destination(); return t.state === 'ready' && t.cwd === directory; }, 'parent Bash restored');
  send("python3 -c \"import sys,time;sys.stdout.write('\\x1b[?2004h');sys.stdout.flush();time.sleep(2)\"\r");
  await wait(async () => (await destination()).state === 'blocked', 'REPL despite bracketed paste');
  await preview("printf '%s' 'MUST_NOT_RUN'"); assert.equal(await page.$eval(runButton, (e) => e.disabled), true); await close();
  await wait(async () => (await destination()).state === 'ready', 'REPL exited');

  phase = 'stale preview requires a second review and never sends';
  await preview("printf '%s' 'MUST_NOT_RUN'");
  send(`cd ${quote(project)}\r`); await wait(async () => (await destination()).cwd === project && (await destination()).state === 'ready', 'directory changed');
  await page.click(runButton); await page.waitForSelector('.shell-selection-dialog [role="alert"]');
  assert.match(await page.$eval('.shell-selection-dialog [role="alert"]', (e) => e.textContent), /changed/i);
  assert.equal(await page.$eval('.shell-selection-destination code', (e) => e.textContent), project); await close();

  phase = 'server deduplication, invalid text and authentication';
  await wait(async () => (await destination()).state === 'ready', 'ready for API tests');
  const target = await destination(), once = join(project, 'selection-once.txt');
  const body = { requestId: randomUUID(), target, content: `printf '%s\\n' 'ONCE' >> ${quote(once)}` };
  const responses = await Promise.all([post(body), post(body)]); for (const r of responses) assert.equal(r.status, 200, await r.text());
  await wait(async () => { try { return await readFile(once, 'utf8') === 'ONCE\n'; } catch { return false; } }, 'exactly once');
  assert.equal((await post({ ...body, content: 'different' })).status, 409);
  assert.equal((await post({ ...body, requestId: randomUUID(), content: '\x1b[31m' })).status, 400);
  assert.equal((await post({ ...body, requestId: randomUUID(), content: 'x'.repeat(65537) })).status, 400);
  assert.equal((await fetch(endpoint.replace(/token=[^&]+/, 'token=incorrect'))).status, 401);

  phase = 'small viewport and unchanged native agent';
  await page.setViewport({ width: 900, height: 620 }); await preview("printf '%s\\n' 'small viewport'");
  const bounds = await page.$eval('.shell-selection-dialog', (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: innerWidth, h: innerHeight }; });
  assert.ok(bounds.left >= 0 && bounds.top >= 0 && bounds.right <= bounds.w && bounds.bottom <= bounds.h);
  await close();
  assert.deepEqual(dialogs, []); assert.deepEqual(errors, []);
  const after = await nativeEvents();
  assert.equal(after.filter((e) => e.kind === (statePath ? 'tty.start' : 'start')).length, native.filter((e) => e.kind === (statePath ? 'tty.start' : 'start')).length);
  if (nativeBefore) assert.equal(await readFile(statePath, 'utf8'), nativeBefore);
  assert.equal((await readFile(marker, 'utf8')).split('\n').filter(Boolean).length, 10, 'cancel/preview never reexecutes');
  console.log(`Shell selection browser passed (${backend}): exact 5/6/10/30-line/Unicode/quoted/continued/soft-wrapped extraction; native mouse mode; themed editable review; cancel/Escape; real Bash execution and auto expansion; actual cwd; busy/draft/stale guards; duplicate requests execute once; validation/auth; small viewport; unchanged native agent.`);
} catch (error) {
  await page.screenshot({ path: `/tmp/aw-shell-selection-failure-${backend}.png` }).catch(() => undefined);
  throw new Error(`Shell selection phase: ${backend} ${phase}`, { cause: error });
} finally { socket?.close(); await browser.close(); }
