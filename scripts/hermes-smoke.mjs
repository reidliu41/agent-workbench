#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { HermesTerminalBackend } from "../packages/adapters/src/hermes/hermesTerminalBackend.ts";
import { sanitizedChildEnv } from "../packages/core/src/security/token.ts";
import {
  deleteHermesSession,
  findHermesSession,
  hermesSessionResumeArgs,
  listHermesSessions,
} from "../packages/core/src/integrations/hermesSessions.ts";
import { NativeSkillLibrary } from "../apps/server/src/skillLibrary.ts";

const root = await mkdtemp(join(tmpdir(), "aw-hermes-smoke-"));
const home = join(root, "hermes home");
const project = join(root, "workspace");
const command = join(root, "fake hermes");
const logPath = join(root, "events.jsonl");
const moduleRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const originalEnvironment = Object.fromEntries([
  "HERMES_HOME",
  "HERMES_CLI_COMMAND",
  "HERMES_FIXTURE_DISABLE_EVOLVE",
  "HERMES_FIXTURE_LOG",
  "AGENT_WORKBENCH_TEST_MODULE_ROOT",
].map((key) => [key, process.env[key]]));
let mainDb;
let profileDb;

const skill = (name, description) => `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n\nUse only for this deterministic fixture.\n`;
const signature = async (file) => {
  const digest = createHash("sha256");
  digest.update(await readFile(file));
  try { digest.update(await readFile(`${file}-wal`)); } catch (error) { assert.equal(error.code, "ENOENT"); }
  return digest.digest("hex");
};
const invalidRequest = (error) => error?.statusCode === 400;

