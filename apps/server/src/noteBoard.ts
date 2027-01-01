import { closeSync, lstatSync, openSync } from "node:fs";
import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { columnColors, notePriorities, type BoardNote, type NoteBoardAction, type NoteBoardData,
  type NoteDraft, type NoteLink, type NoteColumn, type NoteSummary } from "@agent-workbench/protocol";

function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { code: "NOTE_BOARD_ERROR", statusCode });
}
function changed(): never { fail("This item changed. Refresh the board and try again.", 409); }
function id(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) fail("Invalid board item.");
  return value;
}
function text(value: string, limit: number, name: string) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || value.includes("\0"))
    fail("Enter " + name + " up to " + limit + " characters.");
  return value.trim();
}
function draft(note: NoteDraft) {
  if (!note || typeof note.body !== "string" || note.body.length > 100_000 || note.body.includes("\0") ||
      !notePriorities.includes(note.priority) || typeof note.due !== "string" || !Array.isArray(note.links) ||
      note.links.length > 100 || !Array.isArray(note.checklist) || note.checklist.length > 250) fail("Invalid note.");
  const due = note.due;
  if (due && (!/^\d{4}-\d\d-\d\d$/.test(due) || !Number.isFinite(Date.parse(due)) ||
      new Date(due).toISOString().slice(0, 10) !== due)) fail("Invalid due date.");
  const seen = new Set<string>();
  const links = note.links.map(link => {
    if (!link || !["codex", "claude", "opencode", "brainstorm-mix"].includes(link.backendId) ||
        typeof link.sessionId !== "string" || !/^[\w-]{1,160}$/.test(link.sessionId)) fail("Invalid session.");
    const key = link.backendId + ":" + link.sessionId;
    if (seen.has(key)) fail("Session already linked.");
    seen.add(key);
    return { backendId: link.backendId, sessionId: link.sessionId, title: text(link.title, 500, "a session name") };
  });
  const checklist = note.checklist.map(item => {
    if (typeof item?.done !== "boolean") fail("Invalid checklist item.");
    return { text: text(item.text, 500, "a checklist item"), done: item.done };
  });
  return { title: text(note.title, 200, "a title"), body: note.body, priority: note.priority, due,
    columnId: id(note.columnId), links: JSON.stringify(links), checklist: JSON.stringify(checklist),
    itemCount: checklist.length, checkedCount: checklist.filter(item => item.done).length, linkCount: links.length };
}

