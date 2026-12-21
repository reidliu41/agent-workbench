import Database from "better-sqlite3";
import { setImmediate } from "node:timers/promises";

// Native CLI databases also contain account, credential and environment tables.
// Copy only session data into a new database. This also avoids copying deleted
// pages, schema triggers and unrelated tables into a user's backup.
const tables = {
  codex: ["threads", "thread_spawn_edges", "thread_dynamic_tools", "thread_goals"],
  opencode: [
    "project", "project_directory", "workspace", "session", "message", "part", "todo",
    "session_v2", "session_message", "session_part", "session_inbox", "instruction_blob",
    "instruction_entry", "instruction_state", "blob", "blob_ref", "blob_v2", "blob_ref_v2",
  ],
};

export async function snapshotDatabase(source: string, destination: string, signal: AbortSignal,
  agent?: keyof typeof tables) {
  const db = new Database(source, { readonly: true, fileMustExist: true, timeout: 500 });
  try {
    // Workbench's dedicated Mix and Capture databases can be restored directly.
    if (!agent) {
      await db.backup(destination, { progress: () => { signal.throwIfAborted(); return 128; } });
      return;
    }
    db.pragma("trusted_schema = OFF");
    db.exec("BEGIN");
    const existing = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all());
    const included = tables[agent].filter(name => existing.has(name));
    if (!included.some(name => ["threads", "session_v2", "session"].includes(name))) {
      throw new Error("Unknown session schema");
    }
    const out = new Database(destination);
    try {
      out.exec("BEGIN");
      const sql = ["ATTACH DATABASE '" + agent + "/sessions.sqlite' AS saved;", "BEGIN IMMEDIATE;", "PRAGMA defer_foreign_keys=ON;"];
      for (const table of included) {
        const rows = db.prepare('SELECT * FROM "' + table + '"').safeIntegers().raw();
        const columns = rows.columns().map(({ name }) => {
          if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw new Error("Invalid column name");
          return '"' + name + '"';
        });
        const names = columns.join(",");
        out.exec('CREATE TABLE "' + table + '" (' + names + ')');
        const insert = out.prepare('INSERT INTO "' + table + '" VALUES (' + columns.map(() => "?").join(",") + ')');
        // A single read transaction includes WAL changes. Give other sessions
        // time to run while copying large message tables.
        let nextYield = Date.now() + 8;
        for (const row of rows.iterate()) {
          insert.run(row as unknown[]);
          if (Date.now() >= nextYield) {
            await setImmediate(undefined, { signal });
            nextYield = Date.now() + 8;
          }
        }
        sql.push('INSERT INTO main."' + table + '" (' + names + ') SELECT ' + names + ' FROM saved."' + table + '";');
      }
      out.exec("COMMIT");
      return [...sql, "COMMIT;", "DETACH DATABASE saved;", ""].join("\n");
    } finally { out.close(); }
  } finally { db.close(); }
}
