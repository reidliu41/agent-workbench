// Isolated AW, real database, native terminal fixture, browser and simulated GitHub responses.
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { WebSocket, WebSocketServer } from "ws";
import { selectWorkspaceView } from "./workspace-views.mjs";
import { generate, suggestPull, parseLocation } from "../apps/web/src/review/model.ts";
import { locateReview } from "../apps/server/src/reviewDrafts.ts";
import { extractReviewOriginals } from "../packages/core/src/integrations/reviewOriginals.ts";

assert.equal(suggestPull("PR: https://github.com/sample/scheduler/pull/42/files"), "sample/scheduler#42");
assert.equal(suggestPull("sample/scheduler#1 and sample/scheduler#2"), "");
assert.deepEqual(parseLocation("https://github.com/sample/scheduler/blob/main/src/app.ts#L41-L45"), {
  path: "src/app.ts",
  start: 41,
  line: 45,
});
const root = await mkdtemp(join(tmpdir(), "aw-review-"));
const state = join(root, "state.json"),
  store = join(root, "work.json");
const command = join(root, "fixture"),
  socketDir = join(root, "app-server-control");
const server = createServer(),
  wss = new WebSocketServer({ server });
const token = randomUUID(),
  thread = {
    id: randomUUID(),
    name: "Scheduler",
    cwd: root,
    path: join(root, "one.jsonl"),
    preview: "Example",
    createdAt: 1700000000,
    updatedAt: 1700000000,
  };
const repo = "sample/scheduler",
  number = 42,
  ref = { repo, number },
  calls = [],
  errors = [],
  writes = [],
  auth = [];
const baseSha = "b".repeat(40),
  path = "src/scheduler.ts";
let sha = "a".repeat(40);
const example = {
  title: "Check the queue limit",
  body: "Could we check the limit before adding the task?",
  path,
  side: "RIGHT",
  line: 14,
  start: 13,
};
const patch =
  "@@ -12,3 +12,4 @@\n const queue = [];\n-queue.push(task);\n+queue.push(task);\n+checkLimit();\n return queue;\n@@ -88 +89 @@\n-first\n+second";
