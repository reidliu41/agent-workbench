// npm run build:package && npm run smoke:backup
import { selectWorkspaceView } from "./workspace-views.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import Database from "better-sqlite3";
import { chromium } from "playwright-core";
import { example } from "../apps/web/src/learn/lesson.ts";

const root = await mkdtemp(join(tmpdir(), "aw-export-test-"));
const tmp = join(root, "scratch"), token = randomUUID(), excluded = randomUUID();
const path = name => join(root, name);
const put = async (name, text) => {
  await mkdir(dirname(path(name)), { recursive: true });
  await writeFile(path(name), text);
};
const dbs = [];
function fixture(name, sql) {
  const db = new Database(path(name));
  dbs.push(db);
  db.pragma("journal_mode = WAL");
  db.exec(sql);
  return db;
}
const local = { version: 1, settings: [
    ["agent-workbench.favorite-folders.v1",'["/example"]'],
    ["agent-workbench.terminal-zoom.mobile","130"], ["agent-workbench.shell-zoom.mobile","110"],
    ["agent-workbench.note-board-layout","stacked"],
    ["agent-workbench.pr-state","merged"], ["agent-workbench.pr-sort","updated"],
    ["agent-workbench.pr-filter-order",'["tags","state","labels","sort"]'],
    ["agent-workbench.review-prompt","example-prompt-id"],
    ["agent-workbench.docs-zoom","110"], ["agent-workbench.pr-zoom","120"], ["agent-workbench.sidebar-collapsed","true"],
  ],
  rooms: [["task", { positions: { lesson: 2 }, active: "lesson" }]],
  lessons: [[["task", "lesson"], { ...example(), id: "lesson" }]] };
