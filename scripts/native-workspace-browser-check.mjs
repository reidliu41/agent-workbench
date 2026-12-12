// Run with either native harness; all sessions and input are fictional.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, logPath } = JSON.parse(process.argv[2]);
const backend = statePath ? "codex" : "claude";
const sessionId = statePath ? "00000000-0000-4000-8000-000000000002" : "10000000-0000-4000-8000-000000000002";
const events = async () => (await readFile(statePath ? `${statePath}.log` : logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const starts = async () => (await events()).filter((e) => e.kind === (statePath ? "tty.start" : "start")).length;
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true, defaultViewport: { width: 1600, height: 1000 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(15000);
const errors = [], reportRequests = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => { if (/\/api\/(?:report|sessions\/[^/]+\/reports)/.test(new URL(request.url()).pathname)) reportRequests.push(request.url()); });
await page.evaluateOnNewDocument((backend, id) => {
  // An already open report from an earlier build must not hide the terminal.
  sessionStorage.setItem(`agent-workbench.reports-view.${backend}.${id}`, "open");
  sessionStorage.setItem(`agent-workbench.reports-selection.${backend}.${id}.page`, "tests");
}, backend, sessionId);
async function visibleTerminal() {
  await page.waitForFunction((id) => document.querySelector(".native-terminal-cli .xterm-rows")?.textContent.replace(/\s/g, "").includes(`SESSION${id}`), {}, sessionId);
  const surface = await page.$eval(".native-terminal-cli", (e) => ({ visibility: getComputedStyle(e).visibility, height: e.getBoundingClientRect().height }));
  assert.equal(surface.visibility, "visible"); assert.ok(surface.height > 300);
  for (const selector of ['[aria-label="Generate report"]', '[aria-label="View reports"]', '[aria-label="Session reports"]', '.report-generation-dialog']) assert.equal(await page.$(selector), null);
  assert.equal(await page.$eval('.native-session-controls > button[aria-current="page"]', (e) => e.textContent), "Agent CLI");
}
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}&session=${sessionId}`, { waitUntil: "domcontentloaded" });
  await visibleTerminal(); const initialStarts = await starts();
  await page.click(".native-terminal-cli .xterm-helper-textarea"); await page.keyboard.type("KEPT_WORKSPACE_DRAFT");
  await page.click('[aria-label="Prompt library"]'); await page.waitForSelector('.prompt-library-panel'); await page.click('[aria-label="Close prompt library"]');
  await page.click('[aria-label="Toggle shell"]'); await page.waitForFunction(() => document.querySelector('.native-shell-controls .terminal-status')?.textContent === "running");
  await page.click('[aria-label="Toggle shell"]'); await page.waitForSelector('.native-project-terminal', { hidden: true });
  assert.ok((await page.$eval('.native-terminal-cli .xterm-rows', (e) => e.textContent)).includes("KEPT_WORKSPACE_DRAFT"));
  await page.reload({ waitUntil: "domcontentloaded" }); await visibleTerminal(); assert.equal(await starts(), initialStarts);
  assert.deepEqual(reportRequests, []); assert.deepEqual(errors, []);
  for (const [path, method] of [["/api/report-features", "GET"], ["/api/report-preferences", "GET"], ["/api/report-preferences", "PUT"], ["/api/sessions/fixture/reports", "GET"], ["/api/sessions/fixture/reports/generate", "POST"], ["/api/sessions/fixture/reports/version/localizations/en/generate", "POST"], ["/api/sessions/fixture/reports/version/explanations", "POST"]]) {
    const response = await fetch(`${base}${path}?token=${token}`, { method, ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: "{}" }) }); assert.equal(response.status, 404, `${method} ${path} must be removed`);
  }
  await page.screenshot({ path: `/tmp/aw-native-workspace-${backend}.png` });
  console.log(`Native workspace passed (${backend}): terminal remains visible with stale report state, removed controls/routes, no report requests, shared CLI after reload, preserved input draft, Prompts and Shell.`);
} finally { await browser.close(); }
