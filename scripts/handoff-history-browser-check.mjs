// Isolated native/Claude smoke harness; handoff records below are fictional.
import assert from "node:assert/strict";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath } = JSON.parse(process.argv[2]);
const backendId = statePath ? "codex" : "claude";
const records = Array.from({ length: 40 }, (_, index) => ({
  id: `history-layout-${index}`, revision: 0, backendId,
  source: "00000000-0000-4000-8000-000000000001", target: "00000000-0000-4000-8000-000000000002",
  sourceName: `Sample ${index + 1}: detailed implementation planning and verification for the fictional service`,
  targetName: `Sample ${index + 2}: follow-up review for ${"LongUnbrokenSampleName".repeat(4)}`,
  mode: index % 2 ? "auto" : "review", status: index < 4 ? "draft" : index % 3 ? "queued" : "cancelled", trigger: "manual",
  fields: { instructions: "Read this fictional report and wait.", goal: "Review the fictional sample.", conclusions: "A sample report for layout testing.", workspace: "/tmp/sample", changes: "Sample changes.", tests: "Not run.", nextSteps: "Wait for instructions." },
  createdAt: new Date(1700000000000 + index * 1000).toISOString(), updatedAt: new Date(1700000000000 + index * 1000).toISOString(),
}));
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1500, height: 1000 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], mutations = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.setRequestInterception(true);
page.on("request", (request) => {
  const url = new URL(request.url());
  if (url.pathname === "/api/handoffs" || url.pathname.startsWith("/api/handoffs/")) {
    if (request.method() !== "GET") {
      mutations.push(request.method()); void request.respond({ status: 503, contentType: "application/json", body: '{"message":"Layout tests must never send or save a handoff."}' }); return;
    }
    const record = records.find((record) => url.pathname === `/api/handoffs/${record.id}`);
    const body = url.pathname === "/api/handoffs" ? records.map(({ fields, ...summary }) => summary) : record;
    void request.respond({ status: body ? 200 : 404, contentType: "application/json", body: JSON.stringify(body ?? {}) }); return;
  }
  void request.continue();
});
async function inspectRows() {
  return page.$$eval('.handoff-history button', (buttons) => buttons.map((button) => {
    const parent = button.getBoundingClientRect();
    return { height: parent.height, names: [...button.querySelectorAll('strong, span')].map((element) => {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      return { text: element.textContent, height: rect.height, line: parseFloat(style.lineHeight),
        inside: rect.top >= parent.top && rect.bottom <= parent.bottom,
        width: rect.width <= parent.width, };
    }) };
  }));
}
async function check() {
  const rows = await inspectRows(); assert.equal(rows.length, 40);
  for (const row of rows) {
    assert.ok(row.height >= 75, `history row collapsed to ${row.height}px`);
    for (const name of row.names) {
      assert.ok(name.text.length > 0); assert.ok(name.height >= name.line, `name collapsed: ${name.height}px`);
      assert.ok(name.height <= name.line * 2 + 1, "long names must be limited to two visible lines");
      assert.ok(name.inside && name.width, "name escaped its row");
    }
  }
  assert.equal(await page.$eval('.handoff-history', (element) => element.scrollHeight > element.clientHeight), true, "long history must scroll inside the sidebar");
}
let phase = "history with forty entries";
try {
  await page.goto(`${base}/?token=${token}&backend=${backendId}&view=graph`, { waitUntil: "networkidle0" });
  await page.waitForSelector('.session-graph');
  assert.equal(await page.$('.handoff-inbox, [aria-label="Open handoff history"]'), null, "the duplicate history launcher must be removed");
  // Graph's existing Handoff → Review path dispatches this event after preparing a draft.
  await page.evaluate((record) => window.dispatchEvent(new CustomEvent('workbench:handoff', { detail: record })), records[0]);
  await page.waitForSelector('.handoff-history button');
  assert.equal(await page.$eval('.handoff-history > small', (element) => element.textContent), '4 awaiting review');
  await check();
  assert.equal(await page.$eval('.handoff-history button', (button) => button.title), `${records[0].sourceName} → ${records[0].targetName}`);
  await page.screenshot({ path: `/tmp/aw-handoff-history-${backendId}.png` });
  phase = "scroll and inspect the last record";
  await page.$eval('.handoff-history', (element) => { element.scrollTop = element.scrollHeight; });
  await page.click('.handoff-history button:last-child');
  await page.waitForFunction((name) => document.querySelector('.handoff-route strong')?.textContent === name, {}, records.at(-1).sourceName);
  assert.deepEqual(await page.$$eval('.handoff-route strong', (elements) => elements.map((element) => element.textContent)), [records.at(-1).sourceName, records.at(-1).targetName]);
  phase = "shorter window preserves legible rows";
  await page.setViewport({ width: 1000, height: 650 }); await check();
  const bounds = await page.$eval('.handoff-dialog', (element) => { const rect = element.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom }; });
  assert.ok(bounds.top >= 0 && bounds.bottom <= 650);
  assert.deepEqual(mutations, [], "reading history must not save or send a message"); assert.deepEqual(errors, []);
  console.log(`${backendId} handoff history passed: forty readable rows, two-line long names, complete route tooltips, internal scrolling, last-record selection, shorter-window layout and a single clearly labeled pending count.`);
} catch (error) {
  await page.screenshot({ path: `/tmp/aw-handoff-history-failure-${backendId}.png` }).catch(() => undefined);
  throw new Error(`Handoff history phase: ${phase}`, { cause: error });
} finally { await browser.close(); }