try {
  await mkdir(project, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(join(home, "profiles", "research"), { recursive: true });
  await writeFile(join(project, "preserve.txt"), "Keep this project file.");
  await writeFile(command, await readFile(new URL("./fixtures/hermes-cli.mjs", import.meta.url)), { mode: 0o755 });
  await writeFile(logPath, "");
  Object.assign(process.env, {
    HERMES_HOME: home,
    HERMES_CLI_COMMAND: command,
    HERMES_FIXTURE_LOG: logPath,
    AGENT_WORKBENCH_TEST_MODULE_ROOT: moduleRoot,
  });
  delete process.env.HERMES_FIXTURE_DISABLE_EVOLVE;

  const available = await new HermesTerminalBackend().detect();
  assert.equal(available.available, true, available.details);
  assert.equal(available.kind, "hermes");
  assert.equal(available.version, "hermes 1.4.0");
  assert.deepEqual(available.capabilities, ["terminal", "resume", "cancel", "worktree"]);
  assert.match(available.details, /Self-evolution is available/);
  process.env.HERMES_FIXTURE_DISABLE_EVOLVE = "1";
  const withoutEvolution = await new HermesTerminalBackend().detect();
  assert.equal(withoutEvolution.available, true);
  assert.match(withoutEvolution.details, /Self-evolution is not available/);
  delete process.env.HERMES_FIXTURE_DISABLE_EVOLVE;

  const mainPath = join(home, "state.db");
  mainDb = new Database(mainPath);
  mainDb.pragma("journal_mode=WAL");
  mainDb.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,created_at INTEGER,updated_at INTEGER,first_user_message TEXT,message_count INTEGER,provider_payload TEXT)");
  const insertMain = mainDb.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?)");
  insertMain.run("main-one", project, "Main native session", 1700000000, 1700000001, "A fictional question", 2, "PRIVATE_PROVIDER_SENTINEL");
  insertMain.run("delete-me", project, "Delete through native CLI", 1700000002, 1700000003, "Disposable fixture", 1, "PRIVATE_PROVIDER_SENTINEL");

  const profilePath = join(home, "profiles", "research", "state.db");
  profileDb = new Database(profilePath);
  profileDb.pragma("journal_mode=WAL");
  profileDb.exec("CREATE TABLE sessions(session_id TEXT PRIMARY KEY,directory TEXT,name TEXT,started_at TEXT,last_active_at TEXT,preview TEXT,turn_count INTEGER,private_notes TEXT)");
  profileDb.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?)").run(
    "profile:one",
    project,
    "Research native session",
    "2023-11-14T22:13:20.000Z",
    "2023-11-14T22:14:20.000Z",
    "A profile-scoped question",
    4,
    "PRIVATE_PROFILE_SENTINEL",
  );

  const beforeMain = await signature(mainPath);
  const beforeProfile = await signature(profilePath);
  const initial = await listHermesSessions();
  assert.equal(initial.length, 3);
  assert.equal(initial.find((session) => session.id === "main-one").messageCount, 2);
  const research = initial.find((session) => session.id === "profile:one");
  assert.equal(research.profile, "research");
  assert.equal(research.displayName, "Research native session");
  assert.equal(research.firstUserMessage, "A profile-scoped question");
  assert.equal(research.messageCount, 4);
  assert.equal(JSON.stringify(initial).includes("PRIVATE_"), false);
  assert.equal(await signature(mainPath), beforeMain, "main discovery must not change SQLite or WAL bytes");
  assert.equal(await signature(profilePath), beforeProfile, "profile discovery must not change SQLite or WAL bytes");
  assert.equal(findHermesSession("main-one").cwd, project);
  assert.equal(findHermesSession("profile:one", "research").profile, "research");
  assert.deepEqual(hermesSessionResumeArgs("main-one"), ["--session", "main-one"]);
  assert.deepEqual(hermesSessionResumeArgs(research), ["--profile", "research", "--session", "profile:one"]);

  for (const id of ["../outside", "two words", "-option", "line\nbreak"]) {
    assert.throws(() => findHermesSession(id), invalidRequest, id);
    assert.throws(() => hermesSessionResumeArgs(id), invalidRequest, id);
  }
  for (const profile of ["..", "../outside", "research/../other", "research..other"]) {
    assert.throws(() => findHermesSession("main-one", profile), invalidRequest, profile);
    assert.throws(() => hermesSessionResumeArgs("main-one", profile), invalidRequest, profile);
  }
  await symlink(join(home, "profiles", "research"), join(home, "profiles", "linked"));
  assert.throws(() => findHermesSession("profile:one", "linked"), invalidRequest, "profile symlinks must be rejected");
  assert.equal((await listHermesSessions()).some((session) => session.profile === "linked"), false);

  const boundedInsert = mainDb.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?)");
  mainDb.transaction(() => {
    for (let index = 0; index < 505; index++) {
      boundedInsert.run(`bulk-${index}`, project, "Bounded metadata", 1800000000 + index, 1800000000 + index, "Synthetic row", 0, "PRIVATE_PROVIDER_SENTINEL");
    }
  })();
  assert.equal((await listHermesSessions()).length, 500, "catalog output must stay bounded");
  assert.equal(findHermesSession("main-one").displayName, "Main native session", "direct lookup must not depend on the catalog limit");

  const missingHome = join(root, "missing-home");
  process.env.HERMES_HOME = missingHome;
  assert.deepEqual(await listHermesSessions(), []);
  assert.equal(findHermesSession("main-one"), undefined);
  process.env.HERMES_HOME = home;

  const personal = join(home, "skills", "daily-review");
  const workspace = join(project, ".hermes", "skills", "repository-review");
  await mkdir(personal, { recursive: true });
  await mkdir(workspace, { recursive: true });
  await writeFile(join(personal, "SKILL.md"), skill("daily-review", "Review a fictional daily change."));
  await writeFile(join(workspace, "SKILL.md"), skill("repository-review", "Review a fictional repository change."));
  await symlink(workspace, join(home, "skills", "linked-skill"));
  const now = new Date().toISOString();
  const catalog = await new NativeSkillLibrary(join(root, "skill-home")).list({
    id: "hermes-skill-task",
    projectId: "fixture-project",
    backendId: "hermes",
    title: "Hermes skills",
    prompt: "",
    status: "created",
    workspaceKind: "native",
    worktreePath: project,
    createdAt: now,
    updatedAt: now,
  });
  assert.deepEqual(new Set(catalog.locations.map((location) => location.scope)), new Set(["personal", "project"]));
  assert.deepEqual(catalog.skills.map((entry) => entry.name), ["daily-review", "repository-review"]);
  assert.ok(catalog.skipped >= 1, "linked skill directories must be skipped");
  assert.equal(catalog.skills[0].scope, "personal");
  assert.equal(catalog.skills[1].scope, "project");

  assert.deepEqual(await deleteHermesSession("delete-me"), ["delete-me"]);
  assert.equal(findHermesSession("delete-me"), undefined);
  const events = (await readFile(logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
  const deletion = events.find((event) => event.kind === "delete");
  assert.deepEqual(deletion.args, ["session", "delete", "delete-me"]);
  assert.equal(await readFile(join(project, "preserve.txt"), "utf8"), "Keep this project file.");

  await promisify(execFile)(command, ["--prompt", "Read-only smoke prompt"], {
    cwd: project,
    timeout: 10000,
    maxBuffer: 32768,
    env: sanitizedChildEnv(),
  });
  const brainstorm = (await readFile(logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse).find((event) => event.kind === "brainstorm");
  assert.deepEqual(brainstorm.args, ["--prompt", "Read-only smoke prompt"]);
  assert.equal(brainstorm.cwd, project);

  console.log("Mad Hermes smoke passed: bounded read-only discovery, profile safety, detection, resume arguments, native skills and CLI deletion. No model calls.");
} finally {
  mainDb?.close();
  profileDb?.close();
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
}
