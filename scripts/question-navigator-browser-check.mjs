// Run with either isolated native smoke harness; never attach a real agent.
import { selectWorkspaceView } from "./workspace-views.mjs";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, logPath, home, project } = JSON.parse(process.argv[2]);
assert.ok(project.startsWith("/tmp/aw-"));
const backend = statePath ? "codex" : "claude";
const sessionId = `${statePath ? "0" : "1"}0000000-0000-4000-8000-000000000003`;
const transcript = statePath ? JSON.parse(await readFile(statePath, "utf8")).threads.find((thread) => thread.id === sessionId).path
  : join(home, "projects", project.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
const original = await readFile(transcript, "utf8");
if (!statePath) await writeFile(transcript, Array.from({ length: 36 }, (_, index) => JSON.stringify({ type: "user", sessionId, uuid: `hover-question-${index}`, cwd: project,
  timestamp: new Date().toISOString(), message: { role: "user", content: index === 3 ? "Full sample question with multiple lines.\n第二行：检查目录的完整问题预览。\n".repeat(16) : `Fictional question ${index}: explain this sample change.` } })).join("\n") + "\n");
const events = async () => (await readFile(statePath ? `${statePath}.log` : logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const starts = async () => (await events()).filter((event) => event.kind === (statePath ? "tty.start" : "start")).length;
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1600, height: 960, hasTouch: true }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = []; page.on("pageerror", (error) => errors.push(error.message));
const toggle = '[aria-label="Question navigator"]', panel = '.terminal-question-panel', input = '.native-terminal-surface .xterm-helper-textarea';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function outside() { await page.hover('.native-session-heading h2'); }
async function closed() { await page.waitForSelector(panel, { hidden: true }); }
async function staysOpen() { await wait(350); assert.ok(await page.$(panel), 'the hovered region must remain open'); }
let phase = "native session setup";
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}&session=${sessionId}`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === 'running');
  if (statePath) { await page.focus(input); await page.keyboard.type('AW_QUESTIONS'); await page.keyboard.press('Enter'); }
  const terminal = await page.$(input); assert.ok(terminal);
  phase = "hover opening without taking terminal focus or activating on zoom";
  await page.hover('.terminal-question-actions .terminal-zoom-controls'); assert.equal(await page.$(panel), null);
  await page.focus(input); await page.hover(toggle);
  await page.waitForFunction(() => document.querySelectorAll('.terminal-question-row').length === 36);
  assert.equal(await terminal.evaluate((element) => element === document.activeElement), true);
  const startsBefore = await starts(), historyBefore = await readFile(transcript, 'utf8');
  await page.click(toggle); assert.ok(await page.$(panel), 'the first click after hover must keep the list open');

  phase = "crossing the button gap, holding the list and scrolling";
  const button = await (await page.$(toggle)).boundingBox();
  await page.mouse.move(button.x + button.width / 2, button.y + button.height + 4); await wait(40);
  await page.hover(`${panel} > header`); await staysOpen();
  const row = await page.$('.terminal-question-row:nth-child(4)'); await row.hover();
  await page.waitForSelector('.terminal-question-tooltip');
  phase = "full-question preview is part of the hover region";
  const tooltip = await (await page.$('.terminal-question-tooltip')).boundingBox();
  await page.mouse.move(tooltip.x + tooltip.width + 6, tooltip.y + 20); await wait(40);
  await page.hover('.terminal-question-tooltip > div'); await staysOpen();
  if (await page.$eval('.terminal-question-tooltip > div', (element) => element.scrollHeight > element.clientHeight)) {
    await page.mouse.wheel({ deltaY: 350 });
    await page.waitForFunction(() => document.querySelector('.terminal-question-tooltip > div')?.scrollTop > 0);
  }
  await page.screenshot({ path: `/tmp/aw-question-hover-${backend}.png` });
  await page.hover(`${panel} > header`); await page.hover('.terminal-question-list');
  await page.mouse.wheel({ deltaY: 900 });
  await page.waitForFunction(() => document.querySelector('.terminal-question-list')?.scrollTop > 0); await staysOpen();

  phase = "selecting and jumping, then leaving and returning";
  await page.click('.terminal-question-row:last-child');
  await page.waitForSelector('.terminal-question-row:last-child[aria-current="location"]'); await staysOpen();
  await outside(); await closed();
  await page.hover(toggle); await page.waitForSelector(panel); await page.hover(`${panel} > header`);
  await outside(); await wait(40); await page.hover(`${panel} > header`); await staysOpen();
  await outside(); await closed();

  phase = "keyboard, touch, explicit close and outside dismissal";
  await page.focus(toggle); await page.keyboard.press('Enter'); await page.waitForSelector(panel);
  await page.keyboard.press('Escape'); await closed();
  const target = await (await page.$(toggle)).boundingBox();
  await page.touchscreen.tap(target.x + target.width / 2, target.y + target.height / 2); await staysOpen();
  await page.touchscreen.tap(target.x + target.width / 2, target.y + target.height / 2); await closed();
  await page.hover(toggle); await page.waitForSelector(panel);
  await page.click('[aria-label="Close question navigator"]'); await closed();
  await outside(); await page.hover(toggle); await page.waitForSelector(panel);
  await page.click('.native-session-heading h2'); await closed();
  assert.equal(await starts(), startsBefore, 'hover controls never restart the CLI');
  assert.equal(await readFile(transcript, 'utf8'), historyBefore, 'hover and selecting never submit a new question');
  assert.equal(await terminal.evaluate((element) => element === document.querySelector('.native-terminal-surface .xterm-helper-textarea')), true);
  phase = "reload restores explicitly opened questions without replaying the jump";
  await page.focus(toggle); await page.keyboard.press('Enter');
  await page.waitForSelector('.terminal-question-row:last-child[aria-current="location"]');
  const savedTop = await page.$eval('.terminal-question-list', el => { el.scrollTop = 230; return el.scrollTop; });
  assert.ok(savedTop > 0);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('.terminal-question-row:last-child[aria-current="location"]');
  assert.equal(await page.$eval('.terminal-question-list', el => el.scrollTop), savedTop);
  await page.click('[aria-label="Close question navigator"]'); await closed();
  await outside();
  await page.reload({waitUntil:"networkidle0"});
  await page.waitForSelector(toggle); await closed();
  assert.equal(await readFile(transcript, "utf8"), historyBefore);
  phase = "pending hover timer is cleared when the session view unmounts";
  await page.hover(toggle); await page.waitForSelector(panel); await outside(); await selectWorkspaceView(page, "Board");
  await page.waitForSelector('.session-board'); await wait(250);
  assert.equal(await page.$(panel), null); assert.deepEqual(errors, []);
  console.log(`Question hover passed (${backend}): hover opening, stable button/list/preview transitions, list and preview scrolling, exact question jump, leave/re-entry, keyboard/touch/close controls, preserved CLI/input/history and timer cleanup.`);
} catch (error) {
  await page.screenshot({ path: `/tmp/aw-question-hover-failure-${backend}.png` }).catch(() => undefined);
  throw new Error(`Question hover phase: ${phase}`, { cause: error });
} finally { await browser.close(); await writeFile(transcript, original); }
