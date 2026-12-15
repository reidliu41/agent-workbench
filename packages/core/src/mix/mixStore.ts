import Database from "better-sqlite3";
import { closeSync, existsSync, openSync } from "node:fs";
import type { AgentEvent, MixBackend, MixDefaults, MixJob, MixMember, MixMessage, MixNetwork, MixPage, MixSettings } from "@agent-workbench/protocol";

export interface Turn {
  member: string;
  source: number;
  auto?: boolean;
  jobId?: string;
}

export interface Room extends MixSettings {
  id: string;
  cwd: string;
  revision: number;
  jobs: MixJob[];
  sessions: Record<string, { id: string; cursor: number; lastModel?: string }>;
  pending: Turn[];
  replies: number;
  paused?: string;
  failures: string[];
}
export type NewMessage = Omit<MixMessage, "seq" | "time"> & { time?: string };

// Keep message bodies off the shared session catalog. Only Mix opens this file.
export class MixStore {
  private connection?: Database.Database;
  constructor(private readonly path: string) {}

  private get db(): Database.Database {
    if (this.connection) return this.connection;
    closeSync(openSync(this.path, "a", 0o600));
    const db = new Database(this.path, { timeout: 250 });
    db.pragma("journal_mode = WAL");
    db.exec(`
      CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, state TEXT NOT NULL, updated TEXT NOT NULL, count INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS member_defaults (backend TEXT PRIMARY KEY, network TEXT NOT NULL, model TEXT);
      CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS history ON messages(room, seq);
    `);
    this.connection = db;
    return db;
  }

  close(): void { this.connection?.close(); this.connection = undefined; }

  // Match the exact native thread, never another member in the same folder.
  // Do not create a Mix database for users who only use native sessions.
  sessionMember(backend: string, id: string): MixMember | undefined {
    if (!this.connection && !existsSync(this.path)) return;
    const row = this.db.prepare(`
      SELECT member.value AS member FROM rooms,
        json_each(rooms.state, '$.sessions') AS thread,
        json_each(rooms.state, '$.members') AS member
      WHERE json_extract(thread.value, '$.id') = ?
        AND json_extract(member.value, '$.id') = thread.key
        AND json_extract(member.value, '$.backend') = ?
      ORDER BY rooms.updated DESC LIMIT 1`).get(id, backend) as { member: string } | undefined;
    return row ? JSON.parse(row.member) as MixMember : undefined;
  }

  catalog() {
    const rows = this.db.prepare("SELECT id,updated,count FROM rooms").all() as { id: string; updated: string; count: number }[];
    return new Map(rows.map(entry => [entry.id, entry]));
  }

  room(id: string): Room | undefined {
    const row = this.db.prepare("SELECT state FROM rooms WHERE id=?").get(id) as { state: string } | undefined;
    if (!row) return;
    const room = JSON.parse(row.state) as Room;
    // Keep older rooms readable without passing retired overrides back to clients.
    for (const member of room.members) if ("ollamaModel" in member) delete member.ollamaModel;
    return room;
  }

  defaults(): MixDefaults {
    const rows = this.db.prepare("SELECT backend, network, model FROM member_defaults").all() as
      { backend: MixBackend; network: MixNetwork; model: string | null }[];
    const defaults: MixDefaults = {};
    for (const row of rows) {
      defaults[row.backend] = row.backend === "codex" && row.model
        ? { network: row.network, codexModel: row.model } : { network: row.network };
    }
    return defaults;
  }

  // Only store connection preferences. A user's conversation and role stay in the group.
  saveDefaults(members: MixMember[]) {
    for (const member of members) {
      this.db.prepare("INSERT OR REPLACE INTO member_defaults (backend, network, model) VALUES (?, ?, ?)")
        .run(member.backend, member.network, member.codexModel ?? null);
    }
  }

  create(room: Room, time: string, history: AgentEvent[] = [], save: MixMember[] = []): void {
    this.db.transaction(() => {
      const inserted = this.db.prepare("INSERT OR IGNORE INTO rooms (id,state,updated) VALUES (?,?,?)").run(room.id, JSON.stringify(room), time);
      if (!inserted.changes) return;
      this.saveDefaults(save);
      let count = 0;
      for (const event of history) {
        if (event.type === "user.message") {
          this.append(room.id, { author: "You", kind: "user", text: event.text, time: event.timestamp });
        } else if (event.type === "brainstorm.agent.response") {
          this.append(room.id, { author: event.participant.label, kind: event.error ? "error" : "agent",
            text: event.content ?? event.error ?? "", time: event.timestamp });
        } else if (event.type === "brainstorm.round.finished") {
          this.append(room.id, { author: "Mix", kind: "notice", text: event.summary, time: event.timestamp });
        } else continue;
        count++;
      }
      this.db.prepare("UPDATE rooms SET count=? WHERE id=?").run(count, room.id);
    })();
  }

  remove(id: string): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM messages WHERE room=?").run(id);
      this.db.prepare("DELETE FROM rooms WHERE id=?").run(id);
    })();
  }

  private append(room: string, data: NewMessage): MixMessage {
    const message = { time: new Date().toISOString(), ...data };
    const result = this.db.prepare("INSERT INTO messages (room,data) VALUES (?,?)").run(room, JSON.stringify(message));
    return { ...message, seq: Number(result.lastInsertRowid) };
  }

  // A posted message and its scheduling decisions must survive together.
  change(room: Room, action: (post: (message: NewMessage) => MixMessage) => void): MixMessage[] {
    return this.db.transaction(() => {
      const messages: MixMessage[] = [];
      action(message => {
        const saved = this.append(room.id, message);
        messages.push(saved);
        return saved;
      });
      this.db.prepare("UPDATE rooms SET state=?,updated=?,count=count+? WHERE id=?")
        .run(JSON.stringify(room), new Date().toISOString(), messages.length, room.id);
      return messages;
    })();
  }

  message(id: string, seq: number): MixMessage | undefined {
    const row = this.db.prepare("SELECT data FROM messages WHERE room=? AND seq=?").get(id, seq) as { data: string } | undefined;
    return row && { ...JSON.parse(row.data), seq };
  }

  page(id: string, before = Number.MAX_SAFE_INTEGER, after = 0, limit = 40): MixPage {
    const rows = this.db.prepare("SELECT seq,data FROM messages WHERE room=? AND seq<? AND seq>? ORDER BY seq DESC LIMIT ?")
      .iterate(id, before, after, limit + 1) as Iterable<{ seq: number; data: string }>;
    const messages: MixMessage[] = [];
    let more = false, size = 0;
    for (const { seq, data } of rows) {
      if (messages.length === limit || size > 250_000) { more = true; break; }
      size += data.length;
      messages.push({ ...JSON.parse(data), seq });
    }
    return { messages: messages.reverse(), more };
  }
}