let app, browser;
try {
  await mkdir(tmp);
  Object.assign(process.env, {
    HOME:root, TMPDIR:tmp, CODEX_HOME:path("cx"), CLAUDE_CONFIG_DIR:path("cc"),
    XDG_DATA_HOME:path("data"), XDG_CONFIG_HOME:path("config"), OPENCODE_DB:path("oc.db"),
    OPENCODE_CONFIG_DIR:path("oc"), AGENT_WORKBENCH_TEST_SKILLS_HOME:root,
    AGENT_WORKBENCH_CAPTURE_DIR:path("media"), AGENT_WORKBENCH_STORE_PATH:path("state/aw.json"),
    CODEX_CLI_COMMAND:path("not-installed"), CLAUDE_CLI_COMMAND:path("not-installed"), OPENCODE_CLI_COMMAND:path("not-installed"),
  });
  const launch = { network:"auto", model:"example-model", effort:"high" };
  await put("state/aw.json", JSON.stringify({ prompts:[{ id: "prompt", title: "Example", content: "saved prompt" }],
    launchDefaults:{codex:launch}, sessionCustomizations:{codex:{test:{launch}}} }));
  const activity = { id:"event", backendId:"codex", sessionId:"test", title:"Example", state:"finished", at:new Date().toISOString() };
  await put("state/aw.json.activity.json", JSON.stringify({ history:[activity], muted:[] }));
  await put("state/notes/codex/test.md", "# Saved note\n笔记");
  await put("state/notes/claude/test.md", "# Another agent");
  const image = "uploads/sample/" + randomUUID() + "/clipboard-2026-04-08T00-00-00-000Z-12abcdef.heic";
  await put(".agent-workbench/" + image, "sample clipboard image");
  const { DocumentStore } = await import("../packages/core/src/storage/documents.ts");
  const docs = new DocumentStore(path("state/docs"));
  const owner = { backend:"codex", session:randomUUID(), project:root };
  const doc = await docs.save(owner, { text:"# Study plan" });
  assert.equal((await docs.save(owner, { text:"# Study plan" }, "same-reply")).id, doc.id);
  await docs.save(owner, { id:doc.id, version:1, text:"# Updated study plan" });
  docs.configure(owner,"plans");
  docs.close();
  const [docFolder] = await readdir(path("state/docs/projects"));
  await put("state/docs/projects/" + docFolder + "/" + randomUUID() + ".md", excluded);
  await put("state/docs/projects/private.md", excluded);
  const extraNote = randomUUID();
  const noteList = JSON.stringify([{id:"main", name:"Intro", position:0}, {id:extraNote, name:"Examples", pinned:true, position:-1}]);
  await put("state/notes/codex/test/index.json", noteList);
  await put("state/notes/brainstorm-mix/room/index.json", noteList);
  await put("state/notes/brainstorm-mix/room/" + extraNote + ".md", "Mix note");
  await put("state/notes/codex/test/" + extraNote + ".md", "Another note");
  await put("state/notes/codex/test/unrelated.md", excluded);
  await put("state/notes/codex/test/private.json", excluded);
  await put("cx/sessions/2026/11/01/rollout-one.jsonl", '{"type":"session_meta"}\n');
  await put("cx/archived_sessions/rollout-old.jsonl", '{"type":"archived"}\n');
  await put("cc/projects/demo/chat.jsonl", '{"type":"user"}\n');
  await put("cc/projects/demo/chat/subagents/agent-example.jsonl", "{}\n");
  await put("oc/skills/read/SKILL.md", "# Example");
  const { CaptureStore } = await import("@agent-workbench/core");
  const media = new CaptureStore(path("media"));
  const screenshot = await media.create({backend:"codex",session:"test"}, "screenshot", async (image,preview) => {
    await writeFile(image,"sample");
    await writeFile(preview,"preview");
    return { width: 1, height: 1 };
  });
  const recording = await media.create({backend:"codex",session:"test"}, "recording", async (video,preview) => {
    await writeFile(video,Buffer.alloc(24*1024*1024));
    await writeFile(preview,"preview");
    return { width: 1, height: 1 };
  });
  media.close();
  await put("data/opencode/blobs/" + "a".repeat(64), "attachment");
  for (const name of ["cx/auth.json", "cx/config.toml", "cc/.credentials.json", "oc/skills/read/.env", "state/token",
    "state/worktrees/repo/app.ts", "media/other.png", "state/notes/codex/secret.key"]) await put(name, excluded);
  await symlink(path("cx/auth.json"), path("state/notes/codex/linked.md"));
  await symlink(path("state"), path("cc/projects/link"));
  const codex = "CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT)";
  const opencode = "CREATE TABLE session_v2(id TEXT PRIMARY KEY); CREATE TABLE session_message(id TEXT, data BLOB)";
  fixture("cx/state_5.sqlite", codex + "; INSERT INTO threads VALUES ('test','Saved thread')");
  const native = fixture("oc.db", opencode + "; INSERT INTO session_v2 VALUES ('chat'); INSERT INTO session_message VALUES('msg',x'0001ff'); CREATE TABLE credential(value TEXT)");
  native.prepare("INSERT INTO credential VALUES (?)").run(excluded);
  fixture("state/aw.json.mix.sqlite", "CREATE TABLE messages(data TEXT); INSERT INTO messages VALUES ('mix reply')");
  const { createWorkbenchServer } = await import("../apps/server/src/index.ts");
  ({ app } = await createWorkbenchServer({ host:"127.0.0.1", port:0, token, skillHome:root, worktreeRoot:path("worktrees") }));
  const patch = async (url, payload) => {
    const res = await app.inject({method:"PATCH", url, headers:{authorization:"Bearer " + token}, payload});
    assert.equal(res.statusCode,200);
    return res.json();
  };
  const { note } = await patch("/api/note-board", { type:"note.add", note:{
    title:"Personal item", body:"Review the plan", columnId:1, due:"", priority:"High",
    checklist:[{text:"Draft",done:true}], links:[{backendId:"codex",sessionId:"test",title:"Example"}],
  }});
  await patch("/api/note-board", {type:"note.pin", id:note.id, revision:note.revision, pinned:true});
  await patch("/api/note-board", {type:"comment.add", id:note.id, text:"Reviewed"});
  const tag = await patch("/api/pr/tags", { name:"Read later", icon:"book" });
  const pullDB = fixture("state/aw.json.pr.sqlite", `
    INSERT INTO pulls(repo,number,title,state,review) VALUES('demo/project',123,'Example','open','approved');
    INSERT INTO links(repo,number,backendId,sessionId) VALUES('demo/project',123,'codex','test');
  `);
  const { ReviewStore } = await import("@agent-workbench/core");
  const reviews = new ReviewStore(pullDB);
  const pr = {repo:"demo/project", number:123}, revision = {sha:"a".repeat(40)};
  const content = {title:"Review",body:"First draft",path:"file.txt",side:"RIGHT",line:2};
  const first = reviews.save(pr, {content}, revision);
  reviews.save(pr, {id:first.id,revision:first.revision,content:{...content,body:"Edited draft"}}, revision);
  await patch("/api/pr/tag", {repo:"demo/project", number:123, id:tag.id, enabled:true});
  const base = "http://127.0.0.1:" + app.server.address().port;
  const post = (agent, auth = token, signal, accept = "application/json") => fetch(base + "/api/backups/" + agent + "?offset=480",
    { method:"POST", headers:{ Authorization:"Bearer " + auth, "Content-Type":"application/json", Accept:accept }, body:JSON.stringify(local), signal });
  const waitForScratch = async expected => {
    const count = async () => (await readdir(tmp)).filter(name => name.startsWith("aw-backup-")).length;
    for (let attempt = 0; attempt < 300; attempt++) {
      if (await count() === expected) return;
      await wait(10);
    }
    assert.equal(await count(),expected);
  };
  assert.equal((await post("codex","wrong")).status,401);
  assert.equal((await post("invalid")).status,400);
  assert.deepEqual(await readdir(tmp),[]);
  await put("corrupt.db","not a database");
  process.env.OPENCODE_DB = path("corrupt.db");
  assert.equal((await post("opencode")).status,500);
  const interrupted = await post("opencode",token,undefined,"application/x-ndjson");
  assert.match((await interrupted.text()).trim().split("\n").at(-1),/Backup failed/);
  process.env.OPENCODE_DB = path("oc.db");
  await waitForScratch(0);
  const controller = new AbortController();
  const cancelled = post("brainstorm-mix", token, controller.signal);
  await waitForScratch(1);
  assert.ok((await (await fetch(base + "/api/health")).json()).features.backup);
  controller.abort();
  await assert.rejects(cancelled,{name:"AbortError"});
  await waitForScratch(0);
  console.log("Failure and disconnect cleanup passed. Health remained available during backup.");
  await patch("/api/activity", {action:"read", id:activity.id});
  await patch("/api/activity", {action:"mute", id:activity.id});
  const response = await post("codex");
  assert.equal(response.status,200);
  const { url, filename, skipped } = await response.json();
  assert.match(filename,/^codex-\d{4}(-\d\d){5}\.tar\.gz$/);
  assert.equal(skipped,2);
  assert.equal((await post("claude")).status,409);
  const auth = { authorization: "Bearer " + token };
  const preview = await app.inject({ method:"POST", url:"/api/uploads/preview", headers:auth });
  const cleanup = await app.inject({ method:"POST", url:"/api/uploads/cleanup", headers:auth,
    payload:{ id:preview.json().id, project:"", days:0, confirm:true } });
  assert.equal(cleanup.statusCode,409);
  assert.match(cleanup.json().message,/backup/);
  assert.equal((await fetch(base + url)).status,401);
  const headers = { cookie:response.headers.get("set-cookie").split(";")[0] };
  const download = await fetch(base + url, {headers});
  assert.equal(download.status,200);
  assert.match(download.headers.get("content-disposition"), /attachment/);
  const bytes = Buffer.from(await download.arrayBuffer());
  assert.equal((await fetch(base + url,{headers})).status,401);
  for (const secret of [token, excluded]) assert.equal(gunzipSync(bytes).includes(secret),false);
  const folder = path("restore");
  await mkdir(folder);
  execFileSync("tar",["-xzf","-","-C",folder],{input:bytes});
  const saved = name => readFile(join(folder,name),"utf8");
  const guide = await saved("RESTORE.md");
  assert.doesNotMatch(guide, /\p{Script=Han}|Prepare link|Save Link As/iu);
  for (const instruction of ["Download backup", "Save As", "Restore browser data", "store.json.activity.json", "store.json.note-board.sqlite", "store.json.pr.sqlite", "codex/restore.sql", "opencode/restore.sql"]) {
    assert.ok(guide.includes(instruction), instruction);
  }
  const store = JSON.parse(await saved("workbench/store.json"));
  assert.equal(store.prompts[0].content,"saved prompt");
  assert.deepEqual(store.launchDefaults.codex,launch);
  assert.deepEqual(store.sessionCustomizations.codex.test.launch,launch);
  const { ActivityCenter } = await import("../apps/server/src/activityCenter.ts");
  const restored = new ActivityCenter(join(folder,"workbench/store.json.activity.json"));
  await restored.init();
  assert.deepEqual(JSON.parse(restored.snapshot()), { history:[{...activity,read:true,muted:true}], muted:["codex:test"] });
  await restored.close();
  assert.match(guide, /Study Docs/);
  const index = new Database(join(folder,"workbench/docs/index.sqlite"), { readonly:true });
  const versions = index.prepare("SELECT file FROM revisions WHERE id=? ORDER BY version").all(doc.id);
  assert.equal(index.prepare("SELECT id FROM reply_links").get().id,doc.id);
  assert.equal(index.prepare("SELECT mode FROM policies").get().mode,"plans");
  index.close();
  const projects = "workbench/docs/projects/";
  const [project] = await readdir(join(folder, projects));
  assert.deepEqual(await Promise.all(versions.map(v => saved(projects + project + "/" + v.file + ".md"))),["# Study plan","# Updated study plan"]);
  assert.equal(await saved("workbench/notes/codex/test.md"),"# Saved note\n笔记");
  assert.equal(await saved("workbench/notes/claude/test.md"),"# Another agent");
  assert.equal(await saved("workbench/" + image), "sample clipboard image");
  assert.equal(await saved("workbench/notes/codex/test/index.json"),noteList);
  assert.equal(await saved("workbench/notes/codex/test/" + extraNote + ".md"),"Another note");
  assert.equal(await saved("workbench/notes/brainstorm-mix/room/index.json"),noteList);
  assert.equal(await saved("workbench/notes/brainstorm-mix/room/" + extraNote + ".md"),"Mix note");
  assert.ok(guide.includes("index.json"));
  assert.equal(await saved("workbench/captures/codex/test/" + screenshot.id + "/screenshot.png"),"sample");
  assert.equal(await saved("workbench/captures/codex/test/" + screenshot.id + "/preview.png"),"preview");
  assert.equal(await saved("opencode/blobs/" + "a".repeat(64)), "attachment");
  assert.equal(await saved("opencode/skills/read/SKILL.md"),"# Example");
  assert.match(await saved("codex/sessions/2026/11/01/rollout-one.jsonl"),/session_meta/);
  assert.match(await saved("codex/archived_sessions/rollout-old.jsonl"),/archived/);
  assert.match(await saved("claude/projects/demo/chat.jsonl"),/user/);
  assert.equal(await saved("claude/projects/demo/chat/subagents/agent-example.jsonl"),"{}\n");
  for (const item of JSON.parse(await saved("manifest.json")).files) {
    assert.equal((await readFile(join(folder, item.path))).length, item.bytes);
  }
  for (const [name, query, expected] of [["store.json.mix.sqlite","SELECT data FROM messages","mix reply"],
    ["store.json.note-board.sqlite", `SELECT name || '/' || title || '/' || priority || '/' || checkedCount || '/' || linkCount || '/' || pinned || '/' || text
      FROM columns c JOIN notes n ON n.columnId=c.id JOIN comments u ON u.noteId=n.id`, "To do/Personal item/High/1/1/1/Reviewed"],
    ["store.json.pr.sqlite","SELECT json_extract(data,'$.body') FROM review_drafts","Edited draft"],
    ["store.json.pr.sqlite","SELECT json_extract(data,'$.body') FROM review_versions WHERE version=1","First draft"],
    ["store.json.pr.sqlite",`SELECT name || '/' || icon || '/' || review || '/' || sessionId
      FROM pr_tags t JOIN pr_tag_links l ON l.tag=t.id JOIN pulls USING(repo,number) JOIN links USING(repo,number)
      WHERE number=123`, "Read later/book/approved/test"],
    ["captures/captures.sqlite","SELECT count(*) FROM media",2]]) {
    const db = new Database(join(folder,"workbench",name), {readonly:true});
    assert.equal(db.prepare(query).pluck().get(),expected);
    db.close();
  }
  const cwd = process.cwd();
  try {
    process.chdir(folder);
    for (const [agent, schema] of [["codex",codex],["opencode",opencode]]) {
      const db = new Database(":memory:");
      db.exec(schema);
      db.exec(await saved(agent + "/restore.sql"));
      if (agent === "codex") assert.equal(db.prepare("SELECT title FROM threads").pluck().get(),"Saved thread");
      else assert.deepEqual(db.prepare("SELECT data FROM session_message").pluck().get(),Buffer.from([0,1,255]));
      db.close();
    }
  } finally { process.chdir(cwd); }
  await waitForScratch(0);
  console.log("Backup archive, private exclusions, authentication, single use, WAL and restore scripts passed.");

  // One large file must report intermediate bytes even while the file count stays fixed.
  // Sparse input keeps the fixture small on disk while crossing the reporting interval.
  const largeFileSize = 1024 ** 3;
  await truncate(recording.path,largeFileSize);
  const stop = new AbortController();
  const live = await post("codex",token,stop.signal,"application/x-ndjson");
  assert.equal(live.status,200);
  let partial, remainder = "";
  const reader = live.body.pipeThrough(new TextDecoderStream()).getReader();
  while (!partial) {
    const { value, done } = await reader.read();
    if (done) break;
    const lines = (remainder + value).split("\n");
    remainder = lines.pop();
    partial = lines.map(line => JSON.parse(line).progress).find(step =>
      step?.stage === "compress" && step.bytes > 1024 * 1024 && step.bytes < step.totalBytes);
  }
  stop.abort();
  assert.ok(partial && partial.totalBytes >= largeFileSize);
  assert.equal(partial.source,"Capture");
  await waitForScratch(0);
  console.log("Streaming progress inside a large file and mid-stream cancellation passed.");

  browser = await chromium.launch({ executablePath:process.env.AGENT_WORKBENCH_CHROME_PATH });
  for (const mobile of [false,true]) {
    const page = await browser.newPage({ viewport:mobile ? {width:375,height:730} : {width:1360,height:820},
      isMobile:mobile, hasTouch:mobile, acceptDownloads:true, timezoneId:"Asia/Shanghai" });
    page.setDefaultTimeout(8000);
    const errors = [];
    let requests = 0;
    page.on("request", request => { if (request.method() === "POST" && request.url().includes("/api/backups/")) requests++; });
    await page.addInitScript(isMobile => {
      window.showSaveFilePicker = isMobile ? undefined : async () => {
        throw new DOMException("Picker blocked", "SecurityError");
      };
    },mobile);
    page.on("pageerror", err => errors.push(err.message));
    await page.goto(base + (mobile ? "/mobile/" : "/") + "?backend=claude&view=settings&token=" + token);
    const panel = page.getByRole("region",{name:"Backup"});
    const input = panel.locator('input[type="file"]');
    await input.setInputFiles(join(folder,"browser.json"));
    await panel.getByText("Restored " + (local.settings.length + local.rooms.length + local.lessons.length) + " missing").waitFor();
    await page.evaluate(() => localStorage.setItem("agent-workbench.shell-zoom.mobile","140"));
    await input.setInputFiles(join(folder,"browser.json"));
    await panel.getByText(/No missing entries/).waitFor();
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
    const open = panel.getByRole("button",{name:"Download backup"});
    const dialog = page.getByRole("dialog",{name:"Save backup"});
    // Blocked and unavailable pickers should both download with a single click.
    const before = await page.evaluate(() => new Date().toLocaleString("sv-SE").replace(/[: ]/g,"-"));
    let downloads = 0;
    page.on("download",() => { downloads++; });
    const downloaded = page.waitForEvent("download");
    await open.click();
    assert.equal(await dialog.count(),0);
    await page.waitForFunction(() => {
      const bar = document.querySelector('.backup-progress progress[aria-label="Compressing · Capture"]');
      return bar && bar.value > 0 && bar.value < 100 && bar.getBoundingClientRect().width > 0 &&
        bar.parentElement.innerText.includes(bar.value + "%");
    });
    if (process.env.AW_BACKUP_PREVIEW) await panel.screenshot({path:join(process.env.AW_BACKUP_PREVIEW,mobile?"progress-phone.png":"progress-desktop.png")});
    const file = await downloaded;
    assert.equal(requests,1);
    assert.equal(downloads,1);
    assert.equal(await panel.getByRole("link").count(),0);
    assert.match(file.suggestedFilename(),/^claude-\d{4}(-\d\d){5}\.tar\.gz$/);
    assert.equal(await file.failure(),null);
    const after = await page.evaluate(() => new Date().toLocaleString("sv-SE").replace(/[: ]/g,"-"));
    assert.ok(file.suggestedFilename() >= "claude-" + before + ".tar.gz" &&
      file.suggestedFilename() <= "claude-" + after + ".tar.gz", file.suggestedFilename());
    const content = JSON.parse(execFileSync("tar",["-xOzf",await file.path(),"browser.json"],{encoding:"utf8"}));
    assert.deepEqual(content.lessons,local.lessons);
    assert.deepEqual(content.rooms,local.rooms);
    assert.ok(!JSON.stringify(content).includes(token));
    const settings = new Map(content.settings);
    for (const [key,value] of local.settings) {
      assert.equal(settings.get(key),key === "agent-workbench.shell-zoom.mobile" ? "140" : value,key);
    }
    if (!mobile) {
      // A headless browser cannot drive the OS dialog. Supply a real Chrome
      // origin-private file handle for the writable stream after testing cancel.
      await page.evaluate(() => {
        window.showSaveFilePicker = async () => {
          window.backupPickerCancelled = true;
          throw new DOMException("Cancelled","AbortError");
        };
      });
      await open.click();
      assert.equal(await page.evaluate(() => window.backupPickerCancelled),true);
      assert.equal(await dialog.count(),0);
      assert.equal(requests,1);
      await page.evaluate(() => {
        window.showSaveFilePicker = async ({suggestedName}) => {
          if (!navigator.userActivation.isActive || !/^claude-\d{4}(-\d\d){5}\.tar\.gz$/.test(suggestedName)) throw Error("Picker needs a valid user action");
          await new Promise(resolve => { window.confirmSave = resolve; });
          return (await navigator.storage.getDirectory()).getFileHandle("chosen.tar.gz",{create:true});
        };
      });
      await open.click();
      await page.waitForFunction(() => typeof window.confirmSave === "function");
      assert.equal(requests,1);
      assert.equal(await panel.getByRole("progressbar").count(),0);
      await page.evaluate(() => window.confirmSave());
      await panel.getByText(/Saved · chosen.tar.gz/).waitFor();
      assert.equal(requests,2);
      assert.equal(downloads,1);
      assert.ok(await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const saved = await (await root.getFileHandle("chosen.tar.gz")).getFile();
        const start = Array.from(new Uint8Array(await saved.slice(0,2).arrayBuffer()));
        return saved.size > 100000 && start[0] === 31 && start[1] === 139;
      }));
      console.log("Save As opened on click, waited for a destination and streamed to the chosen file. Cancelling sent no request.");
    }
    assert.deepEqual(errors,[]);
    if (process.env.AW_BACKUP_PREVIEW) {
      await panel.evaluate(el => el.scrollIntoView({block:"start"}));
      await page.screenshot({path:join(process.env.AW_BACKUP_PREVIEW,mobile?"phone.png":"desktop.png")});
    }
    if (!mobile) {
      await page.evaluate(() => { window.showSaveFilePicker = undefined; });
      await open.click();
      await panel.getByRole("progressbar").waitFor();
      await waitForScratch(1);
      await selectWorkspaceView(page, "Settings");
      await panel.waitFor({state:"hidden"});
      await selectWorkspaceView(page, "Settings");
      await panel.getByRole("button",{name:"Cancel backup"}).click();
      await panel.getByText("Backup cancelled.").waitFor();
      await waitForScratch(0);
      assert.equal(requests,3);
      console.log("Returning to Settings and cancelling the same live backup passed.");
    }
    await page.close();
    console.log((mobile?"Mobile":"Desktop") + " Settings download and non-destructive browser restore passed.");
  }
} finally {
  await browser?.close();
  app?.server.closeAllConnections();
  await app?.close();
  for (const db of dbs) db.close();
  await rm(root,{recursive:true, force:true});
}
