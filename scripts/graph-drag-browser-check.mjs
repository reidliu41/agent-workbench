// Use either native smoke harness. Graph edits touch fictional temporary profiles only.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, logPath, storePath } = JSON.parse(process.argv[2]);
const backend = statePath ? "codex" : "claude";
const id = (n) => `${backend === "codex" ? "0" : "1"}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const api = async (path, body, method = body ? "PATCH" : "GET") => {
  const response = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}token=${token}`, {
    method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, 200, await response.clone().text()); return response.json();
};
const getGraph = () => api(`/api/session-graph?backendId=${backend}`);
let graph = await getGraph();
async function change(operation) { graph = await api("/api/session-graph", { backendId: backend, revision: graph.revision, operation }); }
await change({ type: "stack.create", name: "Free canvas fixture", sessionIds: [id(2), id(3)] });
const stackId = graph.stacks.at(-1).id;
await change({ type: "positions.update", positions: { [id(2)]: { x: 70, y: 70 }, [id(3)]: { x: 435, y: 70 } } });
const originalNative = statePath ? await readFile(statePath, "utf8") : undefined;
const boardBefore = await api(`/api/session-board?backendId=${backend}`);
const events = async () => (await readFile(statePath ? `${statePath}.log` : logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const startsBefore = (await events()).filter((event) => event.kind === (statePath ? "tty.start" : "start")).length;
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1680, height: 1050 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], opens = [], saves = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  if (request.method() === "POST" && request.url().includes("/api/native-sessions/open")) opens.push(request.url());
  if (request.method() === "PATCH" && request.url().includes("/api/session-graph")) {
    const body = JSON.parse(request.postData()); if (body.operation.type === "positions.update") saves.push(body.operation.positions);
  }
});
const node = (value) => `[data-graph-node="${value}"]`;
const position = (value) => page.$eval(node(value), (element) => ({ x: parseFloat(element.style.left), y: parseFloat(element.style.top) }));
function samePosition(actual, expected) {
  // CSS serialization rounds sub-pixel coordinates; persisted numbers do not.
  assert.ok(Math.abs(actual.x - expected.x) < 0.01 && Math.abs(actual.y - expected.y) < 0.01, JSON.stringify({ actual, expected }));
}
const viewport = () => page.$eval(".graph-world", (element) => { const matrix = new DOMMatrix(getComputedStyle(element).transform); return { x: matrix.e, y: matrix.f, scale: matrix.a }; });
async function saved() {
  await page.waitForFunction(() => document.querySelector(".graph-save-status")?.textContent === "Saved");
  graph = await getGraph();
}
async function fit() { await page.click('.graph-controls button::-p-text(Fit)'); }
async function dragNode(value, dx, dy) {
  const before = await position(value), transform = await viewport();
  const target = await page.$(`${node(value)} .graph-node-open`), rect = await target.boundingBox();
  const start = { x: rect.x + Math.min(rect.width / 2, 45), y: rect.y + 12 };
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-graph-node]')?.dataset.graphNode, start);
  assert.equal(hit, value, "the test must grab the intended visible node, not an overlapping neighbor");
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(start.x + dx * transform.scale, start.y + dy * transform.scale, { steps: 12 });
  // Release immediately: persistence must use the final pointer, not an older render.
  await page.mouse.up(); await saved();
  const expected = { x: before.x + dx, y: before.y + dy }, actual = graph.positions[value];
  assert.ok(Math.abs(actual.x - expected.x) < 2 && Math.abs(actual.y - expected.y) < 2,
    `Dragged node must follow the pointer, including negative coordinates: ${JSON.stringify({ expected, actual })}`);
  samePosition(await position(value), actual);
  assert.equal(new URL(page.url()).searchParams.get("view"), "graph", "a drag must not open a session");
  return actual;
}
let phase = "open graph";
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}&view=graph&stack=${stackId}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(node(id(2))); await page.waitForSelector(node(id(3)));
  phase = "first node crosses the original left/top origin";
  await dragNode(id(2), -150, -140);
  assert.ok(graph.positions[id(2)].x < 0 && graph.positions[id(2)].y < 0);
  phase = "second node can also cross the original origin";
  await dragNode(id(3), -550, -320);
  assert.ok(graph.positions[id(3)].x < 0 && graph.positions[id(3)].y < 0);

  phase = "background panning expands the visible area without moving saved nodes";
  const beforePan = await viewport(), positionsBefore = structuredClone(graph.positions), saveCount = saves.length;
  const canvas = await page.$(".graph-canvas"), bounds = await canvas.boundingBox();
  const start = { x: bounds.x + 24, y: bounds.y + bounds.height - 85 };
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(start.x + 440, start.y + 160, { steps: 8 }); await page.mouse.up();
  const afterPan = await viewport();
  assert.ok(Math.abs(afterPan.x - beforePan.x - 440) < 2 && Math.abs(afterPan.y - beforePan.y - 160) < 2);
  assert.equal(saves.length, saveCount); assert.deepEqual((await getGraph()).positions, positionsBefore);
  phase = "move farther into the expanded upper-left area";
  await dragNode(id(2), -350, -220);

  phase = "Fit and dependency hit testing include negative positions";
  await fit();
  for (const value of [id(2), id(3)]) {
    const rect = await (await page.$(node(value))).boundingBox();
    assert.ok(rect.x >= bounds.x && rect.y >= bounds.y && rect.x + rect.width <= bounds.x + bounds.width && rect.y + rect.height <= bounds.y + bounds.height);
  }
  const edgePoint = await page.$eval(".graph-edge-line", (path) => {
    const point = path.getPointAtLength(path.getTotalLength() / 2), screen = new DOMPoint(point.x, point.y).matrixTransform(path.getScreenCTM());
    return { x: screen.x, y: screen.y, hit: Boolean(document.elementFromPoint(screen.x, screen.y)?.closest(".graph-edge")) };
  });
  assert.equal(edgePoint.hit, true, "negative-coordinate edges must remain visible and clickable outside the old SVG origin");
  await page.mouse.click(edgePoint.x, edgePoint.y); await page.waitForSelector(".graph-edge-inspector");
  await page.click('[aria-label="Close dependency details"]');
  await page.click(`[data-handoff-source="${id(2)}"]`); await page.waitForSelector(".graph-edge-inspector");
  await page.click('[aria-label="Close dependency details"]');

  phase = "drag after zooming preserves correct world coordinates";
  await page.click('[aria-label="Zoom in graph"]');
  await dragNode(id(3), 65, 50);
  await page.click('[aria-label="Zoom out graph"]');
  await dragNode(id(3), -30, -25);
  const persisted = structuredClone(graph.positions);
  phase = "reload restores negative positions and their connections";
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForSelector(node(id(2)));
  for (const value of [id(2), id(3)]) samePosition(await position(value), persisted[value]);
  assert.equal(await page.$$(".graph-edge").then((items) => items.length), 1);
  if (storePath) assert.deepEqual(JSON.parse(await readFile(storePath, "utf8")).sessionGraphs[backend].positions, persisted);
  await page.screenshot({ path: `/tmp/aw-graph-negative-positions-${backend}.png` });

  phase = "Auto layout returns to the automatic arrangement";
  await page.click('.graph-controls button::-p-text(Auto layout)'); await saved();
  assert.equal(graph.positions[id(2)], undefined); assert.equal(graph.positions[id(3)], undefined);
  await page.waitForFunction((value) => parseFloat(document.querySelector(`[data-graph-node="${value}"]`).style.left) >= 0, {}, id(2));
  assert.deepEqual(await api(`/api/session-board?backendId=${backend}`), boardBefore);
  if (originalNative) assert.equal(await readFile(statePath, "utf8"), originalNative);
  assert.equal((await events()).filter((event) => event.kind === (statePath ? "tty.start" : "start")).length, startsBefore);
  assert.deepEqual(opens, []); assert.deepEqual(errors, []);
  console.log(`Graph drag checks passed (${backend}): both nodes cross the left/top origin, background pan, negative-edge rendering/hit testing, Handoff, zoom, final-pointer persistence, reload and Auto layout; no native session changes or starts.`);
} catch (error) {
  await page.screenshot({ path: `/tmp/aw-graph-drag-failure-${backend}.png` }).catch(() => undefined);
  throw new Error(`Graph drag browser phase: ${backend} ${phase}`, { cause: error });
} finally { await browser.close(); }
