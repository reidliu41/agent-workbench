// Run after building the web app. No installed agents or real user profiles are needed.
import { selectWorkspaceView } from "./workspace-views.mjs";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { chromium } from "playwright-core";
import { WebSocket } from "ws";
import { defaultMixSettings } from "@agent-workbench/protocol";
import { createWorkbenchServer } from "../apps/server/src/index.ts";

const root = await mkdtemp(join(tmpdir(), "aw-projects-test-"));
const project = join(root, "main", "demo"), other = join(root, "second", "demo");
const id = "00000000-0000-4000-8000-000000000001";
const token = "projects-fixture";
const preview = process.env.AW_PROJECT_PREVIEW;
let server, browser, control;
try {
  Object.assign(process.env, {
    HOME: root, CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"),
    OPENCODE_DB: join(root, "opencode.db"), OPENCODE_CONFIG_DIR: join(root, "opencode"),
    AGENT_WORKBENCH_TEST_SKILLS_HOME: join(root, "skills"), AGENT_WORKBENCH_TEST_CODEX_STATE: join(root, "codex.json"),
    AGENT_WORKBENCH_TEST_CLAUDE_LOG: join(root, "claude.log"),
  });
  for (const [agent, key] of [["codex", "CODEX_CLI_COMMAND"], ["claude", "CLAUDE_CODE_COMMAND"], ["opencode", "OPENCODE_CLI_COMMAND"]]) {
    const command = join(root, "fake-" + agent);
    await writeFile(command, await readFile(new URL("./fixtures/" + agent + "-cli.mjs", import.meta.url)), { mode: 0o755 });
    process.env[key] = command;
  }
  const claudeDir = join(root, "claude", "projects", project.replace(/[^a-zA-Z0-9]/g, "-"));
  for (const path of [project, other, claudeDir, process.env.CODEX_HOME, process.env.AGENT_WORKBENCH_TEST_SKILLS_HOME]) await mkdir(path, { recursive: true });
  // Deliberately use the same UUID in Codex and Claude and the same folder name twice.
  await writeFile(join(claudeDir, id + ".jsonl"), JSON.stringify({ type: "user", sessionId: id, uuid: "sample",
    cwd: project, timestamp: new Date().toISOString(), message: { role: "user", content: "Review the design" } }) + "\n");
  const path = join(root, "thread.jsonl");
  await writeFile(path, JSON.stringify({ type: "session_meta", payload: { id, cwd: project } }) + "\n");
  await writeFile(process.env.AGENT_WORKBENCH_TEST_CODEX_STATE, JSON.stringify({ threads: [
    { id, cwd: project, name: "Cache layout", preview: "Example request", createdAt: 1700000000, updatedAt: 1700000010, path },
  ] }));
  const db = new Database(process.env.OPENCODE_DB);
  db.exec("CREATE TABLE session_v2(id TEXT PRIMARY KEY,parent_id TEXT,directory TEXT,title TEXT,time_created INTEGER,time_updated INTEGER,time_archived INTEGER,time_busy INTEGER,time_idle INTEGER)");
  for (const [n, dir] of [project, other].entries()) {
    db.prepare("INSERT INTO session_v2 VALUES (?,NULL,?,?,1,1000,NULL,NULL,NULL)").run("ses_" + String(n).padStart(26, "0"), dir, n ? "Other checkout" : "Parser tests");
  }
  db.close();
  server = await createWorkbenchServer({ host: "127.0.0.1", port: 0, token, storePath: join(root, "store.json"), worktreeRoot: join(root, "worktrees") });
  const base = "http://127.0.0.1:" + server.app.server.address().port;
  const api = (path, data, method = "POST") => server.app.inject({ method, url: path + "?token=" + token, payload: data });
  assert.equal((await server.app.inject({ url: "/api/project-pins" })).statusCode, 401);
  assert.equal((await api("/api/project-pins", { path: "relative", pinned: true }, "PATCH")).statusCode, 400);
  const mix = await api("/api/native-sessions/open", { backendId: "brainstorm-mix", title: "Roadmap", cwd: project, mix: defaultMixSettings() });
  assert.equal(mix.statusCode, 200, mix.body);

  browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
  const page = await browser.newPage({ viewport: { width: 1500, height: 850 } });
  page.setDefaultTimeout(7000);
  let alert;
  await page.routeWebSocket(/\/ws\/voice$/, socket => { alert = socket; });
  const errors = [], catalogs = [], opens = [], stops = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/api/native-sessions") catalogs.push(url.searchParams.get("backendId"));
    if (url.pathname === "/api/native-sessions/open") opens.push(request.postDataJSON());
  });
  page.on("websocket", socket => socket.on("framesent", ({ payload }) => {
    if (/terminal\.stop/.test(String(payload))) stops.push(payload);
  }));
  const tab = name => page.locator(".session-browser-tabs").getByRole("button", { name, exact: true });
  const group = dir => page.locator('.project-group[data-project-path="' + dir + '"]');
  const row = agent => group(project).locator('.project-session[data-agent="' + agent + '"]');
  const pane = agent => page.locator('.session-pane[data-agent="' + agent + '"]');
  const ready = agent => pane(agent).locator(".native-session-output .xterm-rows").filter({ hasText: id }).waitFor();
  const waiting = () => page.locator('.project-list[aria-busy="false"]').waitFor();
  const toggle = dir => group(dir).locator(".project-toggle").click();
  const filter = async agent => {
    await page.locator('[aria-label="Filter agents"]').click();
    await page.locator('[role=option][data-backend-id="' + agent + '"]').click();
  };
  await page.goto(base + "/?token=" + token + "&backend=codex");
  await page.locator(".native-session-row").waitFor();
  const views = page.getByRole("button", { name: "Views", exact: true });
  const menu = page.getByRole("group", { name: "Workspace views" });
  const start = page.url();
  for (const width of [820, 1100, 1500]) {
    await page.setViewportSize({ width, height: 850 });
    const [sessions, projects, trigger] = await Promise.all([tab("Sessions"), tab("Projects"), views].map(b => b.boundingBox()));
    const sidebar = await page.locator(".native-sidebar").boundingBox();
    assert.ok(sessions.x + sessions.width < projects.x && projects.x + projects.width < trigger.x);
    assert.ok(trigger.x + trigger.width < sidebar.x + sidebar.width && Math.abs(trigger.y - projects.y) < 4);
  }
  await views.hover();
  await menu.waitFor();
  assert.deepEqual(await menu.getByRole("button").allTextContents(), ["Settings", "Graph", "Board", "Note Board", "PR"]);
  await menu.getByRole("button", { name: "Board", exact: true }).hover();
  await delay(220);
  assert.ok(await menu.isVisible());
  await page.mouse.move(400, 300);
  await menu.waitFor({ state: "hidden" });
  await views.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Graph");
  await page.keyboard.press("Escape");
  assert.ok(await views.evaluate(el => document.activeElement === el));
  assert.equal(page.url(), start);
  assert.deepEqual(opens, []);
  assert.deepEqual(catalogs, ["codex"]);
  await tab("Projects").click();
  await waiting();
  assert.deepEqual(catalogs.sort(), ["brainstorm-mix", "claude", "codex", "opencode"]);
  assert.equal(await page.locator(".project-group").count(), 2, await page.locator(".project-list").innerText());
  await toggle(project);
  assert.equal(await group(project).locator(".project-session").count(), 4, await page.locator(".project-list").innerText());
  // Codex and Claude share an ID here. A sidebar move must use the row's agent.
  await row("claude").locator(".session-actions-button").click();
  await page.getByRole("menuitem", { name: "Move on Board" }).click();
  const doing = page.getByRole("menuitemradio", { name: "Doing" });
  await page.route("**/api/session-board", route =>
    route.fulfill({ status: 503, json: { message: "Board unavailable" } }), { times: 1 });
  await doing.click();
  await page.getByRole("menu").getByRole("alert").waitFor();
  assert.equal(await page.getByRole("menuitemradio", { name: "To do" }).getAttribute("aria-checked"), "true");
  await doing.click();
  await page.getByRole("menu").waitFor({ state: "hidden" });
  const board = async agent => (await server.app.inject({ url: `/api/session-board?backendId=${agent}&token=${token}` })).json();
  assert.ok((await board("claude")).doing.includes(id));
  assert.ok((await board("codex")).todo.includes(id));
  assert.equal(opens.length, 0);
  alert.send(JSON.stringify({ type: "prompt", prompt: { id: "sample", thread: id, mode: "popup", command: "sample" } }));
  await group(project).locator(".project-heading .project-waiting").waitFor();
  await row("codex").locator(".project-waiting").waitFor();
  assert.equal(await row("claude").locator(".project-waiting").count(), 0);
  alert.send(JSON.stringify({ type: "clear", id: "sample" }));
  await group(project).locator(".project-waiting").waitFor({ state: "hidden" });
  await filter("claude");
  assert.equal(await page.locator(".project-session").count(), 1);
  await filter("all");
  const search = page.locator(".session-search");
  await search.fill("Parser");
  await page.waitForFunction(() => document.querySelectorAll(".project-session").length === 1);
  await row("opencode").waitFor();
  await search.clear();
  await group(other).waitFor();
  assert.equal(opens.length, 0, "browsing must not open native sessions");
  await group(other).locator(".project-pin").click();
  await group(other).locator('.project-pin[aria-pressed="true"]').waitFor();
  await page.reload();
  await tab("Projects").click();
  await waiting();
  await group(other).locator('.project-pin[aria-pressed="true"]').waitFor();
  assert.equal(await page.locator(".project-group").first().getAttribute("data-project-path"), other);
  await page.getByRole("button", { name: "Expand all projects" }).click();
  await row("codex").locator(".project-open").click();
  await ready("codex");
  // A menu action on a different catalog must never mutate the active UUID.
  await row("claude").locator(".session-actions-button").click();
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await row("claude").locator(".project-open > svg").waitFor();
  assert.equal(await row("codex").locator(".project-open > svg").count(), 0);
  const original = await pane("codex").locator(".xterm").first().elementHandle();
  await row("claude").locator(".project-open").dragTo(page.locator(".native-session-view"));
  await ready("claude");
  assert.deepEqual(opens.map(o => [o.backendId, o.sessionId]), [["codex", id], ["claude", id]]);
  assert.ok(await original.evaluate(el => el.isConnected), "split retains the first terminal");
  const task = (await api("/api/tasks", undefined, "GET")).json().find(t => t.backendId === "codex");
  control = new WebSocket(base.replace("http:", "ws:") + "/ws?token=" + token);
  await new Promise((resolve, reject) => { control.once("open", resolve); control.once("error", reject); });
  const send = message => control.send(JSON.stringify({ ...message, taskId: task.id }));
  send({ type: "terminal.open", cols: 95, rows: 24 });
  await new Promise(resolve => control.on("message", data => { if (JSON.parse(data).type === "terminal.output") resolve(); }));
  send({ type: "terminal.input", data: "AW_ACTIVITY working\r" });
  await row("codex").locator(".is-working").waitFor();
  assert.equal(await row("claude").locator(".is-working").count(), 0);
  await group(project).locator(".project-working").waitFor();
  if (preview) await page.screenshot({ path: join(preview, "desktop.png") });
  await toggle(project);
  await group(project).locator(".project-working").waitFor();
  // Codex and Claude share this UUID. An activity jump must focus only
  // Codex, leaving the current Claude pane and both PTYs intact.
  const claudePane = await pane("claude").locator(".xterm").first().elementHandle();
  send({ type: "terminal.input", data: "AW_ACTIVITY approval\r" });
  await page.locator(".activity-trigger b").waitFor();
  await page.locator(".activity-trigger").click();
  await page.locator('.activity-item[data-state="approval"] .activity-open').click();
  await page.locator('.session-pane[data-agent="codex"][data-active=true]').waitFor();
  assert.ok(await claudePane.evaluate(el => el.isConnected));
  assert.equal(opens.length, 2);
  assert.deepEqual(stops, []);
  send({ type: "terminal.input", data: "AW_ACTIVITY idle\r" });
  await page.locator(".activity-trigger b").waitFor({ state: "hidden" });
  await group(project).locator(".project-working").waitFor({ state: "hidden" });
  await tab("Sessions").click();
  await pane("codex").locator(".pane-title").click();
  await page.waitForFunction(() => new URL(location.href).searchParams.get("backend") === "codex");
  await page.reload();
  await Promise.all([ready("codex"), ready("claude")]);
  await pane("codex").locator(".pane-close").click();
  await page.waitForFunction(() => new URL(location.href).searchParams.get("backend") === "claude");
  await ready("claude");
  assert.deepEqual(stops, []);
  await tab("Projects").click();
  await waiting();
  await row("codex").locator(".session-actions-button").click();
  await page.getByRole("menuitem", { name: "Open to the right" }).click();
  await ready("codex");
  await selectWorkspaceView(page, "Board");
  await page.locator(".session-board-card").filter({ hasText: "Cache layout" }).waitFor();
  assert.equal(await page.locator(".session-board-card").count(), 1);
  await views.hover();
  await menu.locator('[aria-pressed="true"][aria-label=Board]').waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await tab("Projects").getAttribute("aria-pressed"), "true");
  await selectWorkspaceView(page, "Board");
  await pane("codex").locator(".pane-close").click();
  await ready("claude");
  await group(project).locator(".project-new").click();
  await group(project).getByRole("button", { name: "Codex CLI" }).click();
  await page.waitForFunction(dir => document.querySelector('[aria-label="Folder path"]')?.value === dir, project);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.waitForFunction(dir => document.querySelector('[aria-label="Folder path"]')?.value === dir, root);
  await page.locator('.new-session-folder[title="' + join(root, "main") + '"]').click();
  await page.locator('.new-session-folder[title="' + project + '"]').click();
  await page.waitForFunction(dir => document.querySelector('[aria-label="Folder path"]')?.value === dir, project);
  await page.locator('[aria-label="Session name"]').fill("New from project");
  await page.getByRole("dialog").getByRole("button", { name: "Create session" }).click();
  await page.locator('.project-session[data-agent="codex"][aria-current="page"]').waitFor();
  assert.equal(opens.at(-1).cwd, project);
  assert.equal(opens.at(-1).backendId, "codex");
  await page.route("**/api/native-sessions?backendId=claude**", route => route.fulfill({ status: 503, json: { message: "Unavailable" } }), { times: 1 });
  await page.getByRole("button", { name: "Refresh projects" }).click();
  await page.locator(".project-issue").waitFor();
  await row("claude").waitFor();
  await page.locator(".project-issue button").click();
  await page.locator(".project-issue").waitFor({ state: "hidden" });
  // Large folders keep the list lightweight. Search still reaches every row.
  await filter("opencode");
  await page.route("**/api/native-sessions?backendId=opencode**", route => route.fulfill({ json: { sessions:
    Array.from({ length: 5000 }, (_, index) => ({ backendId: "opencode", id: "bulk-" + index, cwd: project,
      displayName: "Item " + index, lastUpdated: new Date(1700000000000 - index).toISOString() })) } }), { times: 1 });
  await page.getByRole("button", { name: "Refresh projects" }).click();
  await page.locator(".project-more").click();
  assert.equal(await page.locator(".project-session").count(), 100);
  await search.fill("bulk-4999");
  await page.locator('[data-session-id="bulk-4999"]').waitFor();
  assert.equal(await page.locator(".project-session").count(), 1);

  const phone = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  phone.setDefaultTimeout(7000);
  await phone.goto(base + "/mobile/?token=" + token);
  await phone.locator(".session-browser-tabs button").last().tap();
  assert.equal(await phone.getByRole("button", { name: "Views", exact: true }).count(), 0);
  assert.deepEqual(await phone.locator(".mobile-nav button").allTextContents(), ["Sessions", "Board", "Notes", "Graph", "PR", "Settings"]);
  await phone.locator('.project-list[aria-busy="false"]').waitFor();
  await phone.getByRole("button", { name: "Expand all projects" }).tap();
  for (const width of [320, 375, 430]) {
    await phone.setViewportSize({ width, height: 812 });
    assert.equal(await phone.evaluate(() => document.querySelector(".native-session-browser").scrollWidth <= innerWidth), true);
    if (preview && width === 375) await phone.screenshot({ path: join(preview, "phone.png") });
  }
  await phone.locator('.project-session[data-agent="claude"] .project-open').tap();
  await phone.locator(".mobile-back button").tap();
  await phone.locator(".project-list").waitFor();
  await phone.locator(".session-browser-tabs button").first().tap();
  await phone.locator(".native-session-list").waitFor();
  send({ type: "terminal.input", data: "AW_ACTIVITY approval\r" });
  await phone.locator(".activity-trigger b").waitFor();
  await phone.locator(".activity-trigger").tap();
  await phone.locator('.activity-item[data-state="approval"] .activity-open').tap();
  await phone.locator('.session-pane[data-agent="codex"] .xterm').first().waitFor();
  await phone.locator(".mobile-session-bar .activity-trigger").tap();
  await phone.locator('.activity-item[data-state="approval"]').waitFor();
  send({ type: "terminal.input", data: "AW_ACTIVITY idle\r" });
  await phone.locator('.activity-item[data-state="approval"]').waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("Projects passed: lazy catalogs, four agents, pins, search, duplicate names and IDs, activity, split restore, creation, retry and mobile");
} finally {
  control?.close();
  await browser?.close();
  if (server) {
    // Pane close intentionally leaves native processes running. Stop only
    // this temporary gateway's fixture tasks before disposing its profiles.
    const tasks = await server.app.inject({ url: "/api/tasks?token=" + token });
    for (const task of tasks.json()) if (["codex", "claude"].includes(task.backendId)) {
      await server.app.inject({ method: "POST", url: "/api/sessions/" + task.id + "/cancel?token=" + token });
    }
    await delay(150);
    await server.app.close();
  }
  // A final fixture store write can race the temporary directory cleanup.
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
