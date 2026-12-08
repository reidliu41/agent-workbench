// Optional hook for claude-local-smoke.mjs: real Claude + local model, private profile.
import assert from "node:assert/strict";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, task } = JSON.parse(process.argv[2]);
const questions = async () => (await (await fetch(`${base}/api/sessions/${task.id}/questions?token=${token}`)).json()).questions;
const before = await questions();
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1680, height: 1050 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(12000);
const errors = []; page.on('pageerror', (error) => errors.push(error.message));
let phase = 'open native Claude';
try {
  await page.evaluateOnNewDocument(() => {
    const Native = window.WebSocket; window.__nativeClaudeInputs = [];
    window.WebSocket = class extends Native { send(data) { const m = JSON.parse(data); if (m.type === 'terminal.input') window.__nativeClaudeInputs.push(m.data); return super.send(data); } };
  });
  await page.goto(`${base}/?token=${token}&backend=claude&session=${task.agentSessionId}`, { waitUntil: 'networkidle0' });
  await page.waitForFunction((id) => document.querySelector('.native-session-heading code')?.textContent === id, {}, task.agentSessionId);
  await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === 'running');
  await page.waitForFunction(() => (document.querySelector('.native-session-output .xterm-rows')?.textContent.length ?? 0) > 30);
  phase = 'question navigation';
  await page.click('[aria-label="Question navigator"]'); await page.waitForSelector('.terminal-question-row');
  assert.equal(await page.$$eval('.terminal-question-row', (rows) => rows.length), before.length);
  for (const index of [...new Set([0, Math.floor(before.length / 2), before.length - 1, ...(before.length > 12 ? [5, 12] : [])])]) {
    const started = performance.now();
    await page.$$eval('.terminal-question-row', (rows, index) => rows[index].click(), index);
    await page.waitForFunction((index) => document.querySelectorAll('.terminal-question-row')[index]?.getAttribute('aria-current') === 'location', {}, index);
    if (before.length > 12 && [5, 12].includes(index)) await page.waitForFunction((index) => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes(`Fictional reply ${index}.`), {}, index);
    console.log(`Native Claude browser question ${index}: ${Math.round(performance.now() - started)}ms`);
  }
  await page.click('[aria-label="Close question navigator"]');
  phase = 'prompt insertion from transcript viewer';
  const r = await fetch(`${base}/api/prompts?token=${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Native Claude sample', content: 'Fictional multiline draft.\nSecond line.' }) }); assert.equal(r.status, 200);
  await page.click('.native-agent-controls [aria-label="Prompt library"]'); await page.waitForSelector('[aria-label="Insert Native Claude sample"]');
  await page.click('[aria-label="Insert Native Claude sample"]'); await page.waitForSelector('.prompt-library-panel', { hidden: true });
  await page.focus('.native-session-output .xterm-helper-textarea'); await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift'); await page.keyboard.type('Unsent final line');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(await questions(), before, 'Prompt insertion and Shift+Enter must leave the conversation unsubmitted');
  const inputs = await page.evaluate(() => window.__nativeClaudeInputs);
  assert.ok(inputs.some((input) => input.includes('\x1b[200~\rFictional multiline draft.\rSecond line.\r\x1b[201~')));
  assert.ok(inputs.includes('\n'));
  assert.deepEqual(errors, []);
  console.log('Real Claude browser passed: exact native resume, classic/fullscreen question jumps, viewer-to-composer Prompt insertion, Shift+Enter and preserved draft/history.');
} catch (error) { console.error(`Real Claude browser check failed during ${phase}`); throw error; }
finally { await browser.close(); }
