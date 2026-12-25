// npm run build:package && node --import tsx scripts/pulls-browser-check.mjs
// Set AW_PR_LIVE=1 to time public GitHub GETs instead of deterministic responses.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createWorkbenchServer } from "../apps/server/src/index.ts";
import { parsePull } from "@agent-workbench/protocol";

const root = await mkdtemp(join(tmpdir(), "aw-pr-check-"));
const live = process.env.AW_PR_LIVE === "1";
const repo = live ? "vllm-project/vllm" : "sample/project";
const id = "00000000-0000-4000-8000-000000000001";
const number = live ? 73648 : 321;
const token = "local-pr-test";
const target = "https://github.com/" + repo + "/pull/" + number;
for (const input of [target + "/files#diff-test", String(number), "#" + number, target, repo + "#" + number])
  assert.deepEqual(parsePull(input, repo), { repo, number });
for (const input of ["https://example.com/test/repo/pull/1", "test/..#123", "owner/../repo#4", "0"])
  assert.equal(parsePull(input), undefined);
const calls = [];
const original = globalThis.fetch;
let version = 1,
  offline = false,
  browser,
  server,
  page;
const fixture = (n) => ({
  number: n,
  body: "Discard during lookup",
  title: "Fix scheduler task " + n + " and handle an interrupted process without losing pending work",
  state: "open",
  pull_request: {},
  updated_at: "2025-12-01T00:00:00Z",
});
globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  if (url.hostname !== "api.github.com") return original(input, init);
  assert.equal(init.method ?? "GET", "GET");
  assert.equal(new Headers(init.headers).has("authorization"), false);
  assert.equal(url.searchParams.has("token"), false);
  calls.push(url);
  if (live) {
    const start = performance.now();
    const result = await original(input, init);
    console.log(url.pathname, result.status, "headers ms", Math.round(performance.now() - start));
    return result;
  }
  await wait(35);
  if (offline)
    return new Response("", {
      status: 403,
      headers: { "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 1500), "x-ratelimit-remaining": "0" },
    });
  const path = url.pathname,
    conditional = init.headers["If-None-Match"];
  if (conditional === String(version)) return new Response(null, { status: 304 });
  const headers = { etag: String(version) };
  const items = Array.from({ length: 100 }, (_, i) => fixture(500 - i));
  let body = [];
  if (path.endsWith("/labels")) body = [{ name: "rust" }, { name: "frontend" }];
  else if (path === "/search/issues" && !url.searchParams.get("q").includes("label:")) {
    if (url.searchParams.get("page") === "1") {
      headers.link = '<https://api.github.com/example>; rel="next"';
      body = { items };
    } else body = { items: [items.at(-1), fixture(399)] };
  } else if (path === "/search/issues") {
    assert.ok(url.searchParams.get("q").includes('label:"rust"'));
    body = { items };
  } else if (/\/issues\/\d+$/.test(path)) body = fixture(Number(path.split("/").at(-1)));
  else if (/\/pulls\/\d+$/.test(path))
    body = {
      ...fixture(Number(path.split("/").at(-1))),
      user: { login: "alex" },
      head: { sha: String(version).repeat(40), label: "dev:topic" },
      base: { ref: "main", sha: "a".repeat(40) },
      body:
        "## Summary\n\n**Improves** scheduling. ![external](https://example.invalid/image)" +
        "\n\nLong description of a change.".repeat(90),
      changed_files: 1,
      additions: 2,
      deletions: 1,
      mergeable: true,
    };
  else if (path.endsWith("/check-runs")) {
    const jobs = [
      ["pre-commit", "success"], ["pre-run-check", "cancelled"], ["Build / Linux", "in_progress"],
      ["Unit tests / Python 3.12", "failure", "Two tests failed in the scheduler suite."],
      ["pre-run-check", "success"], ["Build / macOS", "queued"], ["Validate dependencies", "success"],
      ["Check format", "success"], ["DCO", "success", "DCO"], ["Integration tests", "timed_out"],
      ["Package / Linux", "skipped"], ["Notify", "skipped"], ["Docs / link check", "success"],
      ["Publish preview", "cancelled"], ["Lint", "success"], ["Package / macOS", "skipped"],
      ["Check compatibility with older versions of the client and the scheduler", "success"],
    ];
    body = { check_runs: jobs.map(([name, state, title], i) => ({
      name, ...(state === "in_progress" || state === "queued" ? { status: state } : { conclusion: state }),
      output: { title }, html_url: "https://example.invalid/checks/" + i,
      created_at: new Date(Date.UTC(2025, 11, 1, 17, 40 - i)).toISOString(),
    })) };
  } else if (path.endsWith("/statuses")) body = [
    { context: "Preview environment", state: "pending", description: "Waiting for deployment" },
    { context: "Availability", state: "error", target_url: "https://example.invalid/status" },
  ];
  else if (path.endsWith("/files"))
    body = [
      {
        filename: "src/scheduler.ts",
        status: "modified",
        patch: "@@ -1 +1,2 @@\n-before\n+after\n+extra\n@@ -125,2 +126 @@\n context\n-deleted\n\\ No newline at end of file",
        additions: 2,
        deletions: 1,
      },
    ];
  else if (path.endsWith("/comments"))
    body = [{ user: { login: "reviewer" }, body: "Please check", created_at: "2025-12-01T00:00:00Z" }];
  return Response.json(body, { headers });
};

