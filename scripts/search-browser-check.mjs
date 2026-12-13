// Existing catalog/panel data only; native-smoke harness supplies temporary profiles.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || 'puppeteer-core');
const { base, token, statePath, logPath, project } = JSON.parse(process.argv[2]);
assert.ok(project.startsWith('/tmp/aw-'));
const root = dirname(project), backend = statePath ? 'codex' : 'claude';
const target = `${statePath ? '0' : '1'}0000000-0000-4000-8000-000000000002`;
async function api(path, method = 'GET', body) {
  const response = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}token=${token}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  assert.equal(response.status, 200, await response.clone().text()); return response.json();
}
const catalog = await api(`/api/native-sessions?backendId=${backend}`);
const eventFile = statePath ? `${statePath}.log` : logPath;
const starts = async () => (await readFile(eventFile, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse).filter((event) => event.kind === (statePath ? 'tty.start' : 'start')).length;
const beforeStarts = await starts();
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1680, height: 1050 }, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], requests = []; page.on('pageerror', (error) => errors.push(error.message));
await page.setRequestInterception(true);
page.on('request', (request) => {
  const url = new URL(request.url()); requests.push({ path: url.pathname, method: request.method() });
  if (url.pathname === '/api/native-sessions' && request.method() === 'GET') void (async () => {
    const result = await fetch(request.url()).then((response) => response.json());
    result.sessions = result.sessions.map((session) => session.id === target ? { ...session, displayName: 'Session Alpha', originalDisplayName: 'Native label', firstUserMessage: 'PreviewOnlyRocket 精确预览', summary: 'SummaryOnlyNeedle' } : session);
    await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(result) });
  })(); else void request.continue();
});
await page.evaluateOnNewDocument(() => { window.__searchInputs = []; const Native = window.WebSocket; window.WebSocket = class extends Native { send(data) { const message = JSON.parse(data); if (message.type === 'terminal.input' || message.type === 'shell.input') window.__searchInputs.push(message); return super.send(data); } }; });
async function fill(selector, value) { await page.click(selector); await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); if (value) await page.type(selector, value, { delay: 2 }); }
async function results(ids) { await page.waitForFunction((ids) => JSON.stringify([...document.querySelectorAll('.native-session-list [data-session-id]')].map((item) => item.dataset.sessionId).sort()) === JSON.stringify([...ids].sort()), {}, ids); }
let phase = 'literal keyword filtering of already available catalog fields';
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}&view=board`, { waitUntil: 'networkidle0' });
  await results(catalog.sessions.map((session) => session.id));
  for (const query of ['previewonlyrocket', 'ALPHA 精确预览', 'SummaryOnlyNeedle', 'native label']) {
    await fill('[aria-label="Search sessions"]', query); await results([target]);
    assert.equal(await page.$$eval('.session-board-card', (items) => items.length), 1);
  }
  await fill('[aria-label="Search sessions"]', 'not-in-available-data'); await results([]);
  await fill('[aria-label="Search sessions"]', ''); await results(catalog.sessions.map((session) => session.id));
  assert.equal(await starts(), beforeStarts, 'keyword filtering must not open or resume any CLI');
  assert.equal(requests.some((request) => request.path === '/api/native-sessions/open'), false);
  assert.equal(requests.some((request) => /search|transcript|history/.test(request.path)), false, 'no history or search endpoint is contacted');

  phase = 'normal session opening and independent Skill/Prompt keyword filters';
  await page.click(`.native-session-list [data-session-id="${target}"] .native-session-row-open`);
  await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === 'running');
  assert.equal(new URL(page.url()).searchParams.get('session'), target);
  const task = (await api('/api/tasks')).find((task) => task.backendId === backend && task.agentSessionId === target);
  const skillUrl = `/api/sessions/${task.id}/skills`, locations = (await api(skillUrl)).locations;
  const location = locations.find((item) => item.scope === 'personal' && item.primary); assert.ok(location.directory.startsWith(root + '/'));
  const skill = await api(skillUrl, 'POST', { locationId: location.id, name: 'content-search-fixture', content: '---\nname: content-search-fixture\ndescription: General sample instructions.\n---\n\n# Unrelated title\n\nSkillBodyNeedle 中文流程\n' });
  await api('/api/prompts', 'POST', { title: 'Unrelated prompt', content: 'PromptBodyNeedle 中文规范\nOther details.' });
  await api('/api/prompts', 'POST', { title: 'Another prompt', content: 'Independent text.' });
  const baseline = await api('/api/prompts'); await page.evaluate(() => { window.__searchInputs = []; });

  await page.hover('.native-agent-controls [aria-label="Skill library"]'); await page.waitForSelector('[aria-label="Search skills"]');
  for (const query of ['中文流程 skillbodyneedle', 'title SkillBodyNeedle']) {
    await fill('[aria-label="Search skills"]', query); await page.waitForSelector('[aria-label="Edit skill content-search-fixture"]');
    assert.equal(await page.$$eval('.native-skill-row', (items) => items.length), 1);
  }
  await fill('[aria-label="Search skills"]', 'missing-body'); await page.waitForFunction(() => document.querySelector('.native-skill-library .prompt-library-list')?.textContent?.includes('No matching skills.'));
  await fill('[aria-label="Search skills"]', ''); await page.waitForSelector('[aria-label="Edit skill content-search-fixture"]');
  assert.equal(await page.$$eval('.native-skill-row button', (buttons) => buttons.some((button) => button.textContent === 'Use')), false);
  await page.click('[aria-label="Close skill library"]');

  await page.hover('.native-agent-controls [aria-label="Prompt library"]'); await page.waitForSelector('[aria-label="Search prompts"]');
  for (const query of ['中文规范 promptbodyneedle', 'unrelated PromptBodyNeedle']) {
    await fill('[aria-label="Search prompts"]', query); await page.waitForSelector('[aria-label="Insert Unrelated prompt"]');
    assert.equal(await page.$$eval('.prompt-library-row', (items) => items.length), 1);
  }
  await fill('[aria-label="Search prompts"]', 'missing-body'); await page.waitForFunction(() => document.querySelector('[aria-label="Saved prompts"]')?.textContent?.includes('No matching prompts.'));
  await fill('[aria-label="Search prompts"]', ''); await page.waitForSelector('[aria-label="Insert Another prompt"]');
  assert.deepEqual(await api('/api/prompts'), baseline); assert.equal((await api(`${skillUrl}/${location.id}/${skill.name}`)).content, skill.content);
  assert.equal(requests.some((request) => /search|transcript|history/.test(request.path)), false);
  assert.equal(await page.evaluate(() => window.__searchInputs.some((message) => message.type === 'shell.input' || message.data === '\r' || message.data.startsWith('\x1b[200~'))), false);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: `/tmp/aw-keyword-search-${backend}.png` });
  console.log(`Keyword search passed (${backend}): existing catalog fields/previews/summary, case-insensitive Chinese/English AND keywords, clearing/no match, Board/sidebar agreement, no transcript requests or session opens, full loaded Skill/Prompt text, no Use button, unchanged data and no terminal input.`);
} catch (error) { await page.screenshot({ path: `/tmp/aw-keyword-search-failure-${backend}.png` }).catch(() => undefined); throw new Error(`Keyword search phase: ${phase}`, { cause: error }); }
finally { await browser.close(); }
