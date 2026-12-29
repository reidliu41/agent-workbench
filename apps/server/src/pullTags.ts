import type Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { pullTagIcons, type PullTag } from "@agent-workbench/protocol";
import { pullError } from "./publicGitHub.js";

// This database belongs only to the PR workspace. Migrate once so the same
// names chosen later by a user are never treated as the original defaults.
export function migratePullTags(db: Database.Database) {
  if (db.pragma("user_version", { simple: true }) !== 0) return;
  db.pragma("user_version = 1");
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pr_tags'").get()) {
    // Only the original automatic IDs with untouched names/icons and no assignments.
    db.exec(`DELETE FROM pr_tags WHERE (id,name,icon) IN (VALUES
        (1,'Reviewed','check'),(2,'Learned','book'),(3,'Viewed','eye'),(4,'Saved','bookmark'))
      AND NOT EXISTS (SELECT 1 FROM pr_tag_links WHERE tag=pr_tags.id)`);
    return;
  }
  db.exec(`
    CREATE TABLE pr_tags(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
      nameKey TEXT NOT NULL UNIQUE, icon TEXT NOT NULL);
    CREATE TABLE pr_tag_links(repo TEXT, number INTEGER, tag INTEGER REFERENCES pr_tags(id) ON DELETE CASCADE,
      PRIMARY KEY(repo,number,tag), FOREIGN KEY(repo,number) REFERENCES pulls(repo,number) ON DELETE CASCADE);
    CREATE INDEX pr_tag_filter ON pr_tag_links(repo,tag,number);
  `);
  if (db.prepare("SELECT 1 FROM pragma_table_info('pulls') WHERE name='starred'").get() &&
      db.prepare("SELECT 1 FROM pulls WHERE starred=1 LIMIT 1").get()) {
    db.exec(`INSERT INTO pr_tags(name,nameKey,icon) VALUES('Saved','saved','bookmark');
      INSERT INTO pr_tag_links SELECT repo,number,(SELECT id FROM pr_tags WHERE nameKey='saved') FROM pulls WHERE starred=1`);
  }
}

export function tagId(value: unknown) {
  if ((typeof value !== "string" && typeof value !== "number") || !/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value)))
    pullError("Invalid tag.");
  return Number(value);
}

export function registerPullTags(app: FastifyInstance, db: () => Database.Database) {
  const catalog = () => db().prepare("SELECT id,name,icon FROM pr_tags ORDER BY id").all() as PullTag[];
  app.get("/api/pr/tags", async () => catalog());
  app.patch<{ Body: Partial<PullTag> }>("/api/pr/tags", async ({ body }) => {
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 40 || /[\x00-\x1f]/.test(name)) pullError("Enter a tag name of 1–40 characters.");
    const key = name.normalize("NFKC").toLowerCase();
    const icon = body.icon;
    if (!icon || !pullTagIcons.includes(icon)) pullError("Choose a tag icon.");
    const id = body.id === undefined ? undefined : tagId(body.id);
    return db().transaction(() => {
      if (db().prepare("SELECT 1 FROM pr_tags WHERE nameKey=? AND id<>?").get(key, id ?? 0))
        pullError("That tag name is already in use.", 409);
      const result = id
        ? db().prepare("UPDATE pr_tags SET name=?,nameKey=?,icon=? WHERE id=?").run(name, key, icon, id)
        : db().prepare("INSERT INTO pr_tags(name,nameKey,icon) VALUES(?,?,?)").run(name, key, icon);
      if (!result.changes) pullError("Tag no longer exists.", 404);
      return { id: id ?? Number(result.lastInsertRowid), tags: catalog() };
    }).immediate();
  });
  app.delete<{ Params: { id: string } }>("/api/pr/tags/:id", async ({ params }) => {
    db().prepare("DELETE FROM pr_tags WHERE id=?").run(tagId(params.id));
    return catalog();
  });
}
