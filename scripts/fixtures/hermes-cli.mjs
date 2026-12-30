#!/usr/bin/env node
// Fictional native CLI. It never loads a provider, user config or credentials.
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const args = process.argv.slice(2);
const log = (event) => {
  if (process.env.HERMES_FIXTURE_LOG) appendFileSync(process.env.HERMES_FIXTURE_LOG, `${JSON.stringify(event)}\n`);
};

if (args[0] === "evolve" && args[1] === "version") {
  if (process.env.HERMES_FIXTURE_DISABLE_EVOLVE === "1") process.exit(1);
  console.log("hermes-evolve 0.8.0");
  process.exit(0);
}
if (args.length === 1 && args[0] === "--version") {
  console.log("hermes 1.4.0");
  process.exit(0);
}
if (args[0] === "--prompt" && typeof args[1] === "string") {
  log({ kind: "brainstorm", args, cwd: process.cwd() });
  console.log("Fictional read-only Hermes response.");
  process.exit(0);
}

const profileIndex = args.indexOf("--profile");
const profile = profileIndex >= 0 ? args[profileIndex + 1] : undefined;
if (profile !== undefined && (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profile) || profile.includes(".."))) process.exit(2);
const stateDb = join(process.env.HERMES_HOME, ...(profile ? ["profiles", profile] : []), "state.db");
const require = createRequire(join(process.env.AGENT_WORKBENCH_TEST_MODULE_ROOT, "package.json"));
const Database = require("better-sqlite3");

if (args.includes("session") && args.includes("delete")) {
  const id = args.at(-1);
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) process.exit(2);
  log({ kind: "delete", args, profile, id });
  const db = new Database(stateDb, { timeout: 100 });
  db.prepare("DELETE FROM sessions WHERE id=?").run(id);
  db.close();
  console.log("Session deleted.");
  process.exit(0);
}

const sessionIndex = args.indexOf("--session");
const id = sessionIndex >= 0 ? args[sessionIndex + 1] : undefined;
if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) process.exit(2);
log({ kind: "start", args, profile, id, cwd: process.cwd() });
process.stdout.write(`HERMES SESSION ${id}\r\nPROFILE ${profile ?? "default"}\r\n`);
