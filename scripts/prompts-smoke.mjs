import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { LocalStore } from "../packages/core/src/storage/localStore.ts";
import { SqliteStore } from "../packages/core/src/storage/sqliteStore.ts";
import { createWorkbenchServer } from "../apps/server/src/index.ts";
import { ShellInputrc } from "../apps/server/src/shellInputrc.ts";

const directory = await mkdtemp(join(tmpdir(), "aw-prompts-smoke-"));
const storePath = join(directory, "store.json");
const content = "Review this change.\n\n  Keep indentation and 中文.\n";
let server;
const inputrc = new ShellInputrc();
const originalInputrc = process.env.INPUTRC;
try {
  const userInputrc = join(directory, "custom inputrc");
  await writeFile(userInputrc, "set completion-query-items 73\nset enable-bracketed-paste off\n");
  process.env.INPUTRC = userInputrc;
  const shellInputrc = await inputrc.path();
  const bindings = execFileSync("bash", ["--noprofile", "--norc", "-ic", "bind -v"], { env: { ...process.env, INPUTRC: shellInputrc }, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" });
  assert.match(bindings, /set enable-bracketed-paste on/);
  assert.match(bindings, /set completion-query-items 73/, "custom bindings survive, including filenames with spaces");
  assert.equal(await readFile(userInputrc, "utf8"), "set completion-query-items 73\nset enable-bracketed-paste off\n");
  await inputrc.close();
  await assert.rejects(readFile(shellInputrc), { code: "ENOENT" });
  if (originalInputrc === undefined) delete process.env.INPUTRC; else process.env.INPUTRC = originalInputrc;
  // Existing stores gain an empty library without losing unrelated data.
  await writeFile(storePath, JSON.stringify({ projects: [], tasks: [], sessionCustomizations: { codex: { original: { name: "Keep me" } } } }));
  let store = new LocalStore(storePath);
  await store.init();
  assert.deepEqual(await store.listPrompts(), []);
  const created = await Promise.all(Array.from({ length: 8 }, (_, index) => store.createPrompt({ title: `Prompt ${index}`, content })));
  assert.equal(new Set(created.map((prompt) => prompt.id)).size, 8);
  store = new LocalStore(storePath);
  await store.init();
  assert.equal((await store.listPrompts()).length, 8, "concurrent saves survive reopening");
  assert.equal((await store.listPrompts())[0].content, content, "body whitespace must be preserved");
  assert.equal((await store.getSessionCustomizations("codex")).original.name, "Keep me");
  const edited = await store.updatePrompt(created[0].id, { title: "Edited", content: "New body" });
  assert.equal(edited.id, created[0].id);
  assert.equal(edited.createdAt, created[0].createdAt);
  assert.equal(await store.deletePrompt(created[0].id), true);
  assert.equal(await store.updatePrompt(created[0].id, { title: "Gone", content }), undefined, "editing a deleted entry cannot recreate it");
  assert.equal(await store.deletePrompt(created[0].id), false);

  const sqlite = new SqliteStore(join(directory, "store.sqlite"), storePath);
  await sqlite.init();
  assert.equal((await sqlite.listPrompts()).length, 7, "JSON migration includes prompts");
  const sqlPrompt = await sqlite.createPrompt({ title: "SQL prompt", content });
  assert.equal((await sqlite.updatePrompt(sqlPrompt.id, { title: "Updated SQL", content })).createdAt, sqlPrompt.createdAt);
  assert.equal((await sqlite.listPrompts()).find((prompt) => prompt.id === sqlPrompt.id).content, content);
  assert.equal(await sqlite.deletePrompt(sqlPrompt.id), true);
  assert.equal(await sqlite.updatePrompt(sqlPrompt.id, { title: "Gone", content }), undefined);

  server = await createWorkbenchServer({ host: "127.0.0.1", port: 0, token: "prompts-test-token", storePath, worktreeRoot: join(directory, "worktrees") });
  const request = (method, path, payload, authenticated = true) => server.app.inject({ method, url: `/api/prompts${path}${authenticated ? "?token=prompts-test-token" : ""}`, payload });
  assert.equal((await request("GET", "", undefined, false)).statusCode, 401);
  const response = await request("POST", "", { title: "  Reusable  ", content });
  assert.equal(response.statusCode, 200, response.body);
  const prompt = response.json();
  assert.equal(prompt.title, "Reusable");
  assert.equal(prompt.content, content);
  assert.equal((await request("GET", "")).json().find((entry) => entry.id === prompt.id).content, content);
  for (const payload of [
    { title: " ", content }, { title: "Empty", content: " \n " },
    { title: "Bad", content: "text\x1b[201~\runsafe" }, { title: "Bad\x00", content },
    { title: "x".repeat(101), content }, { title: "Too long", content: "x".repeat(65537) },
  ]) assert.equal((await request("POST", "", payload)).statusCode, 400);
  const updated = await request("PUT", `/${prompt.id}`, { title: "New title", content: "A\nB" });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.json().id, prompt.id);
  assert.equal(updated.json().content, "A\nB");
  assert.equal((await request("PUT", "/missing", { title: "Missing", content })).statusCode, 404);
  assert.equal((await request("DELETE", `/${prompt.id}`)).statusCode, 200);
  assert.equal((await request("DELETE", `/${prompt.id}`)).statusCode, 404);
  const persisted = JSON.parse(await readFile(storePath, "utf8"));
  assert.equal(persisted.prompts.length, 7);
  assert.equal(persisted.sessionCustomizations.codex.original.name, "Keep me");
  console.log("prompt smoke ok: authenticated CRUD, validation, whitespace, concurrent persistence, old-store compatibility, SQLite migration, no deleted-entry resurrection, private Shell paste configuration and cleanup");
} finally {
  if (originalInputrc === undefined) delete process.env.INPUTRC; else process.env.INPUTRC = originalInputrc;
  await inputrc.close();
  await server?.app.close();
  await rm(directory, { recursive: true, force: true });
}
