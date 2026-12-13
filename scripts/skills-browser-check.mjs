// Temporary native profiles only. File creation never reaches real user skills.
import assert from "node:assert/strict";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, logPath, project } = JSON.parse(process.argv[2]);
assert.ok(project.startsWith('/tmp/aw-'));
const root = dirname(project), backend = statePath ? 'codex' : 'claude', nativeId = `${statePath ? '0' : '1'}0000000-0000-4000-8000-000000000002`;
// Give this fixture its own repository boundary; /tmp itself may be a repo.
await promisify(execFile)('git', ['init', '--quiet', root]);
const api = async (path, method = 'GET', body) => {
  const response = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}token=${token}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  assert.equal(response.status, 200, await response.clone().text()); return response.json();
};
await api('/api/prompts', 'POST', { title: 'Preserved prompt', content: 'Keep the original prompt library.' });
const prompts = await api('/api/prompts');
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1680, height: 1050 }, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = []; page.on('pageerror', (error) => errors.push(error.message));
await page.evaluateOnNewDocument(() => {
  window.__skillInputs = []; const Native = window.WebSocket;
  window.WebSocket = class extends Native { send(data) { const message = JSON.parse(data); if (message.type === 'terminal.input' || message.type === 'shell.input') window.__skillInputs.push(message); return super.send(data); } };
});
const trigger = '.native-agent-controls [aria-label="Skill library"]', panel = '.native-skill-library', promptTrigger = '.native-agent-controls [aria-label="Prompt library"]';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (selector) => page.$eval(selector, (element) => element.textContent);
async function fill(selector, value) { await page.click(selector); await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); if (value) await page.keyboard.type(value); }
async function open() { await page.bringToFront(); await page.hover('.native-session-heading h2'); await wait(200); await page.hover(trigger); await page.waitForSelector(panel); await page.waitForFunction(() => document.querySelector('.native-skill-library [aria-label="Native skills"]')?.getAttribute('aria-busy') === 'false'); }
async function clickText(selector, value) { await page.$$eval(selector, (items, value) => { const item = items.find((element) => element.textContent === value); if (!item) throw new Error(`Missing button ${value}`); item.click(); }, value); }
let phase = 'native session and separate toolbar entries';
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}&session=${nativeId}`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === 'running');
  await page.waitForSelector(`${trigger}:not(:disabled)`);
  const task = (await api('/api/tasks')).find((task) => task.backendId === backend && task.agentSessionId === nativeId); assert.ok(task);
  const url = `/api/sessions/${task.id}/skills`;
  const before = await api(url); assert.deepEqual(before.skills, []);
  assert.equal(before.locations.length, 1); assert.equal(before.locations[0].scope, 'personal');
  assert.ok(before.locations.every((location) => location.directory.startsWith(root + '/')), `discovery remains in the test profiles: ${JSON.stringify({ root, cwd: task.worktreePath, locations: before.locations })}`);
  const order = await page.$$eval('.native-agent-controls > button', (items) => items.map((element) => element.textContent));
  assert.ok(order.indexOf('Skills') >= 0 && order.indexOf('Skills') < order.indexOf('Prompts'));
  await page.focus('.native-terminal-surface .xterm-helper-textarea'); const terminal = await page.$('.native-terminal-surface .xterm-helper-textarea');
  await open(); assert.equal(await terminal.evaluate((element) => element === document.activeElement), true);
  await page.hover(`${panel} > header`); await wait(250); assert.ok(await page.$(panel));

  phase = 'new personal skill with English template and exact native file';
  await clickText(`${panel} > header button`, '+ New skill'); await page.waitForSelector('[name="skill-name"]');
  assert.equal(await page.$eval('[name="skill-title"]', (element) => element.value), '');
  assert.equal(await page.$eval('[name="skill-name"]', (element) => element.value), '');
  assert.ok((await text('.skill-destination')).includes(before.locations.find((location) => location.scope === 'personal' && location.primary).directory));
  const emptyEnglish = await page.$eval('[aria-label="Skill instructions"]', (element) => element.value);
  assert.ok(emptyEnglish.includes('## Goal'));
  assert.ok(emptyEnglish.split('\n').every((line) => !line.trim() || line.startsWith('## ')));
  await fill('[name="skill-name"]', 'quick-check'); await fill('[name="skill-description"]', 'Use when checking a sample task.');
  assert.equal(await page.$eval('.native-skill-editor button[type="submit"]', (element) => element.disabled), true, 'new skill requires a user-supplied title');
  await fill('[name="skill-title"]', 'Quick check');
  assert.equal(await page.$('[aria-label="Template language"]'), null);
  const description = 'Use when checking a sample task.\n中文说明 "保留原文"。';
  phase = 'required description stays visible and is never silently truncated';
  await fill('[name="skill-description"]', ''); await clickText('.native-skill-editor button', 'Edit generated SKILL.md');
  assert.equal(await page.$('[aria-label="Skill source"]'), null);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'skill-description');
  await fill('[name="skill-description"]', '   '); await clickText('.native-skill-editor button', 'Edit generated SKILL.md');
  await page.waitForSelector(`${panel} [role="alert"]`);
  assert.equal(await page.$('[aria-label="Skill source"]'), null);
  const longDescription = '中'.repeat(1025); await fill('[name="skill-description"]', longDescription);
  assert.equal(await page.$eval('[name="skill-description"]', (element) => element.value), longDescription);
  assert.equal(await page.$eval('.native-skill-editor button[type="submit"]', (element) => element.disabled), true);
  assert.ok((await text('.native-skill-editor')).includes('1025 / 1024'));
  await fill('[name="skill-description"]', description);
  await fill('[aria-label="Skill instructions"]', 'Custom instructions.\n自定义内容。');
  assert.equal(await page.$eval('[aria-label="Skill instructions"]', (element) => element.value), 'Custom instructions.\n自定义内容。');
  await page.hover('.native-session-heading h2'); await wait(250); assert.ok(await page.$('[name="skill-name"]'), 'editing remains open after leaving');
  await page.click('.native-skill-editor button[type="submit"]'); await page.waitForSelector('[aria-label="Edit skill quick-check"]');
  const personal = (await api(url)).skills.find((skill) => skill.name === 'quick-check'); assert.ok(personal.path.startsWith(root + '/'));
  assert.ok(personal.path.endsWith('/skills/quick-check/SKILL.md')); assert.equal(await readFile(personal.path, 'utf8'), personal.content);
  assert.ok(personal.content.startsWith('---\nname: "quick-check"\ndescription:'));
  assert.equal(personal.title, 'Quick check'); assert.ok(personal.content.includes('\n# Quick check\n\nCustom instructions.'));
  assert.equal(personal.description, description, 'mixed-language multiline description is saved exactly as entered');

  phase = 'invalid raw description preserves the draft and points to its YAML field';
  await page.click('[aria-label="Edit skill quick-check"]'); await page.waitForSelector('[aria-label="Skill source"]');
  const invalid = personal.content.replace(/^description:.*$/m, 'description: ""');
  await fill('[aria-label="Skill source"]', invalid); await page.click('.native-skill-editor button[type="submit"]');
  await page.waitForSelector(`${panel} [role="alert"]`);
  assert.ok((await text(`${panel} [role="alert"]`)).includes('YAML header'));
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Skill source');
  assert.equal(await page.$eval('[aria-label="Skill source"]', (element) => element.value), invalid);
  assert.equal(await readFile(personal.path, 'utf8'), personal.content);
  await fill('[aria-label="Skill source"]', personal.content); await page.click('.native-skill-editor button[type="submit"]');
  await page.waitForSelector('[aria-label="Edit skill quick-check"]');

  phase = 'stale edit retains the draft and preserves externally changed files';
  await page.click('[aria-label="Edit skill quick-check"]'); await page.waitForSelector('[aria-label="Skill source"]');
  assert.equal(await page.$eval('[aria-label="Skill source"]', (element) => element.value), personal.content);
  assert.equal(await page.$eval('[name="skill-name"]', (element) => element.readOnly), true);
  const changed = personal.content + '\nExternal sample update.\n'; await writeFile(personal.path, changed);
  const edited = personal.content.replace('description:', 'disable-model-invocation: true\ndescription:').replace('# Quick check', '# Detailed check')
    + '\nReviewed edit.\n' + Array.from({ length: 50 }, (_, index) => `Preview line ${index}: 中文说明 <text> & exact content.\n`).join('');
  await fill('[aria-label="Skill source"]', edited); await page.click('.native-skill-editor button[type="submit"]');
  await page.waitForSelector(`${panel} [role="alert"]`); assert.ok((await text(`${panel} [role="alert"]`)).includes('changed'));
  assert.equal(await readFile(personal.path, 'utf8'), changed); assert.equal(await page.$eval('[aria-label="Skill source"]', (element) => element.value), edited);
  await clickText('.native-skill-editor footer button', 'Cancel'); await clickText(`${panel} > header button`, 'Refresh');
  await page.waitForFunction(() => document.querySelector('.native-skill-library [aria-label="Native skills"]')?.getAttribute('aria-busy') === 'false');
  await page.click('[aria-label="Edit skill quick-check"]'); await fill('[aria-label="Skill source"]', edited);
  await page.click('.native-skill-editor button[type="submit"]'); await page.waitForSelector('[aria-label="Edit skill quick-check"]');
  assert.equal(await readFile(personal.path, 'utf8'), edited);
  assert.equal((await api(url)).skills.find((skill) => skill.name === 'quick-check').title, 'Detailed check');

  phase = 'personal-only scope, Chinese text and advanced SKILL.md editing';
  await clickText(`${panel} > header button`, '+ New skill'); await page.waitForSelector('[name="skill-name"]');
  assert.equal(await page.$('[aria-label="Skill scope"]'), null, 'project scope is not offered');
  const emptyChinese = await page.$eval('[aria-label="Skill instructions"]', (element) => element.value);
  assert.ok(emptyChinese.includes('## Goal'));
  assert.equal(await page.$('[aria-label="Template language"]'), null);
  assert.ok(emptyChinese.split('\n').every((line) => !line.trim() || line.startsWith('## ')));
  await fill('[name="skill-title"]', '项目检查'); await fill('[name="skill-name"]', 'project-check'); await fill('[name="skill-description"]', '检查项目改动时使用。');
  await fill('[aria-label="Skill instructions"]', '## 用户章节\n\n保持原文，不转换语言。\n');
  await clickText('.native-skill-editor button', 'Edit generated SKILL.md'); await page.waitForSelector('[aria-label="Skill source"]');
  const generated = await page.$eval('[aria-label="Skill source"]', (element) => element.value); assert.ok(generated.includes('## 用户章节\n\n保持原文，不转换语言。'));
  await page.click('.native-skill-editor button[type="submit"]'); await page.waitForSelector('[aria-label="Edit skill project-check"]');
  const projectSkill = (await api(url)).skills.find((skill) => skill.name === 'project-check');
  assert.equal(projectSkill.path, join(before.locations[0].directory, 'project-check', 'SKILL.md'));
  assert.equal(await readFile(projectSkill.path, 'utf8'), generated);
  assert.ok(generated.includes('\n# 项目检查\n')); assert.equal(projectSkill.title, '项目检查');

  phase = 'full native skill preview matches Prompts, stays open, scrolls and never inserts';
  const preview = '.prompt-library-preview[aria-label^="Skill preview:"]';
  await page.hover('[aria-label="Edit skill quick-check"]'); await page.waitForSelector(preview, { visible: true });
  assert.equal(await text(`${preview} > strong`), 'Full skill'); assert.equal(await text(`${preview} > div`), edited);
  assert.equal(await text('.native-skill-row strong'), '项目检查');
  const bounds = await page.$eval(preview, (element) => {
    const a = element.getBoundingClientRect(), b = document.querySelector('.native-skill-library').getBoundingClientRect(), style = getComputedStyle(element);
    return { left: a.left, right: a.right, top: a.top, bottom: a.bottom, panelLeft: b.left, font: style.fontSize, background: style.backgroundImage };
  });
  assert.ok(bounds.right <= bounds.panelLeft - 10 && bounds.left >= 12 && bounds.top >= 12 && bounds.bottom <= 1038);
  assert.equal(bounds.font, '15px'); assert.ok(bounds.background.includes('gradient'));
  await page.hover(`${preview} > div`); await wait(250); assert.ok(await page.$(panel)); assert.ok(await page.$(preview));
  await page.mouse.down(); await page.mouse.move(bounds.left + 20, bounds.top + 60, { steps: 5 }); await page.mouse.up(); await wait(250);
  assert.ok(await page.evaluate(() => (window.getSelection()?.toString().length ?? 0) > 0), 'skill preview text stays selectable');
  assert.ok(await page.$(panel)); await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.mouse.wheel({ deltaY: 350 }); await page.waitForFunction(() => document.querySelector('.prompt-library-preview > div')?.scrollTop > 0);
  await page.hover('[aria-label="Edit skill project-check"]');
  await page.waitForFunction((content) => document.querySelector('.prompt-library-preview > div')?.textContent === content, {}, generated);
  await page.hover(`${panel} > header`); await page.waitForSelector(preview, { hidden: true });
  await page.focus('[aria-label="Edit skill quick-check"]'); await page.waitForSelector(preview, { visible: true });
  await page.keyboard.press('Escape'); await page.waitForSelector(panel, { hidden: true }); assert.equal(await page.$(preview), null);
  await open(); await page.hover('[aria-label="Edit skill quick-check"]'); await page.waitForSelector(preview, { visible: true });
  await page.screenshot({ path: `/tmp/aw-native-skills-${backend}.png` });
  await page.hover('.native-session-heading h2'); await page.waitForSelector(panel, { hidden: true });
  assert.equal(await page.$(preview), null);
  phase = 'Prompts retain their original data and names';
  await page.hover(promptTrigger); await page.waitForSelector('[aria-label="Insert Preserved prompt"]');
  assert.equal(await text('.prompt-library-panel h3'), 'Prompt library');
  await page.click('[aria-label="Close prompt library"]'); await page.waitForSelector('.prompt-library-panel', { hidden: true });
  assert.deepEqual(await api('/api/prompts'), prompts);
  const initialInputs = await page.evaluate(() => window.__skillInputs.filter((item) => !/^\x1b\[[\d;?$]*[A-Za-z]$|^\x1b\]/.test(item.data)));
  assert.deepEqual(initialInputs, [], 'writing skill forms must not send their text to either terminal');

  phase = 'Skills are managed as native files, with no Use or insertion action';
  await open();
  assert.equal(await page.$$eval('.native-skill-row button', (buttons) => buttons.some((button) => button.textContent === 'Use')), false);
  assert.deepEqual(await api('/api/prompts'), prompts); assert.deepEqual(errors, []);
  await page.hover('.native-session-heading h2'); await page.waitForSelector(panel, { hidden: true });

  phase = 'existing native Skills gateway works without the new title metadata';
  const compatible = await browser.newPage(); await compatible.setRequestInterception(true);
  compatible.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/health') void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, features: { nativeSkills: 1 } }) });
    else if (new URL(request.url()).pathname === url) void (async () => {
      const result = await fetch(request.url()).then((response) => response.json());
      for (const skill of result.skills) { if (skill.name === 'project-check') skill.title = 'Incorrect description-derived label'; else delete skill.title; }
      result.locations.push({ id: 'legacy-project', directory: project + '/.agents/skills', scope: 'project', primary: true });
      result.skills.push({ ...result.skills[0], id: 'legacy-project:hidden', locationId: 'legacy-project', scope: 'project', name: 'hidden-project', title: 'Hidden project skill' });
      if (backend === 'codex') {
        result.locations.push({ id: 'legacy-shared', directory: root + '/.agents/skills', scope: 'personal', primary: true });
        result.skills.push({ ...result.skills[0], id: 'legacy-shared:hidden', locationId: 'legacy-shared', name: 'hidden-shared', title: 'Hidden shared skill' });
      }
      if (backend === 'codex') for (const location of result.locations) if (location.scope === 'personal') location.primary = /\/\.agents\/skills$/.test(location.directory);
      await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(result) });
    })(); else void request.continue();
  });
  await compatible.goto(`${base}/?token=${token}&backend=${backend}&session=${nativeId}`, { waitUntil: 'networkidle0' });
  await compatible.waitForSelector(`${trigger}:not(:disabled)`); await compatible.hover(trigger);
  await compatible.waitForSelector('[aria-label="Edit skill project-check"]');
  assert.equal(await compatible.$('[aria-label="Edit skill hidden-project"]'), null);
  assert.equal(await compatible.$('[aria-label="Edit skill hidden-shared"]'), null);
  assert.ok((await compatible.$eval(panel, (element) => element.textContent)).includes('项目检查'));
  assert.equal(await compatible.$eval('[aria-label="Delete skill project-check"]', (element) => element.disabled), true, 'older gateways cannot expose an unsupported delete action');
  await compatible.hover('[aria-label="Edit skill project-check"]');
  await compatible.waitForSelector('[aria-label="Skill preview: 项目检查"]', { visible: true });
  await compatible.$$eval('.native-skill-library > header button', (buttons) => buttons.find((button) => button.textContent === '+ New skill').click());
  assert.ok((await compatible.$eval('.skill-destination', (element) => element.textContent)).includes(before.locations.find((location) => location.scope === 'personal' && location.primary).directory), 'native profile remains the default even with an older gateway');
  await compatible.close();

  phase = 'Del reviews the exact directory; Cancel and Escape never remove files';
  const skillDirectory = dirname(projectSkill.path), supportPath = join(skillDirectory, 'references', 'guide.md');
  await mkdir(dirname(supportPath)); await writeFile(supportPath, 'Temporary supporting file.');
  const deletionRequests = []; page.on('request', (request) => { if (request.method() === 'DELETE') deletionRequests.push(new URL(request.url()).pathname); });
  const dialog = 'dialog.library-delete-dialog[open]';
  async function reviewDelete() {
    if (!await page.$(panel)) await open();
    await page.click('[aria-label="Delete skill project-check"]'); await page.waitForSelector(dialog, { visible: true });
    await page.waitForFunction(() => [...document.querySelectorAll('dialog.library-delete-dialog button')].some((button) => button.textContent === 'Delete skill' && !button.disabled));
  }
  await page.evaluate(() => { window.__skillInputs = []; });
  await reviewDelete();
  assert.equal(await text(`${dialog} h2`), 'Delete skill?'); assert.equal(await text(`${dialog} .modal-body code`), skillDirectory);
  assert.ok((await text(`${dialog} .modal-body`)).includes('all supporting files'));
  assert.ok((await text(`${dialog} .modal-body`)).includes('2 files · 1 subfolders'));
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel');
  await wait(250); assert.ok(await page.$(panel)); assert.equal(deletionRequests.length, 0);
  await clickText(`${dialog} footer button`, 'Cancel'); await page.waitForSelector(dialog, { hidden: true });
  assert.equal(await readFile(projectSkill.path, 'utf8'), generated); assert.equal(await readFile(supportPath, 'utf8'), 'Temporary supporting file.');
  await reviewDelete(); await page.keyboard.press('Escape'); await page.waitForSelector(dialog, { hidden: true });
  assert.equal(deletionRequests.length, 0); await lstat(skillDirectory);

  phase = 'changed directory blocks deletion; fresh confirmation removes only this skill';
  await reviewDelete(); await writeFile(supportPath, 'Changed while confirmation was open.');
  await clickText(`${dialog} footer button`, 'Delete skill'); await page.waitForSelector(`${dialog} [role="alert"]`);
  assert.ok((await text(`${dialog} [role="alert"]`)).includes('changed')); await lstat(skillDirectory);
  await clickText(`${dialog} footer button`, 'Cancel'); await page.waitForSelector(dialog, { hidden: true });
  await reviewDelete(); await page.screenshot({ path: `/tmp/aw-skill-delete-confirm-${backend}.png` });
  await clickText(`${dialog} footer button`, 'Delete skill'); await page.waitForSelector(dialog, { hidden: true });
  await page.waitForSelector('[aria-label="Edit skill project-check"]', { hidden: true });
  await assert.rejects(lstat(skillDirectory), { code: 'ENOENT' });
  await lstat(dirname(skillDirectory)); assert.equal(deletionRequests.length, 2);
  const remaining = (await api(url)).skills; assert.equal(remaining.filter((skill) => skill.name === 'quick-check').length, 1);
  assert.equal(await readFile(personal.path, 'utf8'), edited); assert.deepEqual(await api('/api/prompts'), prompts);
  assert.equal(await page.evaluate(() => window.__skillInputs.some((item) => item.type === 'shell.input' || item.data === '\r' || item.data.startsWith('\x1b[200~'))), false);
  assert.deepEqual(errors, []);

  phase = 'complete pasted SKILL.md keeps its original header and body';
  await open(); await clickText(`${panel} > header button`, '+ New skill');
  await page.waitForSelector('[name="skill-name"]'); await fill('[name="skill-name"]', 'pasted-check');
  const fullDocument = '---\nname: pasted-check\ndescription: "原始描述，不使用外层表单值"\ndisable-model-invocation: true\n---\n\n# 原始标题\n\n用户完整的 Skill 内容。\n';
  await fill('[aria-label="Skill instructions"]', fullDocument);
  await page.waitForFunction(() => document.querySelector('.native-skill-editor [role="status"]')?.textContent?.includes('Complete SKILL.md detected'));
  assert.equal(await page.$eval('[name="skill-title"]', (element) => element.value), ''); assert.equal(await page.$('[name="skill-description"]'), null);
  assert.equal(await page.$eval('.native-skill-editor button[type="submit"]', (element) => element.disabled), false);
  await page.click('.native-skill-editor button[type="submit"]'); await page.waitForSelector('[aria-label="Edit skill pasted-check"]');
  const imported = (await api(url)).skills.find((skill) => skill.name === 'pasted-check');
  assert.equal(imported.content, fullDocument); assert.equal(await readFile(imported.path, 'utf8'), fullDocument);
  assert.equal(imported.title, '原始标题'); assert.equal(imported.description, '原始描述，不使用外层表单值');

  phase = 'explicit Display title survives a complete pasted file, edit and reload';
  await clickText(`${panel} > header button`, '+ New skill'); await page.waitForSelector('[name="skill-title"]');
  await fill('[name="skill-title"]', '我指定的标题 My chosen title'); await fill('[name="skill-name"]', 'pasted-custom-title');
  const customDocument = fullDocument.replace('name: pasted-check', 'name: pasted-custom-title');
  await fill('[aria-label="Skill instructions"]', customDocument);
  assert.equal(await page.$eval('[name="skill-title"]', (element) => element.value), '我指定的标题 My chosen title');
  await page.click('.native-skill-editor button[type="submit"]'); await page.waitForSelector('[aria-label="Edit skill pasted-custom-title"]');
  const customSaved = (await api(url)).skills.find((skill) => skill.name === 'pasted-custom-title');
  assert.equal(customSaved.title, '我指定的标题 My chosen title');
  assert.equal(customSaved.content, customDocument.replace('# 原始标题', '# 我指定的标题 My chosen title'));
  assert.equal(await readFile(customSaved.path, 'utf8'), customSaved.content);
  await page.click('[aria-label="Edit skill pasted-custom-title"]'); await page.waitForSelector('[aria-label="Skill source"]');
  await fill('[name="skill-title"]', 'Updated display title 修改标题');
  const renamedContent = customSaved.content.replace('# 我指定的标题 My chosen title', '# Updated display title 修改标题');
  assert.equal(await page.$eval('[aria-label="Skill source"]', (element) => element.value), renamedContent);
  await page.click('.native-skill-editor button[type="submit"]'); await page.waitForSelector('[aria-label="Edit skill pasted-custom-title"]');
  assert.equal(await readFile(customSaved.path, 'utf8'), renamedContent);
  await page.reload({ waitUntil: 'networkidle0' }); await page.waitForSelector(`${trigger}:not(:disabled)`); await open();
  await page.waitForSelector('[aria-label="Edit skill pasted-custom-title"]');
  assert.ok((await page.$eval('[aria-label="Edit skill pasted-custom-title"]', (element) => element.closest('article').querySelector('strong').textContent)).includes('Updated display title 修改标题'));

  phase = 'old gateway capability does not expose a broken Skills action';
  const old = await browser.newPage(); await old.setRequestInterception(true);
  old.on('request', (request) => { if (new URL(request.url()).pathname === '/api/health') void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }); else void request.continue(); });
  await old.goto(`${base}/?token=${token}&backend=${backend}&session=${nativeId}`, { waitUntil: 'networkidle0' });
  await old.waitForSelector(trigger); assert.equal(await old.$eval(trigger, (element) => element.disabled), true);
  assert.equal(await old.$eval(promptTrigger, (element) => element.disabled), false); await old.close();
  console.log(`Native Skills browser passed (${backend}): no preinstalled entries, no language selector or text conversion, explicit titles preserved through full-document import/edit/reload, exact native files, shared full-text hover preview with scrolling and selection, YAML editing, stale edit protection, no Use button or CLI insertion, no Shell input, preserved Prompts and old-gateway gating.`);
} catch (error) {
  await page.screenshot({ path: `/tmp/aw-native-skills-failure-${backend}.png` }).catch(() => undefined);
  throw new Error(`Native Skills phase: ${phase}`, { cause: error });
} finally { await browser.close(); }
