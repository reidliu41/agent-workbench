// npm run build:package && npm run smoke:uploads
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";

const root = await mkdtemp(join(tmpdir(), "aw-upload-test-"));
const path = name => join(root, name);
const token = randomUUID();
const task = { id: randomUUID(), projectId: "demo", backendId: "codex", worktreePath: root, status: "completed" };
const filename = (extension = "png") => "clipboard-2026-04-08T00-00-00-000Z-" + randomUUID().slice(0, 8) + "." + extension;
const put = async (file, age = 45) => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "test");
  const stamp = new Date(Date.now() - age * 86_400_000);
  await utimes(file, stamp, stamp);
  return file;
};
let app, browser;
try {
  Object.assign(process.env, {
    HOME: root, CODEX_HOME: path("cx"), CLAUDE_CONFIG_DIR: path("cc"), XDG_DATA_HOME: path("data"),
    XDG_CONFIG_HOME: path("config"), OPENCODE_DB: path("oc.db"), AGENT_WORKBENCH_TEST_SKILLS_HOME: root,
    AGENT_WORKBENCH_STORE_PATH: path("store.json"), AGENT_WORKBENCH_CAPTURE_DIR: path("captures"),
    CODEX_CLI_COMMAND: path("missing"), CLAUDE_CLI_COMMAND: path("missing"), OPENCODE_CLI_COMMAND: path("missing"),
  });
  assert.equal(homedir(), root);
  await writeFile(path("store.json"), JSON.stringify({ projects: [{ id: "demo", name: "Demo", path: root }], tasks: [task] }));
  const { createWorkbenchServer } = await import("../apps/server/src/index.ts");
  ({ app } = await createWorkbenchServer({ host: "127.0.0.1", port: 0, token, skillHome: root, worktreeRoot: path("worktrees") }));
  const base = "http://127.0.0.1:" + app.server.address().port;
  const preview = "/api/uploads/preview", cleanup = "/api/uploads/cleanup";
  const post = async (url, payload, status = 200) => {
    const res = await app.inject({ method: "POST", url, headers: { authorization: "Bearer " + token }, payload });
    assert.equal(res.statusCode, status, res.body);
    return res.json();
  };
  for (const url of [preview, cleanup]) assert.equal((await app.inject({ method: "POST", url })).statusCode, 401);
  assert.equal((await post(preview)).groups[0].ages[0].count, 0);

  const directory = path(".agent-workbench/uploads");
  await mkdir(dirname(directory), { recursive: true });
  const linked = await put(path("outside/Example/" + task.id + "/" + filename()));
  await symlink(path("outside"), directory);
  await post(preview, undefined, 500);
  await rename(directory, path("linked-uploads"));
  const upload = await post("/api/sessions/" + task.id + "/uploads/images", {
    mimeType: "image/png", contentBase64: Buffer.from("test").toString("base64"),
  });
  const demo = join(directory, "Demo", task.id);
  assert.equal(dirname(upload.path), demo);
  const old = await put(join(demo, filename("heic")));
  const other = await put(join(directory, "Other", randomUUID(), filename("jpg")), 8);
  const unchanged = [
    linked, await put(path("captures/screenshot.png")), await put(join(demo, "photo.png")),
    await put(join(demo, "clipboard-manual.png")), await put(join(demo, filename("txt"))),
    await put(join(demo, "nested", filename())), await put(join(directory, filename())),
  ];
  await symlink(path("outside/Example"), join(directory, "Foreign"));
  await symlink(dirname(linked), join(directory, "Demo", randomUUID()));
  await symlink(linked, join(demo, filename()));
  await link(linked, join(demo, filename()));

  const snapshot = await post(preview);
  assert.deepEqual(snapshot.groups[0].ages[0], { count: 3, bytes: 12 });
  assert.deepEqual(snapshot.groups[0].ages[30], { count: 1, bytes: 4 });
  assert.ok(!JSON.stringify(snapshot).includes(task.id));
  const request = { id: snapshot.id, project: "", days: 0, confirm: true };
  await post(cleanup, { ...request, confirm: false }, 400);
  await post(cleanup, { ...request, days: -1 }, 400);
  await post(cleanup, { ...request, project: "../outside" }, 400);
  await post(cleanup, { ...request, path: linked }, 400);
  await post(cleanup, { ...request, id: randomUUID() }, 409);
  assert.equal(await readFile(old, "utf8"), "test");

  browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
  for (const mobile of [false, true]) {
    const view = mobile ? "phone" : "desktop";
    const page = await browser.newPage({ viewport: mobile ? { width: 375, height: 760 } : { width: 1360, height: 820 },
      isMobile: mobile, hasTouch: mobile });
    page.setDefaultTimeout(7000);
    const calls = [], errors = [];
    page.on("request", req => { if (req.url().includes("/api/uploads/")) calls.push(req.url()); });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base + (mobile ? "/mobile/" : "/") + "?view=settings&token=" + token);
    const panel = page.getByRole("region", { name: "Uploaded screenshots" });
    const click = name => panel.getByRole("button", { name }).click();
    const choose = async (name, option) => {
      await panel.getByRole("combobox", { name }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    await panel.waitFor();
    assert.deepEqual(calls, []);
    await click("Scan uploads");
    const count = panel.getByRole("status");
    await count.waitFor();
    assert.equal(await count.innerText(), mobile ? "No matching images" : "1 image · 4 B");
    if (mobile) assert.ok(await panel.getByRole("button", { name: "Delete images…" }).isDisabled());
    await choose("Image age", "All ages");
    await choose("Upload project", mobile ? "Other" : "Demo");
    assert.equal(await count.innerText(), mobile ? "1 image · 4 B" : "2 images · 8 B");
    if (!mobile) await choose("Image age", "Older than 30 days");
    assert.equal(calls.length, 1);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.AW_UPLOAD_SHOTS) await panel.screenshot({ path: join(process.env.AW_UPLOAD_SHOTS, view + ".png") });
    await click("Delete images…");
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    assert.equal(calls.length, 1);
    const target = mobile ? other : old;
    assert.equal(await readFile(target, "utf8"), "test");
    await click("Delete images…");
    await dialog.getByRole("button", { name: "Delete images", exact: true }).click();
    await panel.getByText("Deleted 1 image · 4 B").waitFor();
    await assert.rejects(readFile(target), { code: "ENOENT" });
    assert.equal(await readFile(upload.path, "utf8"), "test");
    assert.deepEqual(errors, []);
    await page.close();
    console.log(view + " Settings preview, age, project, cancel and delete passed.");
  }

  await post(preview);
  await post(preview);
  const before = await post(preview);
  await post(cleanup, request, 409); // a fourth preview expires the oldest one
  await writeFile(upload.path, "edited");
  const recent = await put(join(demo, filename("webp")), 0);
  const once = { ...request, id: before.id };
  assert.deepEqual(await post(cleanup, once), { count: 0, bytes: 0, skipped: 1 });
  await post(cleanup, once, 409);
  assert.equal(await readFile(recent, "utf8"), "test");
  assert.equal(await readFile(upload.path, "utf8"), "edited");
  const removeAll = await post(preview);
  const fresh = await put(join(demo, filename()), 0);
  assert.deepEqual(await post(cleanup, { ...request, id: removeAll.id }), { count: 2, bytes: 10, skipped: 0 });
  await assert.rejects(readFile(upload.path), { code: "ENOENT" });
  assert.equal(await readFile(fresh, "utf8"), "test");
  const last = await post(preview);
  await rename(demo, path("moved"));
  await symlink(path("moved"), demo);
  assert.deepEqual(await post(cleanup, { ...request, id: last.id }), { count: 0, bytes: 0, skipped: 1 });
  assert.equal(await readFile(fresh, "utf8"), "test");
  for (const file of unchanged) assert.equal(await readFile(file, "utf8"), "test");
  assert.ok(JSON.parse(await readFile(path("store.json"), "utf8")).tasks.some(item => item.id === task.id));
  console.log("Real upload, access checks, file scope, stale previews, links and session preservation passed.");
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