function openBoard(file: string) {
  try { closeSync(openSync(file, "wx", 0o600)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || (process.getuid && info.uid !== process.getuid()))
    fail("Note Board requires a private database file.", 403);
  const db = new Database(file, { timeout: 500 });
  try {
    db.pragma("foreign_keys = ON");
    db.pragma("journal_mode = WAL");
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS columns (
          id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
          color TEXT NOT NULL, completed INTEGER NOT NULL, position INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE IF NOT EXISTS notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT, columnId INTEGER NOT NULL REFERENCES columns(id),
          title TEXT NOT NULL, body TEXT NOT NULL, priority TEXT NOT NULL, due TEXT NOT NULL,
          links TEXT NOT NULL, checklist TEXT NOT NULL, linkCount INTEGER NOT NULL, itemCount INTEGER NOT NULL,
          checkedCount INTEGER NOT NULL, position INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updatedAt TEXT NOT NULL,
          pinned INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS placement ON notes(columnId, position);
        CREATE TABLE IF NOT EXISTS comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT, noteId INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          text TEXT NOT NULL, createdAt TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS discussion ON comments(noteId, id);
      `);
      if (!db.prepare("SELECT 1 FROM pragma_table_info('notes') WHERE name='pinned'").get()) {
        db.exec("ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
        // Older boards appended new notes. Seed the new order once, then
        // keep explicit drag placements until the next update to that card.
        const ids = db.prepare("SELECT id FROM notes ORDER BY updatedAt DESC, id DESC").pluck().all();
        const move = db.prepare("UPDATE notes SET position=? WHERE id=?");
        ids.forEach((key, i) => move.run(i, key));
      }
      if (!db.prepare("SELECT 1 FROM columns LIMIT 1").get())
        db.exec("INSERT INTO columns(name,color,completed,position) VALUES ('To do','Mint',0,1),('Doing','Amber',0,2),('Done','Green',1,3)");
    }).immediate();
    return db;
  } catch (error) { db.close(); throw error; }
}

// The board list never loads full Markdown, linked session data or update history.
function snapshot(db: Database.Database): NoteBoardData {
  const columns = db.prepare("SELECT id,name,color,completed,revision FROM columns ORDER BY position").all() as NoteColumn[];
  const cards = db.prepare(`SELECT id,title,columnId,priority,due,updatedAt,revision,pinned,itemCount,checkedCount,linkCount,
    substr(body,1,160) AS preview, (SELECT count(*) FROM comments WHERE noteId=notes.id) AS commentCount
    FROM notes ORDER BY columnId,pinned DESC,position`).all() as NoteSummary[];
  for (const card of cards) card.pinned = !!card.pinned;
  return { columns: columns.map(c => ({ ...c, completed: !!c.completed })), cards };
}
function detail(db: Database.Database, noteId: number): BoardNote {
  const row = db.prepare("SELECT id,columnId,title,body,priority,due,updatedAt,revision,pinned,links,checklist FROM notes WHERE id=?")
    .get(id(noteId)) as (Omit<BoardNote, "links" | "checklist" | "comments"> & { links: string; checklist: string }) | undefined;
  if (!row) fail("Note no longer exists. Refresh the board.", 404);
  return { ...row, pinned: !!row.pinned, links: JSON.parse(row.links) as NoteLink[], checklist: JSON.parse(row.checklist),
    comments: db.prepare("SELECT id,text,createdAt FROM comments WHERE noteId=? ORDER BY id").all(noteId) as BoardNote["comments"] };
}

function apply(db: Database.Database, action: NoteBoardAction): number | undefined {
  const now = new Date().toISOString();
  function first(column: number) {
    if (!db.prepare("SELECT 1 FROM columns WHERE id=?").get(id(column))) changed();
    return db.prepare("SELECT coalesce(min(position),0)-1 FROM notes WHERE columnId=?").pluck().get(column) as number;
  }
  function position(column: number, before?: number) {
    if (!db.prepare("SELECT 1 FROM columns WHERE id=?").get(id(column))) changed();
    if (before === undefined)
      return db.prepare("SELECT coalesce(max(position),0)+1 FROM notes WHERE columnId=?").pluck().get(column) as number;
    const pos = db.prepare("SELECT position FROM notes WHERE columnId=? AND id=?").pluck().get(column, id(before));
    if (typeof pos !== "number") changed();
    db.prepare("UPDATE notes SET position=position+1 WHERE columnId=? AND position>=?").run(column, pos);
    return pos;
  }
  switch (action?.type) {
    case "column.add":
    case "column.edit": {
      const name = text(action.name, 60, "a column name");
      if (!columnColors.includes(action.color) || typeof action.completed !== "boolean") fail("Invalid column settings.");
      const existing = action.type === "column.edit" ? id(action.id) : 0;
      if (db.prepare("SELECT 1 FROM columns WHERE name=? AND id<>?").get(name, existing)) fail("That column already exists.");
      const fields = [name, action.color, Number(action.completed)];
      if (action.type === "column.add") {
        db.prepare("INSERT INTO columns(name,color,completed,position) SELECT ?,?,?,max(position)+1 FROM columns").run(...fields);
      } else if (!db.prepare("UPDATE columns SET name=?,color=?,completed=?,revision=revision+1 WHERE id=? AND revision=?")
        .run(...fields, existing, id(action.revision)).changes) changed();
      return;
    }
    case "column.delete":
      if (!db.prepare("SELECT 1 FROM columns WHERE id<>?").get(id(action.id))) fail("Keep at least one column.");
      if (db.prepare("SELECT 1 FROM notes WHERE columnId=?").get(action.id)) fail("Move the notes out of this column first.");
      if (!db.prepare("DELETE FROM columns WHERE id=? AND revision=?").run(action.id, id(action.revision)).changes) changed();
      return;
    case "column.move": {
      const ids = db.prepare("SELECT id FROM columns ORDER BY position").pluck().all() as number[];
      const from = ids.indexOf(id(action.id));
      if (from === -1) changed();
      ids.splice(from, 1);
      const to = action.beforeId === undefined ? ids.length : ids.indexOf(id(action.beforeId));
      if (to === -1) changed();
      ids.splice(to, 0, action.id);
      const move = db.prepare("UPDATE columns SET position=? WHERE id=?");
      ids.forEach((key, i) => move.run(i + 1, key));
      return;
    }
    case "note.add": {
      const data = draft(action.note);
      return Number(db.prepare(`INSERT INTO notes(columnId,title,body,priority,due,links,checklist,linkCount,itemCount,checkedCount,position,updatedAt)
        VALUES(@columnId,@title,@body,@priority,@due,@links,@checklist,@linkCount,@itemCount,@checkedCount,@pos,@now)`)
        .run({ ...data, pos: first(data.columnId), now }).lastInsertRowid);
    }
    case "note.edit": {
      const data = draft(action.note);
      if (!db.prepare(`UPDATE notes SET title=@title,body=@body,priority=@priority,due=@due,links=@links,checklist=@checklist,
          itemCount=@itemCount,checkedCount=@checkedCount,linkCount=@linkCount,updatedAt=@now,revision=revision+1,
          position=CASE WHEN pinned AND columnId=@columnId THEN position ELSE @pos END,columnId=@columnId
          WHERE id=@key AND revision=@revision`)
        .run({ ...data, key: id(action.id), revision: id(action.revision), pos: first(data.columnId), now }).changes) changed();
      return action.id;
    }
    case "note.pin": {
      if (typeof action.pinned !== "boolean") fail("Invalid pin.");
      if (!db.prepare("UPDATE notes SET pinned=?,revision=revision+1 WHERE id=? AND revision=?")
        .run(Number(action.pinned), id(action.id), id(action.revision)).changes) changed();
      return action.id;
    }
    case "note.move":
      if (action.id === action.beforeId) fail("Invalid move.");
      if (!db.prepare("UPDATE notes SET columnId=?,position=?,updatedAt=?,revision=revision+1 WHERE id=? AND revision=?")
        .run(id(action.columnId), position(action.columnId, action.beforeId), now, id(action.id), id(action.revision)).changes) changed();
      return;
    case "note.delete":
      if (!db.prepare("DELETE FROM notes WHERE id=? AND revision=?").run(id(action.id), id(action.revision)).changes) changed();
      return;
    case "comment.add":
    case "comment.edit":
    case "comment.delete": {
      const note = id(action.id);
      const revision = action.type === "comment.add" ? null : id(action.revision);
      if (!db.prepare(`UPDATE notes SET updatedAt=?,revision=revision+1,
          position=CASE WHEN pinned THEN position ELSE (SELECT min(n.position)-1 FROM notes n WHERE n.columnId=notes.columnId) END
          WHERE id=? AND (? IS NULL OR revision=?)`)
        .run(now, note, revision, revision).changes) changed();
      if (action.type === "comment.add") {
        db.prepare("INSERT INTO comments(noteId,text,createdAt) VALUES(?,?,?)").run(note, text(action.text, 8000, "an update"), now);
      } else if (action.type === "comment.edit") {
        if (!db.prepare("UPDATE comments SET text=? WHERE noteId=? AND id=?").run(text(action.text, 8000, "an update"), note, id(action.commentId)).changes) changed();
      } else if (!db.prepare("DELETE FROM comments WHERE noteId=? AND id=?").run(note, id(action.commentId)).changes) changed();
      return note;
    }
    default: fail("Unknown note board action.");
  }
}

export function registerNoteBoard(app: FastifyInstance, store: string) {
  let active: Database.Database | undefined;
  const database = () => (active ??= openBoard(store + ".note-board.sqlite"));
  app.addHook("onClose", async () => active?.close());
  const route = "/api/note-board";
  app.get(route, async (_, reply) => {
    reply.header("cache-control", "no-store");
    const db = database();
    return db.transaction(() => snapshot(db))();
  });
  app.get<{ Params: { id: string }; Querystring: { linksOnly?: string } }>(route + "/:id", async (req, reply) => {
    reply.header("cache-control", "no-store");
    const db = database();
    const noteId = id(Number(req.params.id));
    if (req.query.linksOnly === "1") {
      const links = db.prepare("SELECT links FROM notes WHERE id=?").pluck().get(noteId);
      if (typeof links !== "string") fail("Note no longer exists. Refresh the board.", 404);
      return { links: JSON.parse(links) as NoteLink[] };
    }
    return db.transaction(() => detail(db, noteId))();
  });
  app.patch<{ Body: NoteBoardAction }>(route, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const db = database();
    return db.transaction(() => {
      const key = apply(db, req.body);
      return { ...snapshot(db), note: key ? detail(db, key) : undefined };
    }).immediate();
  });
}
