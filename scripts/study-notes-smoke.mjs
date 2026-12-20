// node --import tsx scripts/study-notes-smoke.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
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
  task("d","codex","../outside"), task("e","codex","linked")];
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
  assert.equal((await request("a",note,"wrong")).statusCode,401);
  assert.equal((await request("a",{text:"Missing revision"})).statusCode,400);
  assert.equal((await request("d",note)).statusCode,400);
  assert.equal((await request("a")).json().revision,null);
  assert.ok(!(await readdir(root)).includes("notes"));
  for (const { id, backendId, agentSessionId } of tasks.slice(0,3)) {
    const saved = await request(id, {...note,text:note.text + id});
    assert.equal(saved.statusCode,200,saved.body);
    assert.equal(saved.json().path,join(root,"notes",backendId,agentSessionId + ".md"));
    assert.equal(await readFile(saved.json().path,"utf8"),note.text + id);
  }
  assert.ok(!(await readFile(storePath,"utf8")).includes("保存内容"));
  await app.close();
  app = await start();
  for (const {id} of tasks.slice(0,3)) assert.equal((await request(id)).json().text, note.text + id);
  const first = await request("a");
  assert.equal(first.headers["cache-control"], "no-store");
  const { path, revision } = first.json();
  await writeFile(path, "External edit");
  assert.equal((await request("a",{text:"Stale",revision})).statusCode,409);
  assert.equal(await readFile(path,"utf8"),"External edit");
  assert.equal((await request("a",{text:"",revision:(await request("a")).json().revision})).statusCode,200);
  assert.equal(await readFile(path,"utf8"),"");
  if (process.platform !== "win32") {
    await symlink(path,join(root,"notes","codex","linked.md"));
    assert.equal((await request("e")).statusCode,403);
    assert.equal((await request("e",note)).statusCode,403);
    assert.equal(await readFile(path,"utf8"),"");
  }
  console.log("Study notes passed: authentication, scope, file contents, gateway restart, external edits, empty files and link guards.");
} finally {
  await app?.close();
  await rm(root,{ recursive:true,force:true });
}