const locate = (extra) => locateReview({ ...ref, ...example, sha, baseSha, ...extra }, { sha, baseSha }, patch);
assert.match(locate({}).url, /#diff-[a-f0-9]{64}R13-R14$/);
assert.match(locate({ side: "LEFT", line: 13, start: undefined }).url, /L13$/);
assert.equal(locate({ line: 89 }).state, "Invalid");
assert.equal(locate({ line: 90 }).state, "Invalid");
assert.equal(locate({ sha: baseSha }).state, "Outdated");
const template = "用中文提问，说明具体风险。";
const agreed = "The `queue` grows before the check.\n\nWhat happens to the last task?\n\nCould we check first?";
const proposal = (revision) => [
  "[scheduler](https://github.com/" + repo + "/blob/" + revision + "/" + path + "#L14)",
  "标在这里：", "```ts", "checkLimit();", "```", "**推荐英文 Comment：**", "",
  ...agreed.split("\n").map(s => s ? "> " + s : ">"), "", "中文意思：", "> This translation must stay out.",
].join("\n");
const transcript = (...answers) => writeFile(thread.path, answers.map(last_agent_message => JSON.stringify({
  type: "event_msg", payload: { type: "task_complete", last_agent_message },
})).join("\n") + "\n");
assert.deepEqual(extractReviewOriginals("A quote\n> unrelated", ref), []);
assert.deepEqual(extractReviewOriginals("```md\nRecommended comment:\n> nested\n```", ref), []);
assert.equal(extractReviewOriginals("Final comment:\n```markdown\nHi `there`\n```", ref)[0].body, "Hi `there`");
assert.equal(extractReviewOriginals(proposal(sha), ref)[0].body, agreed);
const extra = "Use two sentences only.";
let terminalPrompt;
await generate(
  {
    sample: false,
    send: async (text) => {
      terminalPrompt = text;
    },
  },
  ref,
  sha,
  new AbortController().signal,
  "Use the last finding.",
  "sample passage",
  undefined,
  { template, extra }
);
assert.ok(terminalPrompt.includes(template) && terminalPrompt.includes(extra) && terminalPrompt.includes("sample passage"));
assert.match(terminalPrompt, /aw review save --pr sample\/scheduler#42/);
const original = globalThis.fetch;
const out = process.env.AW_REVIEW_SHOTS;
const shot = async (node, name) => {
  if (out) await node.screenshot({ path: join(out, name + ".png"), animations: "disabled" });
};
const ghToken = randomUUID();
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  if (url.hostname === "127.0.0.1") return original(input, init);
  const response = (item) => new Response(JSON.stringify(item), { headers: { "Content-Type": "application/json" } });
  if (url.hostname === "github.com") {
    auth.push(url.pathname);
    if (url.pathname === "/login/device/code")
      return response({ device_code: "local", user_code: "TEST-1234", interval: 5, expires_in: 600 });
    if (url.pathname === "/login/oauth/access_token") return response({ access_token: ghToken });
    assert.fail(url.pathname);
  }
  assert.equal(url.hostname, "api.github.com");
  if (url.pathname === "/user") return response({ login: "local-reviewer" });
  if (init.method === "POST") {
    assert.equal(url.pathname, "/repos/" + repo + "/pulls/42/reviews");
    assert.equal(init.headers.Authorization, "Bearer " + ghToken);
    const payload = JSON.parse(init.body);
    writes.push(payload);
    return response({ id: 123, state: payload.event === "COMMENT" ? "COMMENTED" : "PENDING" });
  }
  assert.ok(!new Headers(init.headers).has("authorization"));
  const pr = {
    number,
    title: "Enforce queue limits",
    state: "open",
    user: { login: "example" },
    head: { sha },
    base: { sha: baseSha },
    pull_request: {},
    changed_files: 1,
  };
  if (url.pathname.endsWith("/files"))
    return response([{ filename: path, patch, status: "modified", additions: 3, deletions: 2 }]);
  if (url.pathname.endsWith("/42")) return response(pr);
  if (url.pathname.endsWith("/search/issues")) return response({ items: [pr], total_count: 1 });
  return response([]);
};
let app, browser, page;
try {
  await mkdir(socketDir);
  await writeFile(state, JSON.stringify({ threads: [thread] }));
  await transcript("Discuss the queue.");
  await writeFile(
    command,
    (await readFile(new URL("fixtures/codex-cli.mjs", import.meta.url), "utf8")).replace("0.174.0", "0.179.0"),
    { mode: 0o755 }
  );
  await new Promise((resolve) => server.listen(join(socketDir, "app-server-control.sock"), resolve));
  Object.assign(process.env, {
    HOME: root,
    CODEX_HOME: root,
    CODEX_CLI_COMMAND: command,
    AGENT_WORKBENCH_TEST_CODEX_STATE: state,
    AGENT_WORKBENCH_TEST_SKILLS_HOME: root,
    AGENT_WORKBENCH_CAPTURE_DIR: join(root, "captures"),
    AGENT_WORKBENCH_GITHUB_CLIENT_ID: "local-example",
  });
  wss.on("connection", (ws) =>
    ws.on("message", (raw) => {
      const { method, id, params } = JSON.parse(String(raw));
      const reply = (result) => ws.send(JSON.stringify({ id, result }));
      if (method === "initialize") reply({});
      if (method === "thread/turns/list") reply({ data: [{ id: "active", status: "completed" }] });
      if (method === "thread/sample") {
        assert.equal(params.threadId, thread.id);
        calls.push(params.prompt);
        reply({
          sourceTurnId: params.expectedTurnId,
          text: JSON.stringify({
            ...example,
            ...(params.prompt.includes("shorter") ? { body: "Check the limit first?" } : {}),
          }),
        });
      }
    })
  );
  const { createWorkbenchServer } = await import("../apps/server/src/index.ts");
  ({ app } = await createWorkbenchServer({
    token,
    host: "127.0.0.1",
    port: 0,
    storePath: store,
    worktreeRoot: join(root, "projects"),
    skillHome: root,
  }));
  const base = "http://127.0.0.1:" + app.server.address().port;
  const api = (route, body) =>
    fetch(base + "/api/pr/" + route, {
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
  const q = "?repo=" + repo + "&number=" + number;
  const createTemplate = async (title, content) => {
    const response = await app.inject({
      method: "POST",
      url: "/api/prompts",
      headers: { authorization: "Bearer " + token },
      payload: { title, content },
    });
    assert.equal(response.statusCode, 200);
    return response.json();
  };
  const style = await createTemplate("Concise review", template);
  await createTemplate("Long review", "x".repeat(4200));
  assert.equal((await fetch(base + "/api/pr/review" + q)).status, 401);
  assert.equal((await api("review/connect", {})).status, 403);

  browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 1480, height: 860 } });
  page.on("pageerror", (err) => errors.push(err.message));
  page.setDefaultTimeout(5200);
  const opened = [];
  await page.context().route("https://github.com/**", (route) => {
    opened.push(route.request().url());
    return route.fulfill({ status: 200, body: "Local page" });
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const session = "?token=" + token + "&backend=codex&session=" + thread.id;
  await page.goto(base + "/" + session);
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("SESSION"));
  assert.equal(
    await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .some(
          (r) => r.name.includes("ReviewPanel-") || r.name.includes("/api/pr/review?") || r.name.endsWith("/api/prompts")
        )
    ),
    false
  );
  const rv = page.locator(".rv-panel");
  const click = (name, parent = rv) => parent.getByRole("button", { name, exact: true }).click();
  const choose = async (label, name) => {
    await rv.getByRole("combobox", { name: label }).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  const terminal = page.locator(".xterm-screen");
  // Exercise the packaged CLI in a separate process. The first PR has never
  // been opened in the gateway. Only anonymous overview reads are allowed.
  const fixture = join(root, "overview.mjs");
  const requests = join(root, "reads.txt");
  await writeFile(fixture, `
    import { appendFileSync } from "node:fs";
    import assert from "node:assert/strict";
    globalThis.fetch = async (input, init = {}) => {
      assert.equal(init.method ?? "GET", "GET");
      assert.equal(new Headers(init.headers).has("authorization"), false);
      assert.ok(["43", "44"].some(n => input === "https://api.github.com/repos/sample/scheduler/pulls/" + n));
      const number = Number(input.split("/").pop());
      appendFileSync(${JSON.stringify(requests)}, String(number) + "\\n");
      return Response.json({ number, title: "Test revision", state: "open",
        head: { sha: "a".repeat(40) }, base: { sha: "b".repeat(40) }, changed_files: 1 });
    };
  `);
  const cli = (args, input) =>
    JSON.parse(
      execFileSync(process.execPath, ["--import", fixture, "dist/cli/index.js", "review", ...args], {
        input, encoding: "utf8", stdio: "pipe",
        env: { HOME: root, PATH: process.env.PATH, CODEX_THREAD_ID: thread.id, AGENT_WORKBENCH_STORE_PATH: store,
          CODEX_CLI_COMMAND: command, AGENT_WORKBENCH_TEST_CODEX_STATE: state, CODEX_HOME: root },
      })
    );
  const draft = (title) => JSON.stringify({ ...example, title });
  const third = "https://github.com/" + repo + "/pull/43/files";
  const fourth = repo + "#44";
  const saveArgs = (pr, head = sha) => ["save", "--pr", pr, "--sha", head];
  const linked = () => api("links?backendId=codex&sessionId=" + thread.id).then(response => response.json());
  assert.deepEqual(cli(["list"]).links, []);
  assert.throws(() => cli(saveArgs("#43"), draft("Unqualified")));
  assert.throws(() => cli(saveArgs(third), JSON.stringify({ ...example, line: 0 })));
  await assert.rejects(readFile(requests), { code: "ENOENT" });
  const autoDraft = cli(saveArgs(third), draft("First discussion"));
  assert.equal(autoDraft.stage, "Draft");
  await rv.getByText("First discussion", { exact: true }).waitFor();
  await rv.getByText("Verified", { exact: true }).waitFor();
  await page.locator(".pr-session-links").getByText(/#43/).waitFor();
  assert.equal(cli(["list"]).items[0].id, autoDraft.id);
  await shot(rv, "auto-link");
  const initial = cli(["list", "--pr", fourth]);
  assert.equal(initial.linked, false);
  assert.equal(initial.sha, sha);
  assert.throws(() => cli(saveArgs(fourth, baseSha), draft("Outdated")));
  assert.throws(() => cli([...saveArgs(fourth), "--id", autoDraft.id, "--revision", "1"], draft("Wrong PR")));
  assert.deepEqual((await linked()).map(p => p.number), [43]);
  const next = cli(saveArgs(fourth), draft("Second discussion"));
  await rv.getByText("Second discussion", { exact: true }).waitFor();
  await rv.getByText("Verified", { exact: true }).waitFor();
  assert.equal(await rv.getByLabel("Review pull request", { exact: true }).getAttribute("value"), fourth);
  assert.equal(cli(["list"]).links.length, 2);
  assert.throws(() => cli(["save", "--sha", sha], draft("Ambiguous")));
  assert.equal(cli(saveArgs(fourth), draft("Second discussion")).id, next.id);
  assert.equal(cli(["list", "--pr", fourth]).items.length, 1);
  assert.deepEqual((await linked()).map(p => p.number), [44, 43]);
  assert.equal(await readFile(requests, "utf8"), "43\n44\n");
  assert.equal(cli(["list", "--pr", third, "--refresh"]).items[0].id, autoDraft.id);
  assert.equal(await readFile(requests, "utf8"), "43\n44\n43\n");
  assert.equal(writes.length, 0);
  assert.equal(auth.length, 0);
  await click("Close review");
  await rv.waitFor({ state: "hidden" });
  await transcript(proposal(sha));
  assert.throws(() => cli(["save", "--pr", third], draft("Missing revision")));
  assert.throws(() => cli(["save", "--pr", third, "--sha", baseSha, "--original"]));
  const directStart = performance.now();
  const direct = cli(["save", "--pr", third, "--original"]);
  assert.equal(direct.needsLocation, false);
  await rv.getByText("Verified", { exact: true }).waitFor();
  assert.equal(await rv.locator(".rv-body").textContent(), agreed);
  console.log("One CLI command to visible original in closed Review panel (ms)", Math.round(performance.now() - directStart));
  assert.equal(calls.length, 0);
  assert.equal(await readFile(requests, "utf8"), "43\n44\n43\n");
  await click("Close review");
  await transcript("Discuss the queue.");
  for (const n of [43, 44]) {
    assert.equal((await api("link", { repo, number: n, backendId: "codex", sessionId: thread.id, unlink: true })).status, 200);
  }
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("SESSION"));
  console.log("CLI first-save linking, cached reads, revision checks, ambiguity and live panel selection passed.");
  async function reviewSelection(action = "Review") {
    const { x, y } = await terminal.boundingBox();
    await page.mouse.move(x + 2, y + 2);
    await page.mouse.down();
    await page.mouse.move(x + 64, y + 2, { steps: 10 });
    await page.mouse.up();
    await click(action, page.locator(".side-ask"));
  }
  await reviewSelection();
  await rv.getByLabel("Link review PR").fill("https://github.com/" + repo + "/pull/42");
  await click("Link PR");
  await rv.getByText("Verified", { exact: true }).waitFor();
  assert.equal(calls.length, 1);
  assert.match(calls[0], /SESS/);
  assert.ok(!calls[0].includes(template));
  const instructions = rv.getByLabel("Additional instructions");
  const picker = rv.getByRole("combobox", { name: "Review prompt" });
  const promptKey = "agent-workbench.review-prompt";
  assert.equal(await picker.getAttribute("value"), "");
  await choose("Review prompt", "Long review");
  await click("From discussion");
  await rv.getByText(/exceed the side request limit/).waitFor();
  assert.equal(calls.length, 1);
  await choose("Review prompt", "Concise review");
  await click("Preview");
  await rv.getByText(template, { exact: true }).waitFor();
  await click("Hide");
  await instructions.fill(extra);
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), promptKey), style.id);
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  assert.ok(!stored.includes(template) && !stored.includes(extra));
  await click("From discussion");
  await rv.getByText(/Already saved/).waitFor();
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes(template) && calls[1].includes(extra));
  await shot(rv, "review");
  assert.equal(await rv.locator(".rv-card").count(), 1);
  await choose("Refine comment", "Shorter");
  await rv.getByText("Check the limit first?", { exact: true }).waitFor();
  assert.ok(calls.at(-1).includes(extra) && calls.at(-1).includes(template));
  const versions = rv.getByRole("group", { name: "Previous versions" });
  assert.equal(await versions.locator("details").count(), 1);
  assert.equal(await versions.locator("details[open]").count(), 0);
  assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").filter(r => r.name.includes("&history=")).length), 0);
  await rv.locator(".rv-history summary").last().click();
  await click("Copy v1");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), example.body);
  await click("Restore in editor");
  assert.equal(await rv.getByLabel("Review comment").inputValue(), example.body);
  await click("Cancel");
  await choose("Draft status", "Ready");
  await rv.getByText("1 ready", { exact: false }).waitFor();
  assert.equal(await rv.getByText("Review & submit").count(), 0);
  await click("Edit");
  await rv.getByLabel("Review comment").fill("Would checking first avoid exceeding the queue limit?");
  await click("Save draft");
  await rv.locator('[data-stage="Draft"]').waitFor();
  const list = async () => (await (await api("review" + q)).json()).items;
  const first = (await list())[0];
  assert.equal(first.version, 3);
  assert.equal(await versions.locator("details").count(), 2);
  assert.equal(await versions.locator("details[open]").count(), 0);
  await shot(rv, "review-versions");
  assert.equal((await api("review" + q, { id: first.id, revision: 1, stage: "Added" })).status, 409);
  const popup = page.waitForEvent("popup");
  await click("Copy & Open GitHub ↗");
  const tab = await popup;
  await tab.waitForURL(/\/files#diff-\w+R13-R14/);
  await page.bringToFront();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), first.body);
  assert.equal((await list())[0].stage, "Draft");
  await tab.close();
  await click("Mark added");
  await rv.locator('[data-stage="Added"]').waitFor();
  assert.deepEqual(auth, []);
  assert.deepEqual(writes, []);
  await click("+ Manual");
  const file = rv.getByLabel("File path");
  await file.pressSequentially(path + ":13-14");
  await file.press("Tab");
  assert.equal(await file.inputValue(), path);
  assert.equal(await rv.getByLabel("First line").inputValue(), "13");
  assert.equal(await rv.getByLabel("Last line").inputValue(), "14");
  await rv.getByLabel("Review comment").fill("Try a second point.");
  await rv.getByLabel("Review comment").press("Control+Enter");
  await rv.getByText("Verified", { exact: true }).waitFor();
  await click("Pin");
  await click("Unpin");
  await click("Delete");
  await click("Delete draft");
  await rv.locator(".rv-card-title").nth(1).waitFor({ state: "detached" });
  await click("Close review");
  // A selected passage must wait for the saved template, even on a slow response.
  await page.route(
    "**/api/prompts",
    async (route) => {
      await delay(250);
      await route.continue();
    },
    { times: 1 }
  );
  await reviewSelection();
  await rv.getByText("Verified", { exact: true }).waitFor();
  assert.equal(calls.length, 4);
  assert.ok(calls.at(-1).includes(template) && !calls.at(-1).includes(extra));
  assert.equal(await instructions.inputValue(), "");
  assert.equal(await rv.locator(".rv-card").count(), 2);
  await instructions.fill(extra);
  await choose("Refine comment", "Custom");
  await rv.getByPlaceholder("How should the comment change?").fill("Mention ordering");
  await click("Refine draft");
  await rv.getByText("Saved locally · v2").waitFor();
  assert.ok([template, extra, "Mention ordering"].every((text) => calls.at(-1).includes(text)));
  await click("Delete");
  await click("Delete draft");
  await rv.locator(".rv-card-title").nth(1).waitFor({ state: "detached" });
  await click("Close review");
  assert.equal(cli(["list"]).items.length, 1);
  const second = cli(
    ["save", "--sha", sha],
    JSON.stringify({ ...example, title: "Previous behavior", line: 13, start: undefined, side: "LEFT" })
  );
  await rv.getByText("Previous behavior", { exact: true }).waitFor();
  await rv.getByText("Verified", { exact: true }).waitFor();
  await choose("Draft status", "Ready");
  await rv.getByText("1 ready", { exact: false }).waitFor();
  assert.equal(
    (
      await api("review/submit" + q, {
        confirm: true,
        items: [{ id: second.id, revision: 2 }],
        summary: "Review",
        event: "COMMENT",
      })
    ).status,
    403
  );
  await page.reload();
  await rv.getByText("Previous behavior", { exact: true }).waitFor();
  await picker.filter({ hasText: style.title }).waitFor();
  assert.equal(await instructions.inputValue(), "");
  await shot(rv, "review-cards");
  await choose("Review prompt", "Default · English");
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), promptKey), null);
  const callCount = calls.length;
  await transcript(proposal(baseSha), "The review panel is open.");
  const originalList = cli(["list", "--discussion"]).originals;
  assert.equal(originalList.length, 1);
  assert.equal(originalList[0].body, agreed);
  const saveOriginal = ["save", "--sha", sha, "--original", originalList[0].key];
  assert.throws(() => cli([...saveOriginal, "--id", second.id, "--revision", "1"]));
  const start = performance.now();
  await click("Save original");
  await rv.getByText("Outdated", { exact: true }).waitFor();
  console.log("Original click to visible local draft (ms)", Math.round(performance.now() - start));
  assert.equal(await rv.locator(".rv-body").textContent(), agreed);
  assert.equal(await rv.getByText("Copy & Open GitHub ↗").isDisabled(), true);
  const kept = (await list())[0];
  assert.deepEqual([kept.sha, kept.path, kept.line, kept.body], [baseSha, path, 14, agreed]);
  assert.equal((await list()).find(d => d.id === second.id).revision, 2);
  await shot(rv, "review-original");
  const dedup = cli(saveOriginal);
  assert.equal(dedup.needsLocation, true);
  assert.equal(dedup.id, kept.id);
  assert.equal(cli(["save", "--original"]).id, kept.id);
  await rv.getByText("Outdated", { exact: true }).waitFor();
  await transcript(proposal(sha));
  assert.throws(() => cli(saveOriginal));
  await click("From discussion");
  await rv.getByText("Verified", { exact: true }).waitFor();
  assert.equal(await rv.locator(".rv-body").textContent(), agreed);
  await click("Copy");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), agreed);
  await transcript(proposal(sha) + "\n\nRecommended comment:\n> A different finding.");
  assert.throws(() => cli(["save", "--sha", sha, "--original"]));
  await click("Save original");
  await rv.getByText("Choose the original comment to save.").waitFor();
  assert.equal(await rv.getByText("Save this comment", { exact: true }).count(), 2);
  await transcript(proposal(sha), "Checking https://github.com/" + repo + "/pull/333");
  assert.deepEqual(cli(["list", "--discussion"]).originals, []);
  await transcript("A discussion without a proposed comment.");
  await click("Save original");
  await rv.getByText(/No labelled comment/).waitFor();
  await click("Close review");
  const selectedStart = performance.now();
  await reviewSelection("Save as is");
  await rv.getByText(/Use Edit to choose a file/).waitFor();
  console.log("Selection to visible local draft (ms)", Math.round(performance.now() - selectedStart));
  const captured = (await list())[0];
  assert.match(captured.body, /^SESS/);
  assert.equal(captured.line, 0);
  assert.equal((await api("review" + q, { id: captured.id, revision: 1, stage: "Ready" })).status, 400);
  assert.equal(await rv.getByText("Copy & Open GitHub ↗").isDisabled(), true);
  await click("Edit");
  assert.equal(await rv.getByLabel("Review comment").inputValue(), captured.body);
  await rv.getByLabel("File path").fill(path + ":14");
  await rv.getByLabel("File path").press("Tab");
  await click("Save draft");
  await rv.getByText("Verified", { exact: true }).waitFor();
  await transcript(proposal(sha));
  const revise = ["save", "--original", "--id", captured.id, "--revision"];
  assert.equal(cli([...revise, "2"]).version, 3);
  await rv.getByText(/v3 · Latest/).waitFor();
  assert.equal(await rv.locator(".rv-detail > .rv-body").textContent(), agreed);
  assert.equal(await versions.locator("details").count(), 2);
  assert.equal(await versions.locator("details[open]").count(), 0);
  await versions.locator("summary").first().click();
  await click("Copy v2");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), captured.body);
  assert.equal(cli([...revise, "3"]).version, 3);
  await transcript(proposal(sha).replace("check first?", "check before enqueueing?"));
  await choose("Refine comment", "Use original");
  await rv.getByText(/v4 · Latest/).waitFor();
  assert.equal(await rv.locator(".rv-detail > .rv-body").textContent(), agreed.replace("check first?", "check before enqueueing?"));
  assert.equal(await versions.locator("details[open]").count(), 0);
  await transcript("A discussion without a proposed comment.");
  assert.equal(calls.length, callCount);
  assert.equal(writes.length, 0);
  // Keep later batch, stale location and mobile scenarios independent of these cards.
  for (const d of await list()) {
    if (![second.id, first.id].includes(d.id))
      assert.equal((await api("review" + q, { id: d.id, revision: d.revision, remove: true })).status, 200);
  }
  await click("Close review");
  await selectWorkspaceView(page, "Settings");
  const toggle = page.getByRole("switch", { name: "Enable GitHub submission" });
  assert.equal(await toggle.getAttribute("aria-checked"), "false");
  assert.deepEqual(auth, []);
  await toggle.click();
  await click("Connect GitHub", page);
  await page.getByText("TEST-1234").waitFor();
  await page.getByText(/Connected as @local-reviewer/).waitFor({ timeout: 9000 });
  await shot(page.locator(".rv-settings"), "review-settings");
  await page.locator(".native-session-row").filter({ hasText: thread.name }).first().click();
  await click("Dev", page);
  await click("Review", page.getByRole("group", { name: "Dev tools" }));
  await click("Review & submit");
  await rv.getByLabel("Review summary").fill("One detail about admission.");
  await click("Review selection");
  assert.equal(writes.length, 0);
  await click("Confirm & publish");
  await rv.getByText(/Review published/).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].comments[0].side, "LEFT");
  assert.equal(writes[0].commit_id, sha);
  assert.equal((await list())[0].stage, "Submitted");
  // Draft-only delivery must omit the event, and only send the selected comments.
  await click("From discussion");
  await rv.getByText("Verified", { exact: true }).waitFor();
  assert.ok(!calls.at(-1).includes(template) && !calls.at(-1).includes(extra));
  await choose("Draft status", "Ready");
  await rv.getByText("1 ready", { exact: false }).waitFor();
  await click("Review & submit");
  await choose("Review action", "Save GitHub drafts");
  await click("Review selection");
  await click("Confirm drafts");
  await rv.getByText(/Added to your GitHub drafts/).waitFor();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].event, undefined);
  assert.equal(writes[1].comments[0].start_line, 13);
  assert.equal(writes[1].comments[0].line, 14);
  await click("Close review");
  await page.locator(".pr-session-links button").first().click();
  await click("Files", page.locator(".pr-detail"));
  await page.locator(".pr-file summary").first().click();
  await page.locator('.pr-line-number[data-kind="+"]').first().click();
  assert.equal(await rv.getByLabel("File path").inputValue(), path);
  assert.equal(await rv.getByLabel("First line").inputValue(), "13");
  await rv.getByLabel("Review comment").fill("Can this fail?");
  await click("Save draft");
  await rv.getByText("Verified", { exact: true }).waitFor();
  sha = "c".repeat(40);
  await click("Copy & Open GitHub ↗");
  await rv.getByText("Outdated", { exact: true }).waitFor();
  assert.equal(writes.length, 2);
  assert.equal(await rv.getByRole("button", { name: "Copy & Open GitHub ↗" }).isDisabled(), true);
  await click("Edit");
  assert.equal(await rv.getByRole("button", { name: "Save draft" }).isDisabled(), true);
  await click("Cancel");
  await click("Close review");
  await page.locator(".pr-file[open]").waitFor();
  const phone = await browser.newPage({ viewport: { width: 375, height: 720 }, isMobile: true, hasTouch: true });
  phone.setDefaultTimeout(6000);
  await phone.goto(base + "/mobile/" + session);
  await phone.locator(".mobile-tools").tap();
  await phone.getByRole("button", { name: "Dev", exact: true }).tap();
  await phone.getByRole("group", { name: "Dev tools" }).getByRole("button", { name: "Review", exact: true }).tap();
  const mobile = phone.locator(".rv-panel");
  await mobile.getByText("Previous behavior").waitFor();
  await mobile.getByRole("combobox", { name: "Review prompt" }).tap();
  await phone.getByRole("option", { name: "Concise review" }).tap();
  await mobile.getByLabel("Additional instructions").fill(extra);
  assert.ok(
    await mobile.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth + 1)
  );
  await shot(mobile, "review-mobile");
  assert.equal(await mobile.getByText("Review & submit").count(), 0);
  const remove = await app.inject({
    method: "DELETE",
    url: "/api/prompts/" + style.id,
    headers: { authorization: "Bearer " + token },
  });
  assert.equal(remove.statusCode, 200);
  await phone.reload();
  await mobile.getByText(/Saved prompt removed/).waitFor();
  const fromDiscussion = mobile.getByRole("button", { name: "From discussion" });
  assert.ok(await fromDiscussion.isDisabled());
  assert.equal(await mobile.getByLabel("Additional instructions").inputValue(), "");
  await mobile.getByRole("combobox", { name: "Review prompt" }).tap();
  await phone.getByRole("option", { name: "Default · English" }).tap();
  assert.ok(await fromDiscussion.isEnabled());
  assert.deepEqual(errors, []);
  console.log(
    "PR review passed: saved prompts, temporary instructions, selection, refinement, version history, copy and jump, CLI notices, consent, simulated publication, location changes and mobile."
  );
} catch (e) {
  console.error(
    errors,
    await page
      ?.locator(".rv-panel")
      .first()
      .innerText({ timeout: 250 })
      .catch(() => "")
  );
  if (page) await shot(page, "review-error");
  throw e;
} finally {
  await browser?.close();
  if (app?.server.listening) {
    const base = "127.0.0.1:" + app.server.address().port;
    const tasks = await (await fetch("http://" + base + "/api/tasks?token=" + token)).json();
    const ws = new WebSocket("ws://" + base + "/ws?token=" + token);
    await once(ws, "open");
    for (const task of tasks) ws.send(JSON.stringify({ type: "terminal.stop", taskId: task.id }));
    ws.close();
    await once(ws, "close");
  }
  for (const peer of wss.clients) peer.terminate();
  wss.close();
  server.close();
  await app?.close();
  await delay(100);
  await rm(root, { recursive: true, force: true });
}
