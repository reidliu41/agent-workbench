// node --import tsx scripts/study-notes-smoke.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "aw-notes-"));
const storePath = join(root, "store.json");
const token = randomUUID(), session = randomUUID(), now = new Date().toISOString();
const task = (id, backendId, agentSessionId) => ({
  id, backendId, agentSessionId, workspaceKind:"native", projectId:"test", title:"Example",
  prompt:"", notes:"Original summary", status:"created", createdAt:now, updatedAt:now,
});
const tasks = [task("a","codex",session), task("b","claude",session), task("c","opencode","ses_test"),
  task("d","codex","../outside"), task("e","codex","linked"), task("mix","brainstorm-mix")];
let app;
try {
  Object.assign(process.env, { HOME:root, AGENT_WORKBENCH_CAPTURE_DIR:join(root,"captures"), AGENT_WORKBENCH_TEST_SKILLS_HOME:root });
  const { createWorkbenchServer } = await import("../apps/server/src/index.ts");
  const start = async () => (await createWorkbenchServer({
    host:"127.0.0.1", port:0, token, storePath, skillHome:root, worktreeRoot:join(root,"worktrees"),
  })).app;
  await writeFile(storePath, JSON.stringify({ tasks }));
  app = await start();
  const request = (key, payload, auth = token) => app.inject({
    url:"/api/sessions/" + key + "/study-note", headers:{ authorization:"Bearer " + auth },
    method:payload ? "PUT" : "GET", payload,
  });
  const note = { text:"# Session\n\n保存内容\n", revision:null };
  const files = (key, method = "GET", suffix = "", payload, auth = token) => app.inject({
    url: "/api/sessions/" + key + "/study-notes" + suffix,
    headers: { authorization: "Bearer " + auth }, method, payload,
  });
  assert.equal((await files("a", "POST", "", undefined, "wrong")).statusCode, 401);
  assert.equal((await files("d", "POST")).statusCode, 400);
  assert.deepEqual((await files("a")).json(), [{id:"main", name:"Notes-1", preview:""}]);
  assert.equal((await request("a",note,"wrong")).statusCode,401);
  assert.equal((await request("a",{text:"Missing revision"})).statusCode,400);
  assert.equal((await request("d",note)).statusCode,400);
  const blank = (await request("a")).json();
  assert.equal(blank.revision,null);
  assert.equal(blank.updatedAt,undefined);
  assert.ok(!(await readdir(root)).includes("notes"));
  const earlier = new Date("2026-10-10T01:04:59.000Z");
  for (const { id, backendId, agentSessionId } of tasks.slice(0,3)) {
    const saved = await request(id, {...note,text:note.text + id});
    assert.equal(saved.statusCode,200,saved.body);
    assert.equal(saved.json().path,join(root,"notes",backendId,agentSessionId + ".md"));
    assert.equal(await readFile(saved.json().path,"utf8"),note.text + id);
    assert.equal(saved.json().updatedAt,(await stat(saved.json().path)).mtime.toISOString());
    if (id === "a") await utimes(saved.json().path,earlier,earlier);
  }
  assert.ok(!(await readFile(storePath,"utf8")).includes("保存内容"));
  await app.close();
  app = await start();
  for (const {id} of tasks.slice(0,3)) assert.equal((await request(id)).json().text, note.text + id);
  const first = await request("a");
  assert.equal(first.headers["cache-control"], "no-store");
  const { path, revision, text, updatedAt } = first.json();
  assert.equal(updatedAt,earlier.toISOString());
  assert.equal((await request("a",{text,revision})).json().updatedAt,updatedAt);
  assert.equal((await stat(path)).mtime.toISOString(),updatedAt);
  await writeFile(path, "External edit");
  const external = (await stat(path)).mtime.toISOString();
  assert.equal((await request("a",{text:"Stale",revision})).statusCode,409);
  assert.equal((await request("a")).json().updatedAt,external);
  assert.equal(await readFile(path,"utf8"),"External edit");
  assert.equal((await request("a",{text:"",revision:(await request("a")).json().revision})).statusCode,200);
  assert.equal(await readFile(path,"utf8"),"");
  const created = await Promise.all([files("a", "POST"), files("a", "POST")]);
  for (const response of created) assert.equal(response.statusCode, 200, response.body);
  const [second, third] = created.map(r => r.json()).sort((a,b) => a.name.localeCompare(b.name));
  assert.equal(second.name, "Notes-2");
  assert.equal(third.name, "Notes-3");
  const file = async id => (await files("a", "GET", "/" + id)).json();
  const blankSecond = await file(second.id);
  assert.equal(blankSecond.text, "");
  assert.notEqual(blankSecond.path, (await file(third.id)).path);
  assert.equal((await files("b")).json().length, 1);
  assert.equal((await files("b", "GET", "/" + second.id)).statusCode, 404);
  assert.equal((await files("a", "GET", "/not-an-id")).statusCode, 404);
  const update = (text, revision) => files("a", "PUT", "/" + second.id, {text, revision});
  const long = "New text".repeat(4000);
  const saved = await update(long, blankSecond.revision);
  assert.equal(saved.statusCode, 200);
  assert.equal((await update("stale", blankSecond.revision)).statusCode, 409);
  assert.equal((await files("b", "PUT", "/" + second.id, note)).statusCode, 404);
  assert.equal(await readFile(blankSecond.path,"utf8"), long);
  assert.equal((await file(third.id)).text, "");
  assert.equal(await readFile(path,"utf8"), "");
  const rename = (id, previousName, name) => files("a","PATCH","/" + id,{previousName, name});
  assert.equal((await rename("main","Notes-1"," NOTES-2 ")).statusCode, 409);
  assert.equal((await rename(second.id,"Notes-2","   ")).statusCode, 400);
  assert.equal((await rename(second.id,"Notes-2","  复习 / Notes  ")).statusCode, 200);
  assert.equal((await rename(second.id,"Notes-2","Stale rename")).statusCode, 409);
  assert.equal((await stat(blankSecond.path)).mtime.toISOString(),saved.json().updatedAt);
  assert.equal((await rename("main","Notes-1","Notes-4")).statusCode, 200);
  assert.equal((await files("a","POST")).json().name, "Notes-5");
  await utimes(blankSecond.path, earlier, new Date(Date.now() + 20000));
  await app.close();
  app = await start();
  const latest = (await files("a")).json();
  assert.equal(latest[0].name,"复习 / Notes");
  assert.equal(latest[0].preview, long.slice(0,240));
  assert.equal(latest[0].id,second.id);
  assert.equal((await file(second.id)).text,long);
  assert.equal((await request("a")).json().text, "");
  assert.equal((await files("mix")).json()[0].preview,"Original summary");
  const mixNote = (await files("mix","POST")).json();
  assert.equal((await files("mix","GET","/" + mixNote.id)).json().text, "");
  assert.equal((await files("a","GET","/" + mixNote.id)).statusCode,404);
  const pin = (id, pinned) => files("a","PATCH","/" + id,{pinned});
  const order = (ids, pinned = false) => files("a","PATCH","",{ids, pinned});
  const ids = async () => (await files("a")).json().map(item => item.id);
  assert.equal((await pin("main",true)).statusCode,200);
  assert.equal((await pin(third.id,true)).statusCode,200);
  assert.deepEqual((await ids()).slice(0,2),[third.id,"main"]);
  assert.equal((await order(["main",third.id],true)).statusCode,200);
  const remaining = (await ids()).slice(2).reverse();
  assert.equal((await order(["main",second.id])).statusCode,409);
  assert.equal((await order([second.id])).statusCode,409);
  assert.equal((await order([second.id,second.id])).statusCode,400);
  assert.equal((await order(remaining)).statusCode,200);
  await app.close();
  app = await start();
  assert.deepEqual(await ids(),["main",third.id,...remaining]);
  assert.equal((await pin(third.id,false)).statusCode,200);
  assert.deepEqual(await ids(),["main",third.id,...remaining]);
  const remove = (session,item,auth) => files(session,"DELETE","/"+item.id,
    {name:item.name,updatedAt:item.updatedAt ?? null},auth);
  assert.equal((await remove("a",latest[0],"wrong")).statusCode,401);
  assert.equal((await remove("a",{...latest[0],updatedAt:saved.json().updatedAt})).statusCode,409);
  assert.equal((await remove("a",{...latest[0],name:"Old name"})).statusCode,409);
  assert.equal((await file(second.id)).text,long);
  assert.equal((await remove("a",latest[0])).statusCode,200);
  await assert.rejects(stat(blankSecond.path),{code:"ENOENT"});
  assert.equal((await files("a","GET","/"+second.id)).statusCode,404);
  assert.equal((await update("Late save",null)).statusCode,404);
  assert.equal((await remove("b",(await files("b")).json()[0])).statusCode,200);
  assert.equal((await request("b",note)).statusCode,404);
  assert.equal((await request("b")).statusCode,404);
  assert.deepEqual((await files("b")).json(),[]);
  assert.equal((await files("b","POST")).json().name,"Notes-1");
  assert.notEqual((await files("b")).json()[0].id,"main");
  const primary = (await files("mix")).json().find(item => item.id === "main");
  assert.equal((await remove("mix", primary)).statusCode,200);
  assert.equal((await app.inject({url:"/api/sessions/mix",method:"PATCH",headers:{authorization:"Bearer "+token},
    payload:{notes:"Stale"}})).statusCode,404);
  assert.deepEqual((await files("mix")).json().map(item => item.id),[mixNote.id]);
  if (process.platform !== "win32") {
    await symlink(join(root,"notes","codex",session),join(root,"notes","codex","linked"));
    assert.equal((await files("e","POST")).statusCode,403);
    assert.equal((await files("e")).statusCode,403);
    await symlink(path,join(root,"notes","codex","linked.md"));
    assert.equal((await request("e")).statusCode,403);
    assert.equal((await request("e",note)).statusCode,403);
    assert.equal(await readFile(path,"utf8"),"");
  }
  console.log("Study notes passed: legacy files, creation, rename, pins, reorder, delete, restart, conflicts, isolation and link guards.");
} finally {
  await app?.close();
  await rm(root,{ recursive:true,force:true });
}
