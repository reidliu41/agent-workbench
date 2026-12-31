// npm run build:package && node --import tsx scripts/pulls-browser-check.mjs
// Set AW_PR_LIVE=1 to time public GitHub GETs instead of deterministic responses.
import { selectWorkspaceView } from "./workspace-views.mjs";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import Database from "better-sqlite3";
import { createWorkbenchServer } from "../apps/server/src/index.ts";
import { listPath } from "../apps/server/src/publicGitHub.ts";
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
  searchRemaining,
  browser,
  server,
  page;
const ago = (minutes) => new Date(started - minutes * 60000).toISOString();
const started = Date.now();
const examples = {
  503: ["[Scheduler] Keep queued work in order when a worker reconnects", "sora-dev"],
  502: ["[Scheduler] Add a timeline for pending tasks", "alex"],
  501: ["[Scheduler] Remove the legacy retry queue", "jun-park"],
  500: ["[Scheduler] Show the next available worker in the dashboard", "casey"],
};
const fixture = (n, state = "open") => ({
  number: n,
  body: "Discard during lookup",
  title: examples[n]?.[0] ?? "Fix scheduler task " + n + " and handle an interrupted process without losing pending work",
  user: { login: examples[n]?.[1] ?? (n === 499 ? "long-account-name-for-testing-wrapping" : "alex") },
  created_at: ago(state === "open" ? n === 500 ? 42 : 120 : 7200),
  state: state === "open" ? "open" : "closed",
  closed_at: state === "open" ? null : ago(2880),
  pull_request: { merged_at: state === "merged" ? ago(1440) : null },
  updated_at: ago(10),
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
  if (path === "/search/issues" && searchRemaining === 0) {
    searchRemaining = 3;
    return new Response("", { status: 403, headers: {
      "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 1),
    } });
  }
  if (conditional === String(version)) return new Response(null, { status: 304 });
  const headers = { etag: String(version) };
  if (path === "/search/issues" && searchRemaining === 3) {
    headers["x-ratelimit-remaining"] = "3";
    headers["x-ratelimit-reset"] = String(Math.ceil(Date.now() / 1000) + 1);
    searchRemaining = undefined;
  }
  const merged = url.searchParams.get("q")?.includes(" is:merged");
  const items = Array.from({ length: 100 }, (_, i) => fixture(500 - i, merged ? "merged" : "open"));
  let body = [];
  if (path.endsWith("/labels")) body = [{ name: "rust" }, { name: "frontend" }];
  else if (path === "/search/issues" && url.searchParams.get("q").includes("review:")) {
    const q = url.searchParams.get("q");
    assert.ok(q.includes("created:"));
    body = { items: q.includes("review:approved") ? [fixture(502, "merged"), fixture(321), ...(merged ? [fixture(500, "merged")] : [])]
      : q.includes("review:changes_requested") ? [fixture(503), fixture(399)] : merged ? [] : [fixture(500), fixture(601)] };
  } else if (path === "/search/issues" && !url.searchParams.get("q").includes("label:")) {
    if (url.searchParams.get("page") === "1") {
      headers.link = '<https://api.github.com/example>; rel="next"';
      body = { items };
    } else body = { items: [items.at(-1), fixture(399)] };
  } else if (path === "/search/issues") {
    assert.ok(url.searchParams.get("q").includes('label:"rust"'));
    if (!merged && url.searchParams.get("sort") === "updated") items[1] = fixture(601);
    body = { items };
  } else if (/\/issues\/\d+$/.test(path)) {
    const n = Number(path.split("/").at(-1));
    body = fixture(n, n === 501 ? "closed" : n === 502 ? "merged" : "open");
  } else if (/\/pulls\/\d+$/.test(path))
    body = {
      ...fixture(Number(path.split("/").at(-1))),
      ...(version > 1 && { state: "closed", merged: true, merged_at: ago(5), updated_at: ago(5) }),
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

async function checkSessionPicker(page) {
  const dialog = page.getByRole("dialog", { name: "Link existing session" });
  const choices = dialog.locator(".pr-session-choice");
  await choices.nth(15).waitFor({ state: "attached" });
  if (process.env.AW_PR_PREVIEW) {
    await wait(300); // Let the mobile tap highlight fade before taking a preview.
    await dialog.screenshot({ path: join(tmpdir(), `aw-pr-picker-${page.viewportSize().width}.png`) });
  }
  assert.ok(await dialog.locator("header").evaluate((header) =>
    header.querySelector("strong").getBoundingClientRect().right <= header.querySelector("button").getBoundingClientRect().left
  ), "keep the close button next to the title");
  assert.ok(await choices.evaluateAll((rows) => rows.every((row) => {
    const box = row.getBoundingClientRect();
    const title = row.querySelector("strong").getBoundingClientRect();
    const meta = row.querySelector("small").getBoundingClientRect();
    return title.top >= box.top && title.bottom <= meta.top && meta.bottom <= box.bottom;
  })), "both lines must fit inside every session button in a long list");
  assert.ok(await dialog.locator(".pr-choices").evaluate((list) =>
    list.scrollHeight > list.clientHeight && list.scrollWidth <= list.clientWidth
  ), "scroll vertically without horizontal overflow");
  await choices.last().scrollIntoViewIfNeeded();
  await dialog.getByLabel("Find session to link").fill("Performance report 15");
  assert.equal(await choices.count(), 1);
  await dialog.getByLabel("Find session to link").clear();
}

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
  if (!live) await writeFile(join(process.env.CODEX_HOME, "models_cache.json"), JSON.stringify({
    models: [
      { slug: "example-mini", visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }, { effort: "adaptive" }] },
      { slug: "example-fast", visibility: "list", supported_reasoning_levels: ["low"] },
      { slug: "example-hidden", visibility: "hide" },
      ...Array.from({ length: 11 }, (_, i) => ({ slug: "example-test-" + i, visibility: "list" })),
    ],
  }));
  const path = join(root, "session.jsonl");
  await writeFile(path, JSON.stringify({ type: "session_meta", payload: { id, cwd: project } }) + "\n");
  await writeFile(
    state,
    JSON.stringify({
      threads: [
        { id, cwd: project, name: "Review session", preview: "Review", createdAt: 1700000000, updatedAt: 1700000010, path },
        ...Array.from({ length: live ? 0 : 18 }, (_, i) => ({
          id: (i + 1).toString().padStart(8, "0") + id.slice(8),
          name: "Performance report " + (i + 1) + (i === 1 ? " – " + "A".repeat(110) : ""),
          cwd: i === 1 ? "/workspace/" + "long-directory/".repeat(12) : "/workspace/project",
          preview: "", createdAt: 1700000000, updatedAt: 1700000000 - i,
        })),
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
  const filterOrder = (p) => p.locator(".pr-filter").evaluateAll(els => els.map(el => el.dataset.filter));
  const reviewsDone = () => page.locator(".pr-list-status", { hasText: "Checking reviews" }).waitFor({ state: "hidden" });
  const reviewSearch = (url) => url.searchParams.get("q")?.includes("review:");
  const elapsed = (t) => Math.round(performance.now() - t);
  await page.goto(base + "/?token=" + token);
  await page.locator(".native-session-row").first().waitFor();
  assert.equal(calls.length, 0);
  await assert.rejects(stat(storePath + ".pr.sqlite"));
  async function checkDefaultEffort() {
    const dialog = page.locator(".new-native-session-dialog");
    const model = dialog.getByRole("combobox", { name: "Codex model" });
    const effort = dialog.getByRole("combobox", { name: "Reasoning effort" });
    assert.equal(await model.inputValue(), "");
    await effort.click();
    const choices = page.getByRole("listbox", { name: "Reasoning effort options" });
    assert.deepEqual(await choices.getByRole("option").evaluateAll(rows => rows.map(row => row.value)), ["", "low"]);
    await choices.getByRole("option", { name: "low", exact: true }).click();
    assert.equal(await effort.getAttribute("value"), "low");
    assert.equal(await model.inputValue(), "", "choosing effort must not override the CLI model");
    await select(effort, "CLI default");
  }
  if (!live) {
    const openNew = async () => {
      await page.locator('button[aria-label="New session"]').first().click();
      await page.locator(".new-session-connection").click();
    };
    const dialog = page.locator(".new-native-session-dialog");
    await openNew();
    await checkDefaultEffort();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.route("**/api/native-sessions/launch-options?*", route => route.fulfill({
      json: { launch: { network: "auto" }, proxyAvailable: false, codexModels: ["example-mini"] },
    }), { times: 1 });
    await openNew();
    await dialog.getByText("aw restart --cold", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    const old = new Database(storePath + ".pr.sqlite");
    old.exec(`CREATE TABLE pulls(repo TEXT, number INTEGER, title TEXT, state TEXT, updated TEXT,
      starred INTEGER DEFAULT 0, viewed INTEGER, seen TEXT, PRIMARY KEY(repo,number));
      CREATE TABLE links(repo TEXT, number INTEGER, backendId TEXT, sessionId TEXT,
        reviewed TEXT, PRIMARY KEY(repo,number,backendId,sessionId));
      CREATE TABLE cache(path TEXT PRIMARY KEY, data TEXT, etag TEXT, checked INTEGER);`);
    old.prepare("INSERT INTO pulls(repo,number,title,state,updated,starred) VALUES(?,499,'Old title','open',?,1)").run(repo, ago(120));
    old.prepare("INSERT INTO cache VALUES(?,?,?,1)").run(listPath(repo, "open", "newest", [], 1),
      JSON.stringify({ numbers: [499], more: false }), String(version));
    old.prepare("INSERT INTO pulls(repo,number,title,state,updated) VALUES(?,601,'Saved rust title','open',?)").run(repo, ago(120));
    old.prepare("INSERT INTO cache VALUES(?,?,?,1)").run(listPath(repo, "open", "updated", ["rust"], 1),
      JSON.stringify({ numbers: [601], more: false }), String(version));
    old.close();
  }
  await selectWorkspaceView(page, "Pull requests");
  await click("Add repository");
  await page.locator("dialog input").fill(repo);
  let time = performance.now();
  const first = page.waitForResponse((r) => r.url().includes("/api/pr/list?"));
  await page.locator("dialog").getByRole("button", { name: "Add repository" }).click();
  await rows.nth(99).or(page.locator("dialog [role=alert]")).waitFor();
  assert.equal(await rows.count(), 100);
  console.log("100 PRs visible (ms)", elapsed(time), "requests", calls.length);
  assert.equal(calls.filter((u) => !reviewSearch(u)).length, 1);
  const pageOne = await (await first).json();
  assert.deepEqual(Object.keys(pageOne.items[0]).sort(), ["author", "eventAt", "number", "repo", "state", "title"]);
  console.log("Title list bytes", Buffer.byteLength(JSON.stringify(pageOne)));
  await reviewsDone();
  assert.equal(await page.locator(".pr-detail").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Check reviews" }).count(), 0);
  assert.equal(await rows.locator("time").count(), 100);
  assert.equal(calls.filter(reviewSearch).length, 3);
  if (!live) {
    assert.equal(await rows.first().locator(".pr-review").innerText(), "Review required");
    assert.equal(await page.getByLabel("Tags for #499").getAttribute("aria-description"), "Saved", "upgrading preserves stars as Saved");
    assert.deepEqual((await api("/api/pr/tags")).json().map(t => t.name), ["Saved"], "no other prefilled tags");
    assert.equal(await page.getByText("Starred", { exact: true }).count(), 0);
    const remote = calls.length;
    const grip = page.getByRole("button", { name: "Move Own Tags" });
    const original = ["state", "sort", "labels", "tags"];
    assert.deepEqual(await filterOrder(page), original);
    await grip.dragTo(page.locator('.pr-filter[data-filter="state"]'));
    assert.deepEqual(await filterOrder(page), ["tags", "state", "sort", "labels"]);
    await grip.press("ArrowRight");
    assert.deepEqual(await filterOrder(page), ["state", "tags", "sort", "labels"]);
    assert.equal(await page.locator(".pr-filter > button:not(.pr-filter-grip)").evaluateAll(buttons =>
      new Set(buttons.map(b => b.getBoundingClientRect().top)).size), 1, "filter controls stay aligned");
    await click("Filter by Own Tags");
    const own = page.locator(".pr-tag-dialog");
    for (const [name, icon] of [["Reviewed", "check"], ["Learned", "book"], ["Viewed", "eye"]]) {
      await own.getByRole("button", { name: "+ New tag" }).click();
      await own.getByLabel("Tag name").fill(name);
      await own.getByRole("button", { name: icon, exact: true }).click();
      await own.getByRole("button", { name: "Create" }).click();
      await own.getByText(name, { exact: true }).waitFor();
    }
    await own.getByRole("button", { name: "Done" }).click();
    const toggleExamples = async (adding) => {
      for (const [n, name] of [[500, "Reviewed"], [498, "Learned"], [497, "Viewed"]]) {
        const btn = page.getByLabel("Tags for #" + n, { exact: true });
        await btn.click();
        await page.locator(".pr-tag-choices").getByRole("button", { name, exact: true }).click();
        await page.locator(".pr-tag-dialog").getByRole("button", { name: "Done" }).click();
        assert.equal(await btn.getAttribute("aria-description"), adding ? name : null);
      }
    };
    await toggleExamples(true);
    const tagged = page.getByLabel("Tags for #498");
    assert.equal(await tagged.getAttribute("title"), null);
    await tagged.hover();
    const tagTip = page.locator(".pr-filter-hint");
    await tagTip.getByText("Learned", { exact: true }).waitFor();
    assert.equal(await tagTip.locator("svg").count(), 1);
    if (process.env.AW_PR_PREVIEW) {
      await wait(400);
      const box = await page.locator(".pr-index").boundingBox();
      const end = await rows.nth(4).boundingBox();
      await page.screenshot({ clip: { ...box, height: end.y + end.height - box.y + 8 }, path: join(tmpdir(), "aw-pr-tag-list.png") });
    }
    await page.mouse.move(1, 1);
    await tagTip.waitFor({ state: "hidden" });
    await toggleExamples(false);
    assert.equal(calls.length, remote, "tag changes stay local");
    await click("Load more · 100");
    await rows.nth(100).waitFor();
    await rows.nth(100).getByText("Changes requested").waitFor();
    assert.equal(await rows.count(), 101);
    assert.equal(await rows.getByRole("img", { name: "Open" }).count(), 101);
    assert.equal(await rows.first().locator(".pr-author").innerText(), "by casey");
    for (const n of [501, 502, 503]) {
      await lookup(String(n), n);
      await reviewsDone();
      await click("‹ Back to repository");
      await rows.nth(99).waitFor();
    }
    const cached = calls.length;
    const searchBox = page.getByLabel("Search cached PRs");
    await searchBox.fill("[Scheduler]");
    const tip = page.getByRole("tooltip");
    for (const [n, state] of [[502, "Merged"], [501, "Closed"], [500, "Open"]]) {
      const icon = rows.filter({ hasText: "#" + n }).getByRole("img", { name: state });
      await icon.hover();
      await tip.waitFor();
      assert.equal(await tip.innerText(), state);
    }
    await page.mouse.move(1, 1);
    await tip.waitFor({ state: "hidden" });
    assert.equal(calls.length, cached, "state icons and hover use the cached list");
    assert.equal(await rows.count(), 4);
    assert.deepEqual(await rows.locator("time").evaluateAll((times) => times.map(t => t.dateTime)),
      [ago(120), ago(1440), ago(2880), ago(42)]);
    assert.equal(await rows.nth(1).locator("time").innerText(), "merged yesterday");
    assert.deepEqual(await rows.locator(".pr-review").allTextContents(), ["Changes requested", "Approved", "Review required"]);
    assert.equal(await rows.nth(2).locator(".pr-review").count(), 0);
    assert.equal(calls.length, cached);
    if (process.env.AW_PR_PREVIEW) {
      const box = await page.locator(".pr-list").boundingBox();
      const end = await rows.last().boundingBox();
      await page.screenshot({ clip: { ...box, width: Math.min(860, box.width), height: end.y + end.height - box.y + 8 }, path: join(tmpdir(), "aw-pr-states.png") });
    }
    await searchBox.clear();
    await rows.nth(99).waitFor();
    assert.equal(await rows.first().locator(".pr-review").innerText(), "Review required");
    assert.equal(calls.length, cached, "reopening reuses cached reviews");
  }
  await click("Filter by GitHub label");
  await page.getByLabel("Search labels").fill("rust");
  await page.getByRole("checkbox", { name: "rust", exact: true }).first().check();
  time = performance.now();
  const search = page.waitForResponse((r) => r.url().includes("/api/pr/list?") && r.url().includes("label=rust"));
  await click("Apply");
  assert.equal((await search).status(), 200);
  await rows.nth(99).waitFor();
  console.log("rust list visible (ms)", elapsed(time));
  await reviewsDone();
  async function select(control, name) {
    await control.click();
    await page.getByRole("option", { name, exact: true }).click();
  }
  const stateFilter = page.getByRole("combobox", { name: "PR state", exact: true });
  const order = page.getByRole("combobox", { name: "PR sort", exact: true });
  if (!live) {
    assert.equal(await stateFilter.getAttribute("value"), "open");
    assert.equal(await order.getAttribute("value"), "newest");
    await select(stateFilter, "Merged");
    await rows.nth(99).waitFor();
    await rows.first().getByText("Approved").waitFor();
    assert.equal(await rows.first().locator("time").innerText(), "merged yesterday");
    const sorted = page.waitForResponse(r => r.url().includes("/api/pr/list?") && r.url().includes("sort=updated"));
    await select(order, "Updated");
    await sorted;
    await rows.nth(99).waitFor();
  }
  const before = calls.length;
  time = performance.now();
  await selectWorkspaceView(page, "Pull requests");
  await page.locator(".pr-workspace").waitFor({ state: "hidden" });
  await selectWorkspaceView(page, "Pull requests");
  await rows.nth(99).waitFor();
  console.log("Cached 100 visible incl. leaving and reopening PR (ms)", elapsed(time));
  if (!live) {
    assert.deepEqual(await filterOrder(page), ["state", "tags", "sort", "labels"]);
    assert.equal(await stateFilter.getAttribute("value"), "merged");
    assert.equal(await order.getAttribute("value"), "updated");
    const lists = [];
    const logList = (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/pr/list") lists.push(url.searchParams);
    };
    page.on("request", logList);
    await page.reload();
    await rows.nth(99).waitFor();
    page.off("request", logList);
    assert.deepEqual(lists.map((p) => [p.get("scope"), p.get("sort"), p.get("label")]), [["merged", "updated", "rust"]]);
  }
  assert.equal(calls.length, before);
  async function lookup(value, expected = number) {
    await click("Find PR");
    const dialog = page.getByRole("dialog", { name: "Find PR" });
    await dialog.getByLabel("PR number or URL").fill(value);
    const start = performance.now();
    const response = page.waitForResponse((r) => r.url().includes("/api/pr/lookup?"));
    await dialog.getByRole("button", { name: "Find PR" }).click();
    const row = await (await response).json();
    assert.deepEqual(Object.keys(row).filter((k) => k !== "review").sort(), ["author", "eventAt", "number", "repo", "state", "title"]);
    await page.locator("dialog").waitFor({ state: "hidden" });
    await page
      .locator(".pr-list code", { hasText: "#" + expected })
      .first()
      .waitFor();
    return elapsed(start);
  }
  console.log("URL title visible (ms)", await lookup(target));
  await reviewsDone();
  assert.ok(calls.length - before <= 4 && calls.slice(before).every((u) => reviewSearch(u) || u.pathname.endsWith("/issues/" + number)));
  if (!live) assert.equal(await rows.first().locator(".pr-review").innerText(), "Approved");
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
    const stateIcon = rows.first().getByRole("img", { name: "Open" });
    const originalIcon = await stateIcon.boundingBox();
    const sizes = await Promise.all(reading.map(font));
    assert.equal(await zoom.textContent(), "100%");
    await click("PR zoom in");
    assert.equal(await zoom.textContent(), "110%");
    const scaledIcon = await stateIcon.boundingBox();
    assert.ok(scaledIcon.width > originalIcon.width && scaledIcon.width === scaledIcon.height);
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
    await stateIcon.hover();
    assert.equal(await page.locator(".pr-title-preview").innerText(), "Open");
    await rows.first().locator(".pr-row-title").hover();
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
    const sidebar = page.locator(".native-sidebar");
    const toggle = page.locator(".workspace-sidebar-toggle");
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    const initialWidth = await width(".pr-body");
    const list = page.locator(".native-session-list");
    await list.evaluate(el => { el.scrollTop = 132; });
    const top = await list.evaluate(el => el.scrollTop);
    assert.ok(top > 0);
    if (process.env.AW_PR_PREVIEW) await page.screenshot({ path: join(tmpdir(), "aw-pr-sidebar-open.png") });
    await click("Collapse sidebar");
    assert.equal(await sidebar.isVisible(), false);
    assert.ok(await width(".pr-body") > initialWidth + 200);
    assert.equal(await lines.count(), 4, "collapsing the sidebar preserves open files");
    const handle = await toggle.boundingBox();
    assert.ok(handle.x >= 0 && handle.x < 10 && handle.x + handle.width <= (await page.locator(".pr-body").boundingBox()).x);
    if (process.env.AW_PR_PREVIEW) await page.screenshot({ path: join(tmpdir(), "aw-pr-sidebar-closed.png") });
    await toggle.press("Enter");
    assert.equal(await width(".pr-body"), initialWidth);
    assert.equal(await list.evaluate(el => el.scrollTop), top);
    await list.evaluate(el => { el.scrollTop = 0; });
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
    const right = page.locator(".with-pr-session .session-pane[data-active=true]");
    async function openInSessions() {
      await right.locator(".native-terminal-cli .xterm").waitFor();
      assert.ok(await page.locator(".native-sidebar").isVisible());
      assert.ok(await page.locator(".pr-index").isVisible());
      assert.ok(await page.locator(".pr-workspace .pr-detail").isVisible());
      const session = await right.getAttribute("data-session-id");
      const terminal = await right.locator(".native-terminal-cli .xterm").elementHandle();
      await page.locator(`.native-session-row[data-session-id="${session}"]`).click();
      await page.locator(".pr-workspace").waitFor({ state: "detached" });
      assert.ok(await terminal.evaluate(el => el.isConnected), "switching to Sessions keeps the terminal mounted");
    }
    await click("Link existing");
    await checkSessionPicker(page);
    await page.locator(".pr-session-choice", { hasText: "Review session" }).click();
    await page.locator(".pr-linked-name").waitFor();
    assert.equal((await api("/api/tasks")).json().length, 0);
    const linkedRow = page.locator(".pr-related > div").filter({ has: page.locator(".pr-linked-name") });
    assert.equal(await linkedRow.locator("button, a").count(), 2, "linked sessions only offer open and unlink");
    assert.ok(await linkedRow.getByRole("button", { name: "Unlink Review session" }).isVisible());
    // Older installations may have recorded a revision before upgrading.
    const legacy = new Database(storePath + ".pr.sqlite");
    legacy.prepare("UPDATE links SET reviewed=? WHERE repo=? AND number=?").run("a".repeat(40), repo, number);
    legacy.close();
    assert.deepEqual((await api("/api/pr/links?repo=" + repo + "&number=" + number)).json(),
      [{ repo, number, backendId: "codex", sessionId: id }]);
    const [linkedPull] = (await api("/api/pr/links?backendId=codex&sessionId=" + id)).json();
    assert.equal("reviewed" in linkedPull, false);
    await page.locator(".pr-linked-name").click();
    await openInSessions();
    await page.locator(".pr-session-links button").click();
    await page.locator(".pr-side .pr-summary").waitFor();
    // The linked PR panel is remembered per session and returns after a reload.
    await page.reload();
    await page.locator(".pr-side .pr-summary").waitFor();
    assert.equal(await page.getByRole("button", { name: "Insert follow-up prompt" }).count(), 0);
    await page.locator(".pr-progress").waitFor({ state: "hidden" });
    assert.equal(await zoom.textContent(), "120%");
    const terminalZoom = page.getByLabel("Terminal zoom percentage");
    const initialTerminalZoom = await terminalZoom.textContent();
    const terminal = await page.locator(".native-terminal-cli .xterm").first().elementHandle();
    await click("Collapse sidebar");
    await click("Expand sidebar");
    assert.ok(await terminal.evaluate(el => el.isConnected), "sidebar changes keep the active terminal mounted");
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
    await selectWorkspaceView(page, "Pull requests");
    await rows.nth(99).waitFor();
    assert.equal(await zoom.textContent(), "110%", "side pane and workspace share a saved PR zoom");
    assert.equal(calls.length, beforeRefresh);
    await lookup(String(number));
    await rows.first().getByRole("img", { name: "Open" }).waitFor();
    await rows.getByText("Approved", { exact: true }).waitFor();
    version++;
    await show();
    await rows.first().getByRole("img", { name: "Merged" }).waitFor();
    assert.equal(await rows.locator(".pr-review").count(), 0, "a changed PR loses its old approval");
    assert.equal(await rows.first().locator("time").getAttribute("datetime"), ago(5));
    assert.equal(await page.locator(".pr-summary small").count(), 1);
    assert.ok((await page.locator(".pr-summary small").innerText()).includes("22222222"));
    await click("Collapse sidebar");
    await page.locator(".pr-linked-name").click();
    await page.locator(".with-pr-session .native-terminal-cli .xterm").waitFor();
    assert.ok(await terminal.evaluate(el => el.isConnected), "opening a linked session reuses its existing terminal");
    assert.equal(await page.locator(".native-terminal-cli .xterm").count(), 1);
    await click("Close pane: Review session");
    assert.ok(await terminal.evaluate(el => el.isConnected), "closing the PR pane keeps the original session mounted");
    await click("Expand sidebar");
    for (const title of ["Read the diff", "Check recent updates", "Review tests", "Summarize comments", "Performance", "Documentation", "Compare revisions", "Check CI", "Next steps"]) {
      await api("/api/prompts", "POST", { title, content: "Example only." });
    }
    const template = await api("/api/prompts", "POST", { title: "Review carefully", content: "Explain the scheduling change." });
    await click("+ New session");
    const startDialog = page.getByRole("dialog", { name: "New PR session" });
    const agentPicker = startDialog.getByRole("combobox", { name: "Agent", exact: true });
    const promptPicker = startDialog.getByRole("combobox", { name: "Prompt", exact: true });
    await agentPicker.click();
    await agentPicker.press("ArrowDown");
    await agentPicker.press("Enter");
    assert.equal(await agentPicker.getAttribute("value"), "claude");
    await select(agentPicker, "Codex CLI");
    await promptPicker.click();
    await promptPicker.press("End");
    await promptPicker.press("Escape");
    assert.ok(await startDialog.isVisible(), "Escape closes only the open list");
    assert.equal(await promptPicker.getAttribute("value"), "");
    await promptPicker.click();
    const menu = startDialog.getByRole("listbox");
    assert.ok(await menu.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
    if (process.env.AW_PR_PREVIEW) {
      const box = await startDialog.boundingBox();
      const list = await menu.boundingBox();
      await page.screenshot({ clip: { x: box.x - 12, y: box.y - 12, width: box.width + 24,
        height: Math.max(box.height, list.y + list.height - box.y) + 24 }, path: join(tmpdir(), "aw-pr-session-prompt.png") });
    }
    await startDialog.getByRole("option", { name: "Review carefully", exact: true }).click();
    assert.equal(await promptPicker.getAttribute("value"), template.json().id);
    const prDraft = await page.getByLabel("PR prompt", { exact: true }).inputValue();
    assert.ok(prDraft.includes(target) && prDraft.endsWith("Explain the scheduling change.\n"));
    await click("Choose folder →");
    await page.locator(".new-session-name input").waitFor();
    assert.equal(await page.locator(".new-session-prompt").count(), 0, "PR creation already chose a prompt");
    const connection = page.locator(".new-session-connection");
    await connection.click();
    await checkDefaultEffort();
    const model = page.getByRole("combobox", { name: "Codex model" });
    const effort = page.getByRole("combobox", { name: "Reasoning effort" });
    const modelOptions = page.getByRole("listbox", { name: "Codex model options" });
    await model.click();
    assert.equal(await model.getAttribute("list"), null);
    assert.equal(await modelOptions.getByRole("option").count(), 13);
    assert.ok(await modelOptions.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
    if (process.env.AW_PR_PREVIEW) await page.locator(".new-native-session-dialog").screenshot({ path: join(tmpdir(), "aw-pr-session-model.png") });
    await model.press("Escape");
    await model.fill("my-custom-id");
    assert.equal(await modelOptions.count(), 0);
    assert.equal(await model.inputValue(), "my-custom-id");
    await model.fill("mini");
    assert.equal(await modelOptions.getByRole("option").count(), 1);
    await model.press("ArrowDown");
    await model.press("Enter");
    assert.equal(await model.inputValue(), "example-mini");
    await effort.click();
    const effortOptions = page.getByRole("listbox", { name: "Reasoning effort options" });
    assert.deepEqual(await effortOptions.getByRole("option").evaluateAll(rows => rows.map(el => el.value)), ["", "low", "high", "adaptive"]);
    if (process.env.AW_PR_PREVIEW) await page.locator(".new-native-session-dialog").screenshot({ path: join(tmpdir(), "aw-pr-session-model-effort.png") });
    await effort.press("End");
    await effort.press("Enter");
    assert.equal(await effort.getAttribute("value"), "adaptive");
    await select(model, "example-fast");
    assert.equal(await effort.getAttribute("value"), "", "an unsupported effort must not follow a model change");
    await select(effort, "low");
    await select(model, "example-mini");
    assert.equal(await effort.getAttribute("value"), "low", "keep an effort supported by both models");
    await select(effort, "adaptive");
    await connection.click();
    assert.match(await connection.innerText(), /example-mini · adaptive/);
    await page.getByRole("button", { name: "Create and send", exact: true }).click();
    await right.locator(".pr-session-links button").waitFor();
    const savedLaunch = async () => (await api("/api/native-sessions/launch-options?backendId=codex")).json().launch;
    const expectedLaunch = { network: "auto", model: "example-mini", effort: "adaptive" };
    assert.deepEqual(await savedLaunch(), expectedLaunch);
    const links = (await api("/api/pr/links?repo=" + repo + "&number=" + number)).json();
    assert.equal(links.length, 2);
    const received = async (sessionId) =>
      (await readFile(state + ".log", "utf8"))
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row))
        .filter((r) => r.kind === "tty.input" && (!sessionId || r.id === sessionId))
        .map((r) => r.data)
        .join("");
    for (let i = 0; i < 55 && !(await received()).includes("Explain the scheduling"); i++) await wait(200);
    const input = await received();
    assert.equal(input.split("Explain the scheduling change.").length, 2);
    assert.ok(input.includes(target) && input.includes("\x1b[201~\r"), "Submitted the PR prompt once in the new session");
    await openInSessions();
    await page.locator(".pr-session-links button").click();
    await page.locator(".pr-side .pr-summary").waitFor();
    await visit("Files");
    await click("Close PR");
    const count = calls.length;
    const parallel = await Promise.all(Array.from({ length: 6 }, () => api("/api/pr/lookup?repo=" + repo + "&number=123")));
    assert.equal(calls.length, count + 1);
    assert.ok(parallel.every((r) => r.json().number === 123 && !("body" in r.json())));
    await selectWorkspaceView(page, "Pull requests");
    await rows.nth(99).waitFor();
    const local = calls.length;
    await page.getByLabel("Search cached PRs").fill("321");
    await rows.filter({ hasText: "#321" }).waitFor();
    const mark = page.getByLabel("Tags for #321", { exact: true });
    const picker = page.locator("dialog.pr-tag-dialog");
    const pick = name => picker.getByRole("button", { name, exact: true }).click();
    await mark.click();
    await pick("Reviewed");
    await pick("Learned");
    await pick("+ New tag");
    assert.equal(await picker.getByRole("group", { name: "Tag icon" }).locator("button").count(), 20);
    await picker.getByLabel("Tag name").fill("Follow up");
    await pick("flag");
    if (process.env.AW_PR_PREVIEW) await picker.screenshot({ path: join(tmpdir(), "aw-pr-tag-icons.png") });
    await pick("Add to PR");
    await pick("Edit tag Follow up");
    await picker.getByLabel("Tag name").fill("待跟进");
    await pick("bolt");
    await pick("Save");
    await picker.getByText("待跟进", { exact: true }).waitFor();
    if (process.env.AW_PR_PREVIEW) await picker.screenshot({ path: join(tmpdir(), "aw-pr-tag-picker.png") });
    await pick("Done");
    assert.equal(await mark.getAttribute("aria-description"), "Reviewed · Learned · 待跟进");
    const catalog = (await api("/api/pr/tags")).json();
    const custom = catalog.find(t => t.name === "待跟进");
    assert.equal(custom.icon, "bolt");
    assert.equal((await api("/api/pr/tags", "PATCH", { name: " reviewed ", icon: "eye" })).statusCode, 409);
    assert.equal((await api("/api/pr/tags", "PATCH", { name: "Other", icon: "invalid" })).statusCode, 400);
    assert.equal((await api("/api/pr/tag", "PATCH", { repo, number: 999999, id: custom.id, enabled: true })).statusCode, 404);
    assert.equal((await api("/api/pr/list?scope=open&repo=" + repo + "&tag=" + custom.id)).json().items.length, 0);
    assert.equal((await api("/api/pr/list?scope=merged&repo=sample/other&tag=" + custom.id)).json().items.length, 0);
    await page.getByLabel("Search cached PRs").clear();
    await rows.nth(99).waitFor();
    await click("Filter by Own Tags");
    await pick("待跟进");
    await pick("Done");
    await mark.waitFor();
    assert.equal(await rows.count(), 1, "filter finds tagged PRs outside the current 100 rows");
    await select(stateFilter, "Tagged");
    await mark.waitFor();
    await click("Filter by Own Tags");
    await pick("Saved");
    await pick("Done");
    await page.getByLabel("Tags for #499").waitFor();
    assert.equal(await rows.count(), 2, "match any selected tag");
    await click("Filter by Own Tags");
    await pick("Clear");
    await pick("Done");
    await page.reload();
    await mark.waitFor();
    await page.locator('.pr-tag-mark[aria-description="Reviewed · Learned · 待跟进"]').waitFor();
    await mark.hover();
    await page.locator(".pr-filter-hint span").nth(2).waitFor();
    assert.deepEqual(await page.locator(".pr-filter-hint span").allTextContents(), ["Reviewed","Learned","待跟进"]);
    await mark.click();
    await pick("Reviewed");
    await pick("Edit tag 待跟进");
    await pick("Delete");
    await pick("Keep");
    await pick("Delete");
    await pick("Delete tag");
    await pick("Done");
    assert.equal(await mark.getAttribute("aria-description"), "Learned");
    assert.equal((await api("/api/pr/list?scope=tagged&repo=" + repo + "&tag=" + custom.id)).json().items.length, 0);
    await mark.click();
    await pick("Learned");
    await pick("Done");
    await mark.waitFor({ state: "hidden" });
    assert.equal(await rows.count(), 1);
    await select(stateFilter, "Linked");
    await rows.filter({ hasText: "#321" }).waitFor();
    await click("Collapse sidebar");
    await page.reload();
    await rows.filter({ hasText: "#321" }).waitFor();
    assert.equal(await page.locator(".native-sidebar").isVisible(), false, "sidebar preference survives a reload");
    await click("Expand sidebar");
    await rows.filter({ hasText: "#321" }).getByRole("img", { name: "Merged" }).waitFor();
    assert.equal(await stateFilter.getAttribute("value"), "linked");
    assert.equal(await order.count(), 0);
    await select(stateFilter, "Merged");
    await rows.nth(99).waitFor();
    assert.equal(await order.getAttribute("value"), "updated");
    assert.equal(calls.length, local);
    assert.deepEqual(await filterOrder(page), ["state", "tags", "sort", "labels"], "order survives reload and local filters");
    await click("Collapse sidebar");
    await show();
    await visit("Files");
    await page.locator(".pr-file summary").click();
    await page.locator(".pr-file[open] .pr-patch").waitFor();
    const index = page.locator(".pr-list");
    await index.evaluate(el => { el.scrollTop = 470; });
    const githubBeforeSession = calls.length;
    const reviewUrl = page.url();
    await click("+ New session");
    await select(promptPicker, "Write a prompt…");
    await page.getByLabel("PR prompt", { exact: true }).fill("Explain the scheduler diff.");
    await click("Choose folder →");
    await page.locator(".new-session-name input").fill("Scheduler review");
    await click("Create and send");
    await right.locator(".native-terminal-cli .xterm").waitFor();
    await page.locator('.pr-linked-name[aria-current=true]').waitFor();
    assert.equal(page.url(), reviewUrl);
    assert.ok(await index.evaluate(el => el.scrollTop > 0));
    assert.equal(await page.locator(".pr-file[open] .pr-patch").count(), 1, "the expanded file stays open");
    for (let i = 0; i < 55 && !(await received()).includes("Explain the scheduler diff."); i++) await wait(200);
    assert.equal((await received()).split("Explain the scheduler diff.").length, 2);
    const checkColumns = async () => {
      const left = await page.locator(".pr-index").boundingBox();
      const middle = await page.locator(".pr-workspace .pr-detail").boundingBox();
      const pane = await right.boundingBox();
      const compact = (await width(".pr-workspace")) <= 795;
      assert.ok(left.width >= (compact ? 240 : 304) && middle.width >= (compact ? 320 : 390) && pane.width >= 360);
      assert.ok(left.x + left.width < middle.x && middle.x + middle.width < pane.x);
      assert.ok(pane.x + pane.width <= page.viewportSize().width);
    };
    await checkColumns();
    const initialWidth = await width(".native-session-view");
    const resize = page.getByRole("separator", { name: "Resize PR session" });
    const grip = await resize.boundingBox();
    await page.mouse.move(grip.x + 7, grip.y + 110);
    await page.mouse.down();
    await page.mouse.move(grip.x + 67, grip.y + 110, { steps: 4 });
    await page.mouse.up();
    assert.ok(Math.abs((await width(".native-session-view")) - initialWidth + 60) < 2);
    await resize.dblclick();
    await resize.press("ArrowRight");
    assert.ok((await width(".native-session-view")) < initialWidth - 20);
    await resize.dblclick();
    assert.equal(await width(".native-session-view"), initialWidth);
    await page.setViewportSize({ width: 1280, height: 800 });
    await checkColumns();
    const reviewTerminal = await right.locator(".native-terminal-cli .xterm").elementHandle();
    await click("Expand sidebar");
    await checkColumns();
    await page.setViewportSize({ width: 1440, height: 900 });
    await checkColumns();
    await page.setViewportSize({ width: 1024, height: 800 });
    assert.ok(await page.locator(".with-pr-session").evaluate(el => el.scrollWidth > el.clientWidth));
    assert.ok(await page.locator(".pr-index").isVisible(), "narrow windows preserve all three columns");
    await page.setViewportSize({ width: 1280, height: 800 });
    await click("Collapse sidebar");
    assert.ok(await reviewTerminal.evaluate(el => el.isConnected), "opening the drawer keeps the review terminal mounted");
    await checkColumns();
    await page.setViewportSize({ width: 1920, height: 940 });
    await checkColumns();
    await index.evaluate(el => { el.scrollTop = 0; });
    await right.locator(".native-terminal-cli .xterm").click();
    await page.keyboard.type("check-interactive");
    await page.waitForFunction(() => document.querySelector('.with-pr-session .session-pane[data-active=true] .xterm-rows')?.textContent.includes("check-interactive"));
    await page.keyboard.press("Enter");
    if (process.env.AW_PR_PREVIEW) await page.screenshot({ path: join(tmpdir(), "aw-pr-sidebar-review.png") });
    await click("Expand sidebar");
    await checkColumns();
    if (process.env.AW_PR_PREVIEW) await page.screenshot({ path: join(tmpdir(), "aw-pr-sidebar-review-expanded.png") });
    await click("Close pane: Scheduler review");
    assert.equal(await page.locator(".native-session-view").isVisible(), false);
    assert.equal(await page.locator(".pr-file[open] .pr-patch").count(), 1);
    await page.locator(".pr-linked-name", { hasText: "Scheduler review" }).click();
    await right.locator(".xterm").first().waitFor();
    assert.equal(calls.length, githubBeforeSession, "opening and resizing a session never reloads the PR");
    await rows.nth(3).locator(".pr-row-title").click();
    await page.locator(".with-pr-session").waitFor({ state: "detached" });
    await page.locator(".pr-progress").waitFor({ state: "hidden" });
    assert.equal((await received()).split("Explain the scheduler diff.").length, 2, "reopening does not resend the prompt");
    await click("Close PR");
    await page.setViewportSize({ width: 1540, height: 910 });
    console.log("PR list, detail and resizable session passed");
    for (let n = 1; n <= 17; n++) {
      assert.equal((await api("/api/pr/tags", "PATCH", { name: "Sample " + n, icon: "flag" })).statusCode, 200);
    }
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await phone.addInitScript(() => localStorage.setItem("agent-workbench.sidebar-collapsed", "true"));
    await phone.goto(base + "/mobile/?token=" + token + "&view=prs");
    await phone.locator(".pr-list>div").first().waitFor();
    assert.equal(await phone.locator(".workspace-sidebar-toggle").count(), 0);
    assert.equal(await phone.locator(".native-sidebar").getAttribute("hidden"), null);
    await phone.getByRole("button", { name: "PR zoom in" }).tap();
    await phone.reload();
    await phone.getByText("110%", { exact: true }).waitFor();
    const mobileRows = phone.locator(".pr-list>div");
    await mobileRows.nth(99).waitFor();
    const touch = await phone.context().newCDPSession(phone);
    phone.setDefaultTimeout(7000);
    const from = await phone.getByRole("button", { name: "Move state filter" }).boundingBox();
    const to = await phone.locator('.pr-filter[data-filter="tags"]').boundingBox();
    const dragPoint = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [dragPoint(from)] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [dragPoint(to)] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await phone.locator('.pr-filter:last-child[data-filter="state"]').waitFor();
    assert.deepEqual(await filterOrder(phone), ["sort", "labels", "tags", "state"], "touch reorder across rows");
    assert.equal(await phone.locator(".pr-tag-dialog").count(), 0, "dropping on Own Tags does not open it");
    await phone.getByLabel("Tags for #500", { exact: true }).tap();
    await phone.getByRole("button", { name: "Viewed", exact: true }).tap();
    await phone.getByRole("button", { name: "Done", exact: true }).tap();
    await phone.locator('.pr-tag-mark[aria-description="Viewed"]').waitFor();
    await phone.getByRole("button", { name: "Filter by Own Tags", exact: true }).tap();
    const choices = phone.locator(".pr-tag-choices");
    assert.ok(await choices.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
    const footer = phone.locator(".pr-tag-dialog footer");
    const position = await footer.boundingBox();
    await choices.getByText("Sample 17").scrollIntoViewIfNeeded();
    assert.ok(await choices.evaluate(el => el.scrollTop > 0));
    assert.deepEqual(await footer.boundingBox(), position);
    await choices.evaluate(el => { el.scrollTop = 0; });
    if (process.env.AW_PR_PREVIEW) {
      await wait(300);
      await phone.screenshot({ path: join(tmpdir(), "aw-pr-tag-mobile.png") });
    }
    await phone.getByRole("button", { name: "Done", exact: true }).tap();
    assert.ok(await mobileRows.nth(1).locator(".pr-byline").evaluate(el => {
      const name = el.querySelector(".pr-author");
      return name.scrollWidth > name.clientWidth && el.getBoundingClientRect().right <= el.closest("button").getBoundingClientRect().right;
    }), "keep a long author next to the PR number");
    const mobileSearch = phone.getByLabel("Search cached PRs");
    await mobileSearch.fill("[Scheduler]");
    await mobileRows.filter({ hasText: "#502" }).getByText("Approved", { exact: true }).waitFor();
    await mobileSearch.blur();
    if (process.env.AW_PR_PREVIEW) await phone.screenshot({ path: join(tmpdir(), "aw-pr-states-mobile.png") });
    await phone.setViewportSize({ width: 320, height: 640 });
    for (let i = 0; i < 9; i++) await phone.getByRole("button", { name: "PR zoom in" }).tap();
    assert.ok(await phone.locator(".pr-list").evaluate((el) => el.scrollWidth <= el.clientWidth));
    for (let i = 0; i < 9; i++) await phone.getByRole("button", { name: "PR zoom out" }).tap();
    await phone.setViewportSize({ width: 390, height: 844 });
    await mobileSearch.clear();
    await mobileRows.nth(99).waitFor();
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
    await phone.getByRole("button", { name: "Link existing" }).tap();
    await checkSessionPicker(phone);
    await phone.getByRole("dialog").getByRole("button", { name: "Close" }).tap();
    await phone.getByRole("button", { name: "+ New session", exact: true }).tap();
    const newPR = phone.getByRole("dialog", { name: "New PR session" });
    await newPR.getByRole("combobox", { name: "Prompt" }).tap();
    const options = newPR.getByRole("listbox");
    if (process.env.AW_PR_PREVIEW) {
      await wait(300);
      await phone.screenshot({ path: join(tmpdir(), "aw-pr-session-prompt-mobile.png") });
    }
    assert.ok(await options.evaluate(el => {
      const b = el.getBoundingClientRect();
      return b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth && el.scrollHeight > el.clientHeight;
    }));
    await options.getByRole("option", { name: "Write a prompt…" }).tap();
    await newPR.getByLabel("PR prompt", { exact: true }).waitFor();
    await newPR.getByRole("button", { name: "Choose folder →" }).tap();
    const phoneConnection = phone.locator(".new-session-connection");
    await phoneConnection.waitFor();
    assert.match(await phoneConnection.innerText(), /example-mini · adaptive/);
    await phoneConnection.tap();
    assert.equal(await phone.getByRole("combobox", { name: "Reasoning effort" }).getAttribute("value"), "adaptive");
    await phone.getByRole("button", { name: "Show available models" }).tap();
    const popover = phone.getByRole("listbox", { name: "Codex model options" });
    assert.ok(await popover.evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
    }));
    if (process.env.AW_PR_PREVIEW) await phone.screenshot({ path: join(tmpdir(), "aw-pr-session-model-mobile.png") });
    await popover.getByRole("option", { name: "example-fast", exact: true }).tap();
    await phone.locator(".new-native-session-dialog").getByRole("button", { name: "Cancel" }).tap();
    assert.deepEqual(await savedLaunch(), expectedLaunch, "cancel leaves saved model and effort alone");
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
    await touch.detach();
    await phone.close();
    offline = true;
    const limited = await api("/api/pr/detail?live=1&repo=" + repo + "&number=" + number);
    assert.equal(limited.statusCode, 429);
    const blocked = calls.length;
    await selectWorkspaceView(page, "Pull requests");
    await page.locator(".pr-session-links button").click();
    await page.getByText(/Showing saved data.*Retry after.*min/).waitFor();
    await page.locator(".pr-side .pr-summary").waitFor();
    await visit("Files");
    assert.equal(calls.length, blocked, "reuse saved data during cooldown without hitting GitHub");
    offline = false;
    assert.equal((await api("/api/pr/list?repo=" + repo + "&live=1")).statusCode, 200, "separate search quota");
    await selectWorkspaceView(page, "Pull requests");
    await rows.nth(99).waitFor();
    await reviewsDone();
    const beforeAdd = calls.length;
    await click("+ Repo");
    await page.locator("dialog input").fill("sample/other");
    await click("Add repository");
    await page.locator("dialog").waitFor({ state: "hidden" });
    await rows.nth(99).waitFor();
    await reviewsDone();
    assert.equal(calls.length, beforeAdd + 4, "one title request and three batch review searches");
    assert.equal(calls[beforeAdd].searchParams.get("q"), "repo:sample/other is:pr is:merged");
    assert.equal(calls[beforeAdd].searchParams.get("sort"), "updated");
    await select(page.getByRole("combobox", { name: "PR repository" }), repo);
    await page.locator('.pr-filters button[aria-pressed="true"]').waitFor();
    assert.equal(await stateFilter.getAttribute("value"), "merged");
    assert.equal(await order.getAttribute("value"), "updated");
    await rows.nth(99).waitFor();
    await reviewsDone();
    const beforeLimit = calls.length;
    searchRemaining = 0;
    await select(stateFilter, "Open");
    await rows.getByText("Saved rust title").waitFor();
    await page.getByText(/Showing cached titles.*Retrying at/).waitFor();
    assert.equal(calls.length, beforeLimit + 1);
    await rows.nth(99).waitFor();
    await page.getByText(/Reviews resume at/).waitFor();
    assert.equal(await rows.locator(".pr-author").count(), 100);
    assert.equal(await rows.locator("time").count(), 100);
    assert.equal(calls.length, beforeLimit + 2, "preserve the remaining searches for title lists");
    // Mobile loaded a newer, merged revision of #500. Ignore its stale Open search hit.
    await rows.filter({ hasText: "#601" }).getByText("Review required").waitFor();
    assert.equal(await rows.filter({ hasText: "#500" }).locator(".pr-review").count(), 0);
    assert.equal(calls.length, beforeLimit + 5, "one recovery GET and one review batch after reset");
    assert.ok(calls.slice(beforeLimit).every(url => url.pathname === "/search/issues"), "no PR details during recovery");
    assert.equal(await page.locator(".pr-workspace .pr-detail").count(), 0);

    // The sidebar shares the PR picker and first-message delivery, without PR context.
    const longTemplate = Array.from({ length: 20 }, (_, i) => "Example " + (i + 1)).join("\n");
    await api("/api/prompts", "POST", { title: "Study examples", content: longTemplate });
    await page.goto(base + "/?token=" + token + "&backend=codex&session=" + id);
    await page.locator(".session-pane .xterm").first().waitFor();
    let libraryReads = 0;
    page.on("request", r => { if (new URL(r.url()).pathname === "/api/prompts") libraryReads++; });
    const newSession = page.locator('button[aria-label="New session"]').first();
    const sessionPicker = page.locator(".new-session-prompt");
    const draft = page.getByLabel("Session prompt", { exact: true });
    const send = page.getByRole("button", { name: "Create and send", exact: true });
    await newSession.click();
    assert.equal(await sessionPicker.getAttribute("value"), "");
    assert.equal(libraryReads, 0);
    await select(sessionPicker, "Write a prompt…");
    assert.ok(await send.isDisabled());
    await select(sessionPicker, "Study examples");
    assert.equal(await draft.inputValue(), longTemplate + "\n");
    assert.ok(await draft.evaluate(el => document.activeElement === el && el.selectionStart === el.value.length
      && el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 2));
    assert.equal(libraryReads, 1);
    const question = "Explain just the first example.";
    await page.keyboard.insertText(question);
    assert.equal(await draft.inputValue(), longTemplate + "\n" + question);
    await page.getByLabel("Open to the right").check();
    const opened = page.waitForResponse(r => new URL(r.url()).pathname === "/api/native-sessions/open"
      && r.request().method() === "POST" && r.request().postDataJSON()?.cwd);
    await send.click();
    const task = await (await opened).json();
    await page.locator(".session-pane").nth(1).waitFor();
    for (let i = 0; i < 55 && !(await received()).includes(question + "\x1b[201~\r"); i++) await wait(200);
    assert.equal((await received()).split(question).length, 2, "only one submission across all panes");
    const sent = await received(task.agentSessionId ?? task.id);
    assert.ok(sent.includes("\x1b[200~" + longTemplate.replaceAll("\n", "\r") + "\r" + question + "\x1b[201~\r"));
    await newSession.click();
    assert.equal(await sessionPicker.getAttribute("value"), "");
    await select(sessionPicker, "Study examples");
    assert.equal(await draft.inputValue(), longTemplate + "\n", "one-off edits never overwrite the template");
    await select(sessionPicker, "No prompt");
    assert.equal(await draft.count(), 0);
    assert.ok(await page.getByRole("button", { name: "Create session", exact: true }).isEnabled());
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
