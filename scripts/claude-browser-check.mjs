// Run with AGENT_WORKBENCH_BROWSER_CHECK through claude-smoke.mjs.
import { selectWorkspaceView } from "./workspace-views.mjs";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, home, project, second, logPath } = JSON.parse(process.argv[2]);
const id = (n) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const file = (cwd, n) => join(home, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${id(n)}.jsonl`);
const nativeBefore = await readFile(file(second, 2), "utf8");
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1680, height: 1050 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
await browser.defaultBrowserContext().overridePermissions(base, ["clipboard-read", "clipboard-write"]);
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], openings = []; let phase = "catalog";
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/api/native-sessions/open")) openings.push(JSON.parse(request.postData())); });
const events = async () => (await readFile(logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const api = async (path, body, method = body ? "POST" : "GET") => {
  const r = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}token=${token}`, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  assert.equal(r.status, 200, await r.clone().text()); return r.json();
};
const clickText = (selector, text) => page.$$eval(selector, (buttons, text) => buttons.find((button) => button.textContent === text)?.click(), text);
async function session(target, sessionId) {
  await target.waitForFunction((sessionId) => document.querySelector('.native-session-heading code')?.textContent === sessionId, {}, sessionId);
  await target.waitForFunction((sessionId) => document.querySelector('.native-session-output .xterm-rows')?.textContent.replace(/\s/g, '').includes(`CLAUDESESSION${sessionId}`), {}, sessionId);
}
try {
  await page.goto(`${base}/?token=${token}&backend=claude`, { waitUntil: "networkidle0" });
  await page.waitForSelector(`.native-session-row[data-session-id="${id(2)}"]`);
  assert.equal(await page.$eval('[aria-label="Agent"]', (el) => el.value), "claude");
  assert.equal(openings.length, 0, "listing must not start or enter a session");
  const starts = (await events()).filter((event) => event.kind === "start").length;
  await page.click(`.native-session-row[data-session-id="${id(2)}"]`); await session(page, id(2));
  assert.equal(openings.at(-1).backendId, "claude"); assert.equal(openings.at(-1).sessionId, id(2));
  assert.equal((await events()).filter((event) => event.kind === "start").length, starts + 1);
  assert.match(await page.title(), /Sample question 2/);

  phase = "reload and shared terminal";
  await page.reload({ waitUntil: "networkidle0" }); await session(page, id(2));
  assert.equal((await events()).filter((event) => event.kind === "start" && event.id === id(2)).length, 1);
  await page.click(`.native-session-row[data-session-id="${id(2)}"] .session-actions-button`);
  const href = await page.$eval('.session-actions-menu a', (a) => a.href);
  assert.equal(new URL(href).searchParams.get("backend"), "claude");
  const target = browser.waitForTarget((target) => target.type() === "page" && target !== page.target() && target.url() === href);
  await page.click('.session-actions-menu a'); const child = await (await target).page(); await session(child, id(2)); await child.close(); await page.bringToFront();
  assert.equal((await events()).filter((event) => event.kind === "start" && event.id === id(2)).length, 1);

  phase = "questions and multiline input";
  await page.click('[aria-label="Question navigator"]'); await page.waitForSelector('.terminal-question-row');
  assert.equal(await page.$$eval('.terminal-question-row', (rows) => rows.length), 1);
  await page.click('.terminal-question-row'); await page.waitForSelector('.terminal-question-row[aria-current="location"]');
  await page.click('[aria-label="Close question navigator"]');
  await page.focus('.native-session-output .xterm-helper-textarea'); await page.keyboard.type("First line");
  await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift"); await page.keyboard.type("Second line");
  assert.ok((await events()).some((event) => event.kind === "input" && event.id === id(2) && event.data === "\n"));
  assert.equal(await readFile(file(second, 2), "utf8"), nativeBefore, "Shift+Enter does not submit");

  phase = "shared prompt library";
  const prompt = await api('/api/prompts', { title: "Claude sample prompt", content: "A sample reusable prompt." });
  await page.click('.native-agent-controls [aria-label="Prompt library"]'); await page.waitForSelector('[aria-label="Insert Claude sample prompt"]');
  await page.click('[aria-label="Copy Claude sample prompt"]');
  await page.waitForFunction(() => document.querySelector('[aria-label="Copy Claude sample prompt"]')?.textContent === 'Copied');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), prompt.content);
  await page.click('[aria-label="Insert Claude sample prompt"]');
  assert.ok((await events()).some((event) => event.id === id(2) && event.data === `\x1b[200~\r${prompt.content}\r\x1b[201~`));
  assert.equal(await readFile(file(second, 2), "utf8"), nativeBefore, "prompt insertion does not submit or rewrite history");

  phase = "independent Shell";
  const cliStarts = (await events()).filter((event) => event.kind === "start").length;
  await page.click('[aria-label="Toggle shell"]'); await page.waitForFunction(() => document.querySelector('.native-project-terminal .terminal-status')?.textContent === "running");
  await page.focus('.native-project-terminal .xterm-helper-textarea'); await page.keyboard.type("printf '\\nCLAUDE_SHELL_SAMPLE_OK\\n'\r");
  await page.waitForFunction(() => document.querySelector('.native-project-terminal .xterm-rows')?.textContent.includes("CLAUDE_SHELL_SAMPLE_OK"));
  assert.equal((await events()).filter((event) => event.kind === "start").length, cliStarts);
  assert.equal(await page.$eval('.native-session-output .xterm-rows', (el) => el.textContent.includes('CLAUDE_SHELL_SAMPLE_OK')), false);
  await page.click('[aria-label="Toggle shell"]');

  phase = "Claude Board, tags and Graph";
  let graph = await api('/api/session-graph?backendId=claude');
  const change = async (operation) => { graph = await api('/api/session-graph', { backendId: "claude", revision: graph.revision, operation }, "PATCH"); };
  await change({ type: "stack.create", name: "Claude sample stack", sessionIds: [id(2), id(3)] });
  await change({ type: "tag.create", name: "Sample tag", color: "#9dbd84" });
  await change({ type: "tags.assign", sessionIds: [id(2), id(3)], tagIds: [graph.tags[0].id] });
  await change({ type: "dependency.add", source: id(2), target: id(3) });
  await page.reload({ waitUntil: "networkidle0" }); await session(page, id(2));
  await selectWorkspaceView(page, "Board"); await page.waitForSelector('.session-board-card');
  await page.click('[aria-label="Expand all Board cards"]');
  await page.waitForSelector(`.session-board-card[data-session-id="${id(2)}"] select:not(:disabled)`);
  await page.select(`.session-board-card[data-session-id="${id(2)}"] select`, "doing");
  await page.waitForSelector(`.session-board-column[data-column="doing"] .session-board-card[data-session-id="${id(2)}"]`);
  await page.waitForSelector(`.session-board-card[data-session-id="${id(2)}"] select:not(:disabled)`);
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForSelector(`.session-board-column[data-column="doing"] .session-board-card[data-session-id="${id(2)}"]`);
  assert.equal(new URL(page.url()).searchParams.get('view'), "board");
  await page.click(`.session-board-card[data-session-id="${id(3)}"] .session-board-card-open`); await session(page, id(3));
  await page.goBack(); await page.waitForSelector('.session-board-card');
  await selectWorkspaceView(page, "Graph"); await page.waitForSelector('.graph-node');
  assert.equal(await page.$$eval('.graph-node', (nodes) => nodes.length), 2);
  await page.waitForSelector(`.graph-edge[data-source="${id(2)}"][data-target="${id(3)}"]`);

  phase = "new Claude session folder selection";
  await page.click('[aria-label="New session"]'); await page.waitForFunction(() => document.querySelector('[aria-label="Folder path"]')?.value.length > 0);
  assert.equal(await page.$eval('[aria-label="Folder path"]', (input) => input.value), homedir());
  await page.click('[aria-label="Folder path"]', { clickCount: 3 }); await page.type('[aria-label="Folder path"]', second); await page.keyboard.press('Enter');
  await page.waitForFunction((path) => document.querySelector('.new-native-session-dialog footer small')?.textContent === path, {}, second);
  await clickText('.new-native-session-dialog footer button', 'Create session');
  await page.waitForFunction(() => !document.querySelector('.new-native-session-dialog'));
  await page.waitForFunction(() => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes('CLAUDE SESSION'));
  const newId = await page.$eval('.native-session-heading code', (el) => el.textContent);
  const newStart = (await events()).find((event) => event.kind === "start" && event.id === newId);
  assert.equal(newStart.cwd, second); assert.deepEqual(newStart.args, ['--session-id', newId]);

  phase = "connection for an existing Claude session";
  await page.click(`.native-session-row[data-session-id="${newId}"] .session-actions-button`);
  await clickText('.session-actions-menu button', 'Connection');
  await page.waitForSelector('.session-action-dialog .network-buttons');
  assert.equal(await page.$('.session-action-dialog .session-model'), null);
  await clickText('.network-buttons button', 'Direct');
  await page.click('.session-network input[type=checkbox]');
  await page.click('.session-action-dialog button[type=submit]');
  await page.waitForSelector('.session-action-dialog', { hidden: true });
  assert.equal((await events()).filter(e => e.kind === 'start' && e.id === newId).length, 1);
  const launch = { network: 'direct' };
  assert.deepEqual((await api('/api/native-sessions/launch-options?backendId=claude&sessionId=' + newId)).launch, launch);
  await page.click('[aria-label="New session"]');
  await page.waitForSelector('.new-session-connection[aria-expanded=false]');
  assert.match(await page.$eval('.new-session-connection', e => e.textContent), /direct/i);
  await page.click('.new-session-connection');
  await page.waitForSelector('.new-native-session-dialog .network-buttons');
  assert.equal(await page.$eval('.network-buttons [aria-pressed=true]', e => e.textContent), 'Direct');
  assert.equal(await page.$('.new-native-session-dialog .session-model'), null);
  await page.click('.new-native-session-dialog [aria-label="Close"]');

  phase = "mobile Claude choice with application cursor keys and no keyboard focus";
  const phone = await browser.newPage();
  await phone.setViewport({ width: 367, height: 720, isMobile: true, hasTouch: true });
  await phone.goto(`${base}/mobile/?token=${token}&backend=claude&session=${newId}`);
  await phone.waitForSelector('.mobile-terminal-keys button:enabled');
  await phone.evaluate(async ({ token, newId }) => {
    const tasks = await (await fetch('/api/tasks?token=' + token)).json();
    const taskId = tasks.find(task => task.agentSessionId === newId).id;
    const socket = new WebSocket('ws://' + location.host + '/ws?token=' + token);
    await new Promise(resolve => socket.addEventListener('open', resolve));
    socket.send(JSON.stringify({ type: 'terminal.input', taskId, data: 'AW_CHOICE\r' }));
    socket.close();
  }, { token, newId });
  const shows = text => phone.waitForFunction(text => document.querySelector('.xterm-rows')?.textContent.includes(text), { timeout: 4500 }, text);
  await shows('> No');
  assert.equal(await phone.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'), false);
  for (const [key, expected] of [['ArrowDown', '> Yes'], ['ArrowUp', '> No'], ['ArrowDown', '> Yes'], ['Enter', 'Confirmed Yes']]) {
    await phone.tap('.mobile-terminal-keys [aria-label="' + key + '"]');
    await shows(expected);
  }
  const input = (await events()).filter(e => e.kind === 'input' && e.id === newId).map(e => e.data);
  assert.deepEqual(input.slice(input.lastIndexOf('AW_CHOICE\r') + 1), ['\x1bOB', '\x1bOA', '\x1bOB', '\r']);
  await phone.close();
  await page.bringToFront();

  phase = "Claude delete menu and confirmation";
  await page.click(`.native-session-row[data-session-id="${id(3)}"] .session-actions-button`); await page.click('.session-delete-action');
  assert.equal(await page.$eval('#session-action-title', (el) => el.textContent), 'Delete Claude session?');
  await clickText('.session-action-dialog footer button', 'Cancel'); await stat(file(project, 3));
  await page.click(`.native-session-row[data-session-id="${id(3)}"] .session-actions-button`); await page.click('.session-delete-action');
  await clickText('.session-action-dialog footer button', 'Delete permanently'); await page.waitForSelector(`.native-session-row[data-session-id="${id(3)}"]`, { hidden: true });
  await assert.rejects(stat(file(project, 3)), { code: 'ENOENT' }); await stat(second);
  assert.equal(await readFile(file(second, 2), "utf8"), nativeBefore);
  assert.ok(openings.every((opening) => opening.backendId === 'claude'));
  assert.deepEqual(errors, []);
  console.log('Claude browser regression passed: native discovery/open/resume, reload, shared PTY/new tabs, question jump, Shift+Enter, Prompt Copy/Insert, independent Shell, Board persistence, Graph/tags, folder-based new sessions and confirmed deletion.');
} catch (error) { console.error(`Claude browser check failed during ${phase}`); throw error; }
finally { await browser.close(); }
