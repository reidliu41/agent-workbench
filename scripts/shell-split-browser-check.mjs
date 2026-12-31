// Run through native-smoke.mjs with AGENT_WORKBENCH_BROWSER_CHECK=scripts/shell-split-browser-check.mjs.
// A fixture agent and real, independent local Bash PTYs. No remote commands.
// Madronis fork: puppeteer-core only, no mobile emulation (the fork has no mobile module).
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, logPath, project } = JSON.parse(process.argv[2]);
assert.ok(project.startsWith("/tmp/aw-"));
const backend = statePath ? "codex" : "claude";
const session = statePath ? "00000000-0000-4000-8000-000000000002" : "10000000-0000-4000-8000-000000000002";
const url = `${base}/?token=${token}&backend=${backend}&session=${session}`;
const api = async (path, body) => {
  const response = await fetch(base + path, { headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    ...(body && { method: "POST", body: JSON.stringify(body) }) });
  assert.ok(response.ok, await response.clone().text());
  return response.json();
};
const tasks = await api("/api/tasks");
const task = tasks.find((item) => item.agentSessionId === session);
assert.ok(task);
const endpoint = "/api/sessions/" + task.id + "/shell/";
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1740, height: 1000 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(6500);
const errors = [], requests = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (request) => { if (request.url().includes(endpoint)) requests.push(request.url()); });
await page.evaluateOnNewDocument(() => {
  window.__shellSent = [];
  const Original = window.WebSocket;
  window.WebSocket = class extends Original {
    send(data) { try { const m = JSON.parse(data); if (m.type && m.type.startsWith("shell.")) window.__shellSent.push(m); } catch {} return super.send(data); }
  };
});
const sentShell = async () => page.evaluate(() => window.__shellSent.slice());
const toggle = '[aria-label="Toggle shell"]';
const pane = (id) => `.shell-pane[data-pane="${id}"]`;
const activePane = () => ".shell-pane[data-active=true]";
const paneOf = async (id) => page.$eval(id ? pane(id) : activePane(), (node) => node.getAttribute("data-pane"));
const box = async (id, property) => page.$eval(pane(id), (node, prop) => node.getBoundingClientRect()[prop], property);
const boxHeight = (id) => box(id, "height");
const boxWidth = (id) => box(id, "width");
const waitCount = (n) => page.waitForFunction((n) => document.querySelectorAll(".shell-pane .terminal-status.running").length === n, {}, n);
const wait = async (condition, label) => {
  for (let i = 0; i < 90; i++) { if (await condition()) return; await new Promise((done) => setTimeout(done, 60)); }
  throw new Error("Timed out: " + label);
};
const target = (id) => api(endpoint + "selection?paneId=" + id);
const ready = (id) => wait(async () => (await target(id)).state === "ready", "prompt " + id);
const preview = async () => {
  await page.mouse.move(5, 5);
  await page.hover('[aria-label="Select commands for Shell"]');
  await page.click('[aria-label="Run command Check process"]');
  await page.waitForSelector('.shell-selection-dialog select:not([disabled])');
};
const type = async (id, command) => {
  await page.click(`${pane(id)} .xterm-screen`);
  await page.keyboard.type(command);
  await page.keyboard.press("Enter");
};
const clickButton = async (root, text) => {
  await page.$$eval(`${root} button`, (nodes, value) => {
    const node = nodes.find((item) => item.textContent.trim() === value);
    if (node) node.click();
  }, text);
};
async function dimensions(axis) {
  const handle = await page.$(`.shell-divider[aria-orientation="${axis}"]`);
  const rect = await handle.boundingBox();
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}
async function drag(axis, dx, dy) {
  const { x, y } = await dimensions(axis);
  const count = requests.length;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  assert.equal(requests.length, count, "no layout request per mouse event");
  await page.mouse.up();
  await wait(async () => {
    const now = await dimensions(axis);
    return Math.abs(now.x - x - dx) <= 2 && Math.abs(now.y - y - dy) <= 2;
  }, axis + " drag");
  assert.equal(requests.length, count + 1);
}
let step = "lazy mount";
const shot = async (label) => {
  if (process.env.AW_SPLIT_PREVIEW) await page.screenshot({ path: join(process.env.AW_SPLIT_PREVIEW, "aw-shell-" + label + ".png") });
};
try {
  await mkdir(join(project, "fixtures"));
  await api("/api/shell-commands", { title: "Check process", content: "printf '%s' $$ > process-id" });
  await page.goto(url, { waitUntil: "networkidle" });
  assert.equal(requests.length, 0);
  assert.equal((await sentShell()).filter((m) => m.type === "shell.open").length, 0);
  await page.click(toggle); await waitCount(1);
  await ready("main");
  await type("main", "cd fixtures && echo $$ > first");
  const directory = join(project, "fixtures");
  const number = async (name) => Number(await readFile(join(directory, name), "utf8").catch(() => 0));
  await wait(async () => (await target("main")).cwd === directory, "changed directory");
  const firstPID = await number("first");
  assert.ok(firstPID > 1);
  step = "stack, rename, move and reset";
  await page.click(`${activePane()} [aria-label="Split down"]`);
  await waitCount(2);
  const second = await paneOf();
  assert.notEqual(second, "main");
  await ready(second);
  assert.equal((await target(second)).cwd, directory);
  assert.equal((await sentShell()).filter((m) => m.type === "shell.open").length, 2, "the first Shell was never detached");
  await type(second, "echo $$ > second");
  await wait(async () => (await number("second")) > 1, "second PID");
  const secondPID = await number("second");
  assert.notEqual(secondPID, firstPID);
  await page.click(`${activePane()} .shell-name`, { clickCount: 2 });
  await page.waitForSelector('[aria-label="Shell name"]');
  await page.keyboard.type("Logs");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(`${activePane()} .shell-name`)?.textContent === "Logs");
  await drag("horizontal", 0, 82);
  await page.click(".shell-divider", { clickCount: 2 });
  await wait(async () => Math.abs((await boxHeight("main")) - (await boxHeight(second))) < 2, "reset equal sizes");
  await drag("horizontal", 0, 44);
  const stackHeight = await boxHeight("main");
  step = "nested split and maximize";
  await page.click(`${activePane()} [aria-label="Split right"]`);
  await waitCount(3);
  const third = await paneOf();
  await ready(third);
  await drag("vertical", 48, 0);
  assert.equal(await boxHeight("main"), stackHeight);
  await shot("desktop");
  await page.click(`${activePane()} [aria-label="Maximize Shell"]`);
  await waitCount(1);
  assert.equal(await paneOf(), third);
  await page.click(`${activePane()} .native-project-shell-heading small`, { clickCount: 2 });
  await waitCount(3);
  step = "independent command preview and busy check";
  await type(second, "sleep 30");
  await wait(async () => (await target(second)).state === "blocked", "busy");
  await preview();
  const picker = '.shell-selection-dialog select[aria-label="Destination Shell"]';
  assert.equal(await page.$eval(picker, (node) => node.value), second);
  await shot("destination");
  assert.ok(await page.$$eval(".shell-selection-dialog footer button", (nodes, value) => nodes.find((node) => node.textContent.trim() === value)?.disabled === true, "Run in Shell"));
  await page.select(picker, third);
  await clickButton(".shell-selection-dialog footer", "Run in Shell");
  await wait(async () => (await number("process-id")) > 1, "command delivered");
  assert.equal(await paneOf(), third);
  await type(third, "echo $$ > third");
  await wait(async () => (await number("third")) > 1, "third PID");
  const thirdPID = await number("third");
  assert.equal(await number("process-id"), thirdPID);
  assert.ok(![firstPID, secondPID].includes(thirdPID));
  step = "tabs, collapse and restore";
  await page.click(`${activePane()} [aria-label="New Shell tab"]`);
  await waitCount(1);
  const fourth = await paneOf();
  await ready(fourth);
  await clickButton(activePane(), "Stop");
  await page.waitForFunction(() => document.querySelector(`${activePane()} .terminal-status.exited`));
  await page.click(".shell-tabs button");
  await waitCount(3);
  await page.$$eval(".shell-tabs button", (nodes) => nodes[nodes.length - 1].click());
  await page.waitForFunction(() => document.querySelector(`${activePane()} .terminal-status.exited`));
  await clickButton(activePane(), "Start");
  await ready(fourth);
  await page.click(".shell-tabs button");
  await waitCount(3);
  await page.click(toggle);
  await page.waitForFunction(() => !document.querySelector(".shell-workspace"));
  await page.click(toggle); await waitCount(3);
  step = "switch sessions and reload";
  const others = tasks.filter((item) => item.id !== task.id);
  if (others.length) {
    const other = others[0];
    await page.click(`.native-session-row[data-session-id="${other.id}"] .native-session-row-open`);
    await page.waitForFunction(() => !document.querySelector(".shell-workspace"));
    await page.click(toggle); await waitCount(1);
    assert.equal(await page.$$eval(".shell-tabs", (nodes) => nodes.length), 0);
    await page.click(`.native-session-row[data-session-id="${task.id}"] .native-session-row-open`);
    await page.waitForFunction(() => !document.querySelector(".shell-workspace"));
    await page.click(toggle); await waitCount(3);
  }
  // Open shells are remembered per session. Hold the capability response to prove
  // that a restored Shell waits for it instead of attaching a fallback terminal.
  const opens = async () => (await sentShell()).filter((m) => m.type === "shell.open").length;
  let release;
  const health = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/health", async (route) => { await health; await route.continue(); });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('aside[aria-label="Shell"]');
  assert.equal(await opens(), 0, "no fallback shell before capabilities arrive");
  release();
  await waitCount(3);
  await page.unroute("**/api/health");
  assert.equal(await opens(), 3, "one attachment per visible shell");
  assert.equal(await page.$eval(toggle, (el) => el.getAttribute("aria-expanded")), "true");
  const savedRatio = (await api(endpoint + "layout")).tabs[0].ratio;
  assert.ok(savedRatio > .53);
  assert.ok(Math.abs((await boxHeight("main")) - ((await page.$eval(".shell-canvas", (node) => node.getBoundingClientRect().height)) - 9) * savedRatio) <= 1);
  assert.ok((await boxWidth(second)) > (await boxWidth(third)));
  await type("main", "echo $$ > after");
  await wait(async () => (await number("after")) === firstPID, "same process");
  await page.waitForFunction(() => document.querySelector(`${pane(second)} .shell-name`)?.textContent === "Logs");
  step = "close one busy terminal without touching other PTYs";
  await page.click(`${pane(second)} [aria-label="Close terminal"]`);
  await page.click('[role="alertdialog"] button');
  assert.equal((await target(second)).state, "blocked");
  await page.click(`${pane(second)} [aria-label="Close terminal"]`);
  await page.$$eval('[role="alertdialog"] button', (nodes) => {
    const node = nodes.find((item) => item.textContent.trim() === "Close terminal");
    if (node) node.click();
  });
  await waitCount(2);
  await page.waitForFunction((selector) => !document.querySelector(selector), {}, pane(second));
  assert.equal(await page.$$eval(".shell-divider", (nodes) => nodes.length), 1);
  assert.equal((await fetch(base + endpoint + "selection?token=" + token + "&paneId=" + second)).status, 409);
  await type(third, "echo $$ > final");
  await wait(async () => (await number("final")) === thirdPID, "unaffected terminal");
  step = "close the original pane, restore the remaining pane and reject a stale command";
  const stale = await target("main");
  await page.click(`${pane("main")} [aria-label="Close terminal"]`);
  await page.waitForFunction((selector) => !document.querySelector(selector), {}, pane("main"));
  const rejected = await fetch(base + endpoint + "selection?token=" + token, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId: "stale-main", target: stale, content: "echo old-destination" }),
  });
  assert.equal(rejected.status, 409);
  await page.click(toggle);
  await preview();
  assert.equal(await page.$eval(picker, (node) => node.value), third);
  await clickButton(".shell-selection-dialog footer", "Cancel");
  await page.click(toggle);
  await waitCount(1);
  assert.equal(await paneOf(), third);
  await page.click(`${activePane()} [aria-label="Close terminal"]`);
  await page.waitForSelector(pane(fourth), { visible: true });
  await page.click(`${activePane()} [aria-label="Close terminal"]`);
  await page.waitForFunction(() => !document.querySelector(".shell-workspace"));
  assert.equal((await target("main")).state, "new");
  assert.equal((await sentShell()).filter((m) => m.type === "terminal.stop").length, 0);
  assert.deepEqual(errors, []);
} catch (error) {
  await shot("failure");
  throw new Error("Shell split " + step + ": " + error.message, { cause: error });
} finally { await browser.close(); }