try {
  const project = join(root, repo.split("/")[1]);
  const state = join(root, "codex.json");
  Object.assign(process.env, {
    HOME: root,
    CODEX_HOME: join(root, "codex"),
    CLAUDE_CONFIG_DIR: join(root, "claude"),
    OPENCODE_DB: join(root, "opencode.db"),
    OPENCODE_CONFIG_DIR: join(root, "opencode"),
    AGENT_WORKBENCH_TEST_SKILLS_HOME: join(root, "skills"),
    AGENT_WORKBENCH_TEST_CODEX_STATE: state,
  });
  for (const [agent, key] of [
    ["codex", "CODEX_CLI_COMMAND"],
    ["claude", "CLAUDE_CODE_COMMAND"],
    ["opencode", "OPENCODE_CLI_COMMAND"],
  ]) {
    const command = join(root, "fixture-" + agent);
    const cli = await readFile(new URL("./fixtures/" + agent + "-cli.mjs", import.meta.url), "utf8");
    // Simulate the native, blank Codex composer instead of the generic echo prompt.
    const native = cli.replace(String.raw`\r\n> \x1b[6n`, String.raw`\r\n\r\n› \x1b[6n`);
    await writeFile(command, agent === "codex" ? native : cli, { mode: 0o755 });
    process.env[key] = command;
  }
  for (const dir of [project, process.env.CODEX_HOME, process.env.AGENT_WORKBENCH_TEST_SKILLS_HOME])
    await mkdir(dir, { recursive: true });
  const path = join(root, "session.jsonl");
  await writeFile(path, JSON.stringify({ type: "session_meta", payload: { id, cwd: project } }) + "\n");
  await writeFile(
    state,
    JSON.stringify({
      threads: [
        { id, cwd: project, name: "Review session", preview: "Review", createdAt: 1700000000, updatedAt: 1700000010, path },
      ],
    })
  );
  const storePath = join(root, "store.json");
  const options = { host: "127.0.0.1", port: 0, token, storePath, worktreeRoot: join(root, "worktrees") };
  server = await createWorkbenchServer(options);
  const base = "http://127.0.0.1:" + server.app.server.address().port;
  const api = (url, method = "GET", payload) =>
    server.app.inject({ method, url, headers: { authorization: "Bearer " + token }, payload });
  assert.equal((await server.app.inject({ url: "/api/pr/repos" })).statusCode, 401);
  assert.equal((await api("/api/pr/list?repo=owner%2F..")).statusCode, 400);
  browser = await chromium.launch({
    ignoreDefaultArgs: ["--hide-scrollbars"],
    executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH,
  });
  page = await browser.newPage({ viewport: { width: 1540, height: 910 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (!r.url().startsWith(base) && r.url().startsWith("http")) errors.push("External request");
  });
  page.setDefaultTimeout(live ? 62000 : 7000);
  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  const rows = page.locator(".pr-list>div");
  const elapsed = (t) => Math.round(performance.now() - t);
  await page.goto(base + "/?token=" + token);
  await page.locator(".native-session-row").first().waitFor();
  assert.equal(calls.length, 0);
  await assert.rejects(stat(storePath + ".pr.sqlite"));
  await click("PR");
  await click("Add repository");
  await page.locator("dialog input").fill(repo);
  let time = performance.now();
  const first = page.waitForResponse((r) => r.url().includes("/api/pr/list?"));
  await page.locator("dialog").getByRole("button", { name: "Add repository" }).click();
  await rows.nth(99).or(page.locator("dialog [role=alert]")).waitFor();
  assert.equal(await rows.count(), 100);
  console.log("100 PRs visible (ms)", elapsed(time), "requests", calls.length);
  assert.equal(calls.length, 1);
  const pageOne = await (await first).json();
  assert.deepEqual(Object.keys(pageOne.items[0]).sort(), ["number", "repo", "title"]);
  console.log("Title list bytes", Buffer.byteLength(JSON.stringify(pageOne)));
  if (!live) {
    await click("Load more · 100");
    await rows.nth(100).waitFor();
    assert.equal(await rows.count(), 101);
  }
  await page.locator(".pr-filters button").click();
  await page.getByLabel("Search labels").fill("rust");
  await page.getByRole("checkbox", { name: "rust", exact: true }).first().check();
  time = performance.now();
  const search = page.waitForResponse((r) => r.url().includes("/api/pr/list?") && r.url().includes("label=rust"));
  await click("Apply");
  assert.equal((await search).status(), 200);
  await rows.nth(99).waitFor();
  console.log("rust list visible (ms)", elapsed(time));
  const before = calls.length;
  time = performance.now();
  await click("PR");
  await page.locator(".pr-workspace").waitFor({ state: "hidden" });
  await click("PR");
  await rows.nth(99).waitFor();
  console.log("Cached 100 visible incl. leaving and reopening PR (ms)", elapsed(time));
  assert.equal(calls.length, before);
  async function lookup(value) {
    await click("Find PR");
    const dialog = page.getByRole("dialog", { name: "Find PR" });
    await dialog.getByLabel("PR number or URL").fill(value);
    const start = performance.now();
    const response = page.waitForResponse((r) => r.url().includes("/api/pr/lookup?"));
    await dialog.getByRole("button", { name: "Find PR" }).click();
    const row = await (await response).json();
    assert.deepEqual(Object.keys(row).sort(), ["number", "repo", "title"]);
    await page.locator("dialog").waitFor({ state: "hidden" });
    await page
      .locator(".pr-list code", { hasText: "#" + number })
      .first()
      .waitFor();
    return elapsed(start);
  }
  console.log("URL title visible (ms)", await lookup(target));
  assert.ok(calls.length - before <= 1 && calls.slice(before).every((u) => u.pathname.endsWith("/issues/" + number)));
  assert.equal(await page.locator(".pr-detail").count(), 0);
  const lookups = calls.length;
  console.log("Cached number lookup (ms)", await lookup("#" + number));
  assert.equal(calls.length, lookups);
  const show = async () => {
    const start = performance.now();
    await rows.first().locator("button").last().click();
    await page.locator(".pr-summary").or(page.locator(".pr-detail [role=alert]")).first().waitFor();
    const body = elapsed(start);
    await page.locator(".pr-progress").waitFor({ state: "hidden" });
    assert.equal(await page.locator(".pr-warnings,.pr-detail [role=alert]").count(), 0);
    console.log("PR body / revalidation (ms)", body, elapsed(start));
  };
  const width = (loc) => page.locator(loc).evaluate((el) => el.getBoundingClientRect().width);
  const font = (loc) => page.locator(loc).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const zoom = page.getByLabel("PR zoom percentage");
  assert.equal(await width(".pr-index"), await width(".pr-body"));
  await show();
  assert.equal(calls.length - lookups, 1);
  const startWidth = await width(".pr-index");
  const handle = page.locator(".pr-divider");
  const bounds = await handle.boundingBox();
  await page.mouse.move(bounds.x + 7, bounds.y + 160);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 121, bounds.y + 160, { steps: 5 });
  await page.mouse.up();
  assert.ok((await width(".pr-index")) > startWidth + 100, "resized using separator");
  await handle.dblclick();
  assert.equal(await width(".pr-index"), startWidth);
  if (!live) {
    const detail = page.locator(".pr-detail");
    const reading = [".pr-list span", ".pr-list code", ".pr-summary h2", ".pr-summary small", ".pr-content .notes-preview"];
    const sizes = await Promise.all(reading.map(font));
    assert.equal(await zoom.textContent(), "100%");
    await click("PR zoom in");
    assert.equal(await zoom.textContent(), "110%");
    for (const [i, selector] of reading.entries()) assert.ok((await font(selector)) > sizes[i], selector);
    assert.equal(await width(".pr-index"), startWidth);
    assert.equal(calls.length - lookups, 1, "text zoom does not refetch the PR");
    const bounds = await detail.boundingBox();
    await page.mouse.move(bounds.x + 90, bounds.y + bounds.height - 75);
    await page.mouse.wheel(0, 500);
    await page.waitForFunction(() => document.querySelector(".pr-detail").scrollTop > 0);
    assert.equal(await page.locator(".pr-list").evaluate((el) => el.scrollTop), 0);
    await detail.evaluate((el) => (el.scrollTop = 0));
    const gutter = await detail.evaluate((el) => el.offsetWidth - el.clientWidth - 2);
    assert.ok(gutter > 0, "native scrollbar present");
    await page.mouse.move(bounds.x + bounds.width - 1 - gutter / 2, bounds.y + 26);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width - 1 - gutter / 2, bounds.y + 200, { steps: 8 });
    await page.mouse.up();
    assert.ok(await detail.evaluate((el) => el.scrollTop > 0), "scrollbar thumb moves the detail pane");
    await detail.evaluate((el) => (el.scrollTop = 0));
    await rows.first().locator("button").last().hover();
    await page.locator(".pr-title-preview").waitFor();
    assert.ok((await page.locator(".pr-title-preview").innerText()).includes("pending work"));
    await page.mouse.move(1, 1);
    await page.locator(".pr-title-preview").waitFor({ state: "hidden" });
  }
  const visit = async (label) => {
    await click(label);
    await page.locator(".pr-results").first().waitFor();
    await page.locator(".pr-progress").waitFor({ state: "hidden" });
    assert.equal(await page.locator(".pr-warnings").count(), 0);
  };
  await visit("Files");
  assert.equal(calls.length - lookups, 2);
  await visit("Comments");
  await visit("Commits");
  await visit("CI");
  const stable = calls.length;
  assert.equal(stable - lookups, 8);
  if (!live) {
    const checks = page.getByRole("list", { name: "Checks" });
    const filters = page.getByRole("group", { name: "Filter checks" });
    assert.equal(await checks.locator("li").count(), 17);
    assert.equal(await checks.locator(".pr-ci-status").first().innerText(), "Failed");
    assert.equal(await checks.getByRole("link").first().getAttribute("href"), "https://example.invalid/checks/3");
    assert.equal(await checks.getByText("pre-run-check", { exact: true }).count(), 2);
    assert.equal(await checks.getByText("DCO", { exact: true }).count(), 1);
    assert.equal(await checks.locator(".notes-preview").innerText(), "Two tests failed in the scheduler suite.");
    assert.equal(await checks.locator("time").evaluateAll((times) =>
      new Set(times.map((t) => t.getBoundingClientRect().left)).size), 1);
    if (process.env.AW_PR_PREVIEW) await page.locator(".pr-detail").screenshot({ path: join(tmpdir(), "aw-pr-ci.png") });
    await filters.getByRole("button", { name: "Failed 2" }).click();
    assert.deepEqual(await checks.locator(".pr-ci-status").allTextContents(), ["Failed", "Timed out"]);
    assert.equal(await page.getByRole("list", { name: "Commit statuses" }).locator("li").count(), 2);
    await filters.getByRole("button", { name: "Active 2" }).click();
    assert.deepEqual(await checks.locator(".pr-ci-status").allTextContents(), ["In progress", "Queued"]);
    await filters.getByRole("button", { name: "All 17" }).click();
    assert.equal(await checks.locator("li").count(), 17);
    assert.equal(calls.length, stable, "CI filters only use loaded data");
  }
  await visit("Files");
  assert.equal(await page.locator(".pr-patch").count(), 0);
  await page.locator(".pr-file summary").first().click();
  await page.locator(".pr-file[open] .pr-patch, .pr-file[open] p").first().waitFor();
  await click("Split");
  if (!live) {
    const lines = page.locator(".pr-line");
    assert.deepEqual(await lines.first().locator("span").allTextContents(), ["1", "-before", "1", "+after"]);
    assert.deepEqual(await lines.nth(1).locator("span").allTextContents(), ["", "", "2", "+extra"]);
    assert.deepEqual(await lines.nth(2).locator("span").allTextContents(), ["125", " context", "126", " context"]);
    assert.deepEqual(await lines.last().locator("span").allTextContents(), ["126", "-deleted", "", ""]);
    await click("Unified");
    assert.equal(await lines.count(), 5);
    await click("Split");
    const codeSize = await font(".pr-line span:last-child");
    await click("PR zoom in");
    assert.equal(await zoom.textContent(), "120%");
    assert.ok((await font(".pr-line span:last-child")) > codeSize);
    assert.equal(await lines.count(), 4, "zoom preserves the open split diff");
  }
  assert.equal(calls.length, stable);
  if (process.env.AW_PR_PREVIEW)
    await page
      .screenshot({ path: join(root, "preview.png") })
      .then((data) => writeFile(join(tmpdir(), "aw-pr-desktop.png"), data));
  await wait(1100);
  assert.equal(calls.length, stable);
  assert.deepEqual(errors, []);
  await click("Close PR");
  assert.equal(await width(".pr-index"), await width(".pr-body"));
  await show();
  assert.equal(calls.length - stable, 1);
  assert.ok(!calls.slice(stable).some((url) => /\/(files|commits)$/.test(url.pathname)));
  console.log("Reopen update requests", calls.length - stable);
  if (!live) {
    await click("Link existing");
    await page.locator(".pr-session-choice", { hasText: "Review session" }).click();
    await page.locator(".pr-linked-name").waitFor();
    assert.equal((await api("/api/tasks")).json().length, 0);
    await click("Mark reviewed");
    await page.getByText("Reviewed", { exact: true }).waitFor();
    await page.locator(".pr-linked-name").click();
    await page.locator(".pr-session-links button").click();
    await page.locator(".pr-side .pr-summary").waitFor();
    await page.locator(".pr-progress").waitFor({ state: "hidden" });
    assert.equal(await zoom.textContent(), "120%");
    const terminalZoom = page.getByLabel("Terminal zoom percentage");
    const initialTerminalZoom = await terminalZoom.textContent();
    await click("PR zoom out");
    assert.equal(await zoom.textContent(), "110%");
    assert.equal(await terminalZoom.textContent(), initialTerminalZoom);
    await click("Unlink PR");
    await page.locator(".pr-session-links button").waitFor({ state: "hidden" });
    await page.locator(".session-actions-button").first().click();
    await page.getByRole("menuitem", { name: "Link PR…" }).click();
    await page.locator("dialog input").fill(String(number));
    await click("Link PR");
    await page.locator(".pr-session-links button").waitFor();
    const beforeRefresh = calls.length;
    await click("PR");
    await rows.nth(99).waitFor();
    assert.equal(await zoom.textContent(), "110%", "side pane and workspace share a saved PR zoom");
    assert.equal(calls.length, beforeRefresh);
    await lookup(String(number));
    version++;
    await show();
    assert.equal(await page.locator(".pr-summary small").count(), 1);
    assert.ok((await page.locator(".pr-summary small").innerText()).includes("22222222"));
    const template = await api("/api/prompts", "POST", { title: "Review carefully", content: "Explain the scheduling change." });
    await click("+ New session");
    await page.locator("dialog select").last().selectOption(template.json().id);
    assert.ok((await page.getByLabel("PR prompt", { exact: true }).inputValue()).includes(target));
    await click("Choose folder →");
    await page.locator(".new-session-name input").waitFor();
    await page.getByRole("button", { name: "Create and send", exact: true }).click();
    await page.locator(".pr-session-links button").first().waitFor();
    const links = (await api("/api/pr/links?repo=" + repo + "&number=" + number)).json();
    assert.equal(links.length, 2);
    const received = async () =>
      (await readFile(state + ".log", "utf8"))
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row))
        .filter((r) => r.kind === "tty.input")
        .map((r) => r.data)
        .join("");
    for (let i = 0; i < 55 && !(await received()).includes("Explain the scheduling"); i++) await wait(200);
    const input = await received();
    assert.equal(input.split("Explain the scheduling change.").length, 2);
    assert.ok(input.includes(target) && input.includes("\x1b[201~\r"), "Submitted the PR prompt once in the new session");
    await page.locator(".pr-session-links button").click();
    await page.locator(".pr-side .pr-summary").waitFor();
    await visit("Files");
    await click("Close PR");
    const count = calls.length;
    const parallel = await Promise.all(Array.from({ length: 6 }, () => api("/api/pr/lookup?repo=" + repo + "&number=123")));
    assert.equal(calls.length, count + 1);
    assert.ok(parallel.every((r) => r.json().number === 123 && !("body" in r.json())));
    await click("PR");
    await rows.nth(99).waitFor();
    const local = calls.length;
    await page.getByLabel("Search cached PRs").fill("321");
    await rows.filter({ hasText: "#321" }).waitFor();
    await page.getByLabel("Star #321", { exact: true }).click();
    await page.locator('button[aria-label="Star #321"][aria-pressed="true"]').waitFor();
    await page.getByLabel("PR state").selectOption("starred");
    await rows.filter({ hasText: "#321" }).waitFor();
    await page.getByLabel("PR state").selectOption("linked");
    await rows.filter({ hasText: "#321" }).waitFor();
    assert.equal(calls.length, local);
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await phone.goto(base + "/mobile/?token=" + token + "&view=prs");
    await phone.locator(".pr-list>div").first().waitFor();
    await phone.getByRole("button", { name: "PR zoom in" }).tap();
    await phone.reload();
    await phone.getByText("110%", { exact: true }).waitFor();
    await phone.locator(".pr-list>div button").nth(1).click();
    await phone.locator(".pr-summary h2").waitFor();
    await phone.locator(".pr-progress").waitFor({ state: "hidden" });
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    if (process.env.AW_PR_PREVIEW) await phone.screenshot({ path: join(tmpdir(), "aw-pr-mobile.png") });
    await phone.getByRole("button", { name: "CI", exact: true }).tap();
    const phoneChecks = phone.getByRole("list", { name: "Checks" });
    await phoneChecks.waitFor();
    if (process.env.AW_PR_PREVIEW) await phone.screenshot({ path: join(tmpdir(), "aw-pr-ci-mobile.png") });
    await phone.setViewportSize({ width: 320, height: 640 });
    const enlarge = phone.getByRole("button", { name: "PR zoom in" });
    const reduce = phone.getByRole("button", { name: "PR zoom out" });
    const beforeZoom = calls.length;
    for (let i = 0; i < 9; i++) await enlarge.tap();
    assert.equal(await enlarge.isDisabled(), true);
    assert.equal(await phone.getByLabel("PR zoom percentage").textContent(), "200%");
    assert.equal(calls.length, beforeZoom);
    await phone.getByRole("button", { name: "Files", exact: true }).tap();
    await phone.locator(".pr-file summary").first().tap();
    await phone.getByRole("button", { name: "Split", exact: true }).tap();
    await phone.locator('.pr-patch[data-split="true"]').waitFor();
    assert.ok(await phone.locator(".pr-detail").evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.ok(await phone.locator(".pr-patch").evaluate((el) => el.scrollWidth > el.clientWidth));
    assert.ok(await phone.locator(".pr-top").evaluate((el) => el.clientHeight < 60), "keep the sticky header compact");
    await phone.getByRole("button", { name: "CI", exact: true }).tap();
    await phoneChecks.waitFor();
    assert.ok(await phone.locator(".pr-detail").evaluate((el) => el.scrollWidth <= el.clientWidth));
    await phone.getByRole("group", { name: "Filter checks" }).getByRole("button", { name: "Failed 2" }).tap();
    assert.equal(await phoneChecks.locator("li").count(), 2);
    for (let i = 0; i < 12; i++) await reduce.tap();
    assert.equal(await reduce.isDisabled(), true);
    assert.equal(await phone.getByLabel("PR zoom percentage").textContent(), "80%");
    await phone.close();
    offline = true;
    const limited = await api("/api/pr/detail?live=1&repo=" + repo + "&number=" + number);
    assert.equal(limited.statusCode, 429);
    const blocked = calls.length;
    await click("PR");
    await page.locator(".pr-session-links button").click();
    await page.getByText(/Showing saved data.*Retry after.*min/).waitFor();
    await page.locator(".pr-side .pr-summary").waitFor();
    await visit("Files");
    assert.equal(calls.length, blocked, "reuse saved data during cooldown without hitting GitHub");
    offline = false;
    assert.equal((await api("/api/pr/list?repo=" + repo + "&live=1")).statusCode, 200, "separate search quota");
    assert.deepEqual(errors, []);
  }
  console.log(
    live ? "Live GitHub check passed" : "Fixture session links, detail refresh, caching, de-duplication and mobile passed"
  );
} catch (e) {
  if (page && !page.isClosed()) console.log((await page.locator("body").innerText()).slice(-780));
  throw e;
} finally {
  globalThis.fetch = original;
  await browser?.close();
  if (server) {
    const tasks = await server.app.inject({ url: "/api/tasks?token=" + token });
    for (const task of tasks.json())
      await server.app.inject({ method: "POST", url: "/api/sessions/" + task.id + "/cancel?token=" + token });
    await wait(150);
    await server.app.close();
  }
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
