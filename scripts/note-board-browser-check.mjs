// After building the web app, run AGENT_WORKBENCH_BROWSER_CHECK=scripts/note-board-browser-check.mjs node scripts/native-smoke.mjs
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { chromium } from "playwright-core";
import { selectWorkspaceView } from "./workspace-views.mjs";

const { base, token, storePath } = JSON.parse(process.argv[2]);
assert.match(storePath, /\/aw-native-smoke-[^/]+\/store.json$/);
const endpoint = base + "/api/note-board";
const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
async function write(action, expected = 200) {
  const response = await fetch(endpoint, { method: "PATCH", headers, body: JSON.stringify(action) });
  assert.equal(response.status, expected, await response.clone().text());
  return response.json();
}
const read = async (suffix = "") => (await fetch(endpoint + suffix, { headers })).json();
const button = (p, name) => p.getByRole("button", { name, exact: true });
const preview = process.env.AW_BOARD_PREVIEW;
const shot = (p, name) => preview && p.screenshot({ path: preview + "-" + name + ".png" });
const browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
const page = await browser.newPage({ viewport: { width: 1510, height: 870 } });
const errors = [], requests = [];
page.on("pageerror", e => errors.push(e.message));
page.on("request", r => requests.push(r.url()));
page.setDefaultTimeout(6000);
async function choose(p, label, name) {
  await p.getByRole("combobox", { name: label, exact: true }).click();
  await p.getByRole("option", { name: new RegExp(name + "$") }).click();
}
async function move(from, to) {
  const a = await from.boundingBox(), b = await to.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 15, b.y + 8, { steps: 15 });
  await page.mouse.up();
}
async function checkCompactCard(card, column) {
  assert.equal(await card.locator("strong").textContent(), "Plan a weekend hike");
  assert.equal(await card.locator(".nb-stage").textContent(), column);
  assert.equal(await card.locator(".nb-priority").textContent(), "High");
  assert.equal(await card.locator("time").getAttribute("datetime"), "2027-01-09");
  assert.doesNotMatch(await card.innerText(), /trail conditions/);
  assert(await card.evaluate(el => {
    const meta = el.querySelector(".nb-meta");
    const stage = el.querySelector(".nb-stage");
    return el.offsetHeight <= 66 && meta.scrollWidth <= meta.clientWidth && stage.scrollWidth <= stage.clientWidth &&
      el.querySelector("strong").getBoundingClientRect().bottom <= meta.getBoundingClientRect().top;
  }), "Title and metadata should fit on two lines");
}
try {
  await page.goto(base + "/?backend=codex&token=" + token);
  await page.locator(".native-session-row").first().waitFor();
  assert(!requests.some(u => u.includes("NoteBoard-") || u.includes("/api/note-board")));
  assert.equal((await fetch(endpoint)).status, 401);
  await assert.rejects(stat(storePath + ".note-board.sqlite"), { code: "ENOENT" });
  await selectWorkspaceView(page, "Note Board");
  const board = page.locator(".note-board");
  await board.locator(".nb-column").first().waitFor();
  assert.deepEqual(await board.locator(".nb-column h3").allTextContents(), ["To do", "Doing", "Done"]);
  assert.equal(await board.locator(".nb-card").count(), 0);
  assert.equal((await stat(storePath + ".note-board.sqlite")).mode & 0o777, 0o600);
  const dialog = page.getByRole("dialog");
  const close = async () => { await button(dialog, "Close").click(); await dialog.waitFor({ state: "detached" }); };
  await button(board, "+ Column").click();
  await dialog.getByLabel("Column name").fill("Waiting");
  await button(dialog, "Lilac").click();
  await button(dialog, "Add column").click();
  await page.locator('[data-column="4"]').waitFor();
  await move(page.locator('[data-column="4"] > header'), page.locator('[data-column="3"] > header'));
  await page.locator('[data-column="4"]:nth-child(3)').waitFor();
  await button(board, "+ Note").click();
  await dialog.getByLabel("Title", { exact: true }).fill("Plan a weekend hike");
  await choose(page, "Priority", "High");
  await dialog.getByLabel("Due date").fill("2027-01-09");
  await dialog.getByLabel("Markdown").fill("Plan **two routes** and check trail conditions.");
  await button(dialog, "Preview").click();
  await dialog.locator(".notes-preview strong").waitFor();
  for (const task of ["Compare routes", "Pack a rain jacket"]) {
    await dialog.getByLabel("Checklist item").fill(task);
    await dialog.getByLabel("Checklist item").press("Enter");
  }
  await button(dialog, "+ Link session").click();
  await dialog.getByLabel("Search sessions to link").fill("Saved Codex 2");
  await dialog.locator(".nb-picker button.secondary").click();
  await button(dialog, "Create note").click();
  await dialog.waitFor({ state: "detached" });
  const card = page.locator('[data-card="1"]');
  await checkCompactCard(card, "To do");
  await card.click();
  assert.equal(await dialog.locator(".notes-preview strong").textContent(), "two routes");
  await dialog.getByRole("checkbox", { name: "Compare routes" }).click();
  await dialog.getByText("1/2").waitFor();
  for (const entry of ["Found a good trail map.", "Check the forecast on Friday."]) {
    await dialog.getByLabel("Progress update").fill(entry);
    await button(dialog, "Add update").click();
    await dialog.getByText(entry).waitFor();
  }
  await shot(page, "detail");
  await close();
  const data = await read();
  const note = data.cards[0];
  assert.equal(note.commentCount, 2);
  assert.equal(note.linkCount, 1);
  assert.equal(note.checkedCount, 1);
  assert.equal(note.priority, "High");
  assert(!("body" in note || "links" in note || "comments" in note || "checklist" in note));
  assert(!requests.some(u => u.includes("/native-sessions/open")));
  const doing = page.locator('[data-column="2"]');
  await move(card, doing.locator(".nb-add"));
  await doing.locator(".nb-card").waitFor();
  await checkCompactCard(card, "Doing");
  assert.equal(await card.locator('[title="Checklist"]').textContent(), "1/2");
  assert.equal(await card.locator('[title="Updates"]').textContent(), "2");
  assert.equal(await card.locator('[title="Linked sessions"]').textContent(), "1");
  await page.setViewportSize({ width: 2240, height: 870 });
  await checkCompactCard(card, "Doing");
  assert(await card.locator("progress").isVisible());
  await shot(card, "compact");
  await page.setViewportSize({ width: 1510, height: 870 });
  await write({ type: "note.delete", id: note.id, revision: note.revision }, 409);
  await write({ type: "column.delete", id: 2, revision: 1 }, 400);
  const simple = { columnId: 1, title: "Book a bike service", priority: "Low", due: "", checklist: [], links: [], body: "Check the brakes and chain." };
  await write({ type: "note.add", note: { ...simple, due: "2027-02-30" } }, 400);
  const detail = await read("/1");
  await write({ type: "note.add", note: { ...simple, links: [...detail.links, ...detail.links] } }, 400);
  await write({ type: "note.add", note: simple });
  await write({ type: "note.add", note: { ...simple, title: "Renew library books", priority: "Urgent", body: "" } });
  await write({ type: "note.add", note: { ...simple, title: "Pick a workshop date", columnId: 4, body: "Waiting for the community center.", priority: "Medium" } });
  await write({ type: "note.add", note: { ...simple, title: "Organize travel photos", columnId: 3, priority: "None", body: "" } });
  await page.reload();
  await doing.locator(".nb-card").waitFor();
  await move(page.locator('[data-card="3"]'), page.locator('[data-card="2"]'));
  await page.locator('[data-card="3"]:first-child').waitFor();
  await shot(page, "board");
  await choose(page, "Filter by priority", "High");
  assert.equal(await board.locator(".nb-card").count(), 1);
  await card.click();
  await button(dialog, "Edit note").click();
  await choose(page, "Column", "Waiting");
  await button(dialog, "Save").click();
  await dialog.locator(".nb-attributes").getByText("Waiting").waitFor();
  await dialog.locator(".nb-update").first().getByText("Edit").click();
  await dialog.getByLabel("Progress update").fill("Picked the lakeside trail.");
  await button(dialog, "Save update").click();
  await dialog.getByText("Picked the lakeside trail.").waitFor();
  await dialog.locator(".nb-linked").click();
  await page.waitForURL(/session=00000000-0000-4000-8000-000000000002/);
  await page.locator(".xterm-rows").first().waitFor();
  await page.goBack();
  await page.locator('[data-column="4"] [data-card="1"]').waitFor();
  assert.equal((await read("/1")).comments[0].text, "Picked the lakeside trail.");

  const phone = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  phone.setDefaultTimeout(6000);
  phone.on("pageerror", e => errors.push(e.message));
  await phone.goto(base + "/mobile/?token=" + token);
  await button(phone.locator(".mobile-nav"), "Notes").tap();
  await phone.locator(".nb-card").first().waitFor();
  await checkCompactCard(phone.locator('[data-card="1"]'), "Waiting");
  await shot(phone, "phone");
  const client = await phone.context().newCDPSession(phone);
  const handle = await phone.locator('[data-card="2"] .nb-grip').boundingBox();
  const touch = (type, x, y) => client.send("Input.dispatchTouchEvent",
    { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await touch("touchStart", handle.x + 14, handle.y + 14);
  await touch("touchMove", 340, 250);
  await touch("touchMove", 360, 247);
  await phone.waitForFunction(() => document.querySelector(".nb-track").scrollLeft > 140);
  await touch("touchMove", 242, 240);
  await touch("touchEnd");
  await phone.locator('[data-column="2"] [data-card="2"]').waitFor();
  await phone.locator(".nb-track").evaluate(element => { element.scrollLeft = 0; });
  await phone.locator('[data-card="3"]').tap();
  await button(phone, "Edit note").tap();
  await choose(phone, "Column", "Done");
  await button(phone, "Save").tap();
  await phone.locator(".nb-attributes").getByText("Done").waitFor();
  await shot(phone, "phone-detail");
  assert(await phone.locator("dialog").evaluate(d => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().bottom <= innerHeight));
  await button(phone, "Delete note").tap();
  await button(phone, "Delete").tap();
  await phone.locator("dialog").waitFor({ state: "detached" });
  assert.equal((await read()).cards.length, 4);
  await button(phone, "+ Note").tap();
  const phoneDialog = phone.getByRole("dialog");
  await phoneDialog.getByLabel("Title", { exact: true }).fill("Keep this draft");
  await button(phoneDialog, "Close").tap();
  await button(phoneDialog, "Cancel").tap();
  assert.equal(await phoneDialog.getByLabel("Title", { exact: true }).inputValue(), "Keep this draft");
  await button(phoneDialog, "Close").tap();
  await button(phoneDialog, "Discard").tap();
  await phoneDialog.waitFor({ state: "detached" });
  const empty = await write({ type: "column.add", name: "Optional", color: "Rose", completed: false });
  const last = empty.columns.at(-1);
  await write({ type: "column.edit", id: last.id, revision: last.revision, name: "Archive", color: "Sky", completed: true });
  await write({ type: "column.delete", id: last.id, revision: last.revision }, 409);
  await write({ type: "column.delete", id: last.id, revision: last.revision + 1 });
  const linked = await read("/1");
  const { note: updated } = await write({ type: "comment.delete", id: linked.id, revision: linked.revision, commentId: linked.comments[0].id });
  assert.equal(updated.comments.length, 1);
  await write({ type: "note.delete", id: updated.id, revision: updated.revision });
  assert.equal((await fetch(endpoint + "/1", { headers })).status, 404);
  const sessions = await (await fetch(base + "/api/native-sessions?backendId=codex", { headers })).json();
  assert(sessions.sessions.some(s => s.id === linked.links[0].sessionId));
  assert.deepEqual(errors, []);
} catch (error) {
  await shot(page, "error");
  console.error(errors, await page.locator(".error").allTextContents());
  throw error;
} finally { await browser.close(); }
