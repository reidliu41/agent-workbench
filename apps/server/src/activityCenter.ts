import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import type { ActivityAction, ActivityEntry, ActivityState, ActivityUpdate } from "@agent-workbench/protocol";

type Socket = { send(data: string): void };
type Source = Pick<ActivityEntry, "backendId" | "sessionId" | "title">;
const limit = 100;
const key = (source: Source) => source.backendId + ":" + source.sessionId;
const ended = (item: ActivityEntry) => item.state === "finished" || item.state === "failed";
const encode = (center: ActivityUpdate) => JSON.stringify({ type: "activity.center", center });

/** Only the gateway owns live state. History is bounded independently, so
 * an active decision can never be evicted by a busy neighboring session. */
export class ActivityCenter {
  private readonly viewers = new Map<Socket, "badge" | "open">();
  private readonly live = new Map<string, ActivityEntry>();
  private readonly muted = new Set<string>();
  private history: ActivityEntry[] = [];
  private counts: ActivityUpdate = { unread: 0, working: 0 };
  private timer?: NodeJS.Timeout;
  private saving = Promise.resolve();
  private closed = false;

  constructor(private readonly file: string) {}

  async init() {
    try {
      const data = JSON.parse(await readFile(this.file, "utf8"));
      if (!Array.isArray(data.muted) || !Array.isArray(data.history)) return;
      for (const id of data.muted) if (typeof id === "string") this.muted.add(id);
      for (const row of data.history.slice(0, limit)) {
        if (!row || !ended(row) || !["codex", "claude", "opencode", "brainstorm-mix"].includes(row.backendId) ||
            ![row.id, row.sessionId, row.title, row.at].every(s => typeof s === "string")) continue;
        const { id, backendId, sessionId, title, state, at } = row;
        this.history.push({ id, backendId, sessionId, title, state, at, read: row.read === true, muted: this.muted.has(key(row)) });
      }
      this.counts = this.count();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Could not load Workbench activity history.");
    }
  }

  watch(socket: Socket, mode?: "badge" | "open") {
    if (mode !== "open" && mode !== "badge") return this.detach(socket);
    if (this.viewers.get(socket) === mode) return;
    this.viewers.set(socket, mode);
    socket.send(encode(mode === "open" ? { ...this.counts, reset: true, entries: [...this.live.values(), ...this.history] }
      : this.counts));
  }

  detach(socket: Socket) { this.viewers.delete(socket); }

  // Backups can run before the debounced write. Only include durable state.
  snapshot() {
    return JSON.stringify({ history: this.history, muted: [...this.muted] });
  }

  transition(source: Source, state: ActivityState | "idle") {
    if (this.closed) return;
    const session = key(source);
    const previous = this.live.get(session);
    if (previous?.state === state || (!previous && state === "idle")) return;
    const removed = previous ? [previous.id] : [];
    this.live.delete(session);
    if (state === "idle") return this.publish([], removed);
    // Explicitly project metadata. Never retain a Task, a command or raw terminal output.
    const item: ActivityEntry = {
      id: randomUUID(), backendId: source.backendId, sessionId: source.sessionId, title: source.title.slice(0, 200),
      state, at: new Date().toISOString(), read: state === "working", muted: this.muted.has(session),
    };
    if (ended(item)) {
      this.history.unshift(item);
      if (this.history.length > limit) removed.push(this.history.pop()!.id);
      this.scheduleSave();
    } else this.live.set(session, item);
    this.publish([item], removed);
  }

  rename(backend: string, sessionId: string, title: string) {
    const entries = [...this.live.values(), ...this.history].filter(item =>
      item.backendId === backend && item.sessionId === sessionId && item.title !== title);
    if (!entries.length) return;
    for (const item of entries) item.title = title;
    this.publish(entries, []);
    if (entries.some(ended)) this.scheduleSave();
  }

  remove(backend: string, ids: string[]) {
    const keys = new Set(ids.map(id => backend + ":" + id));
    const removed: string[] = [];
    let changed = false;
    for (const session of keys) {
      if (this.muted.delete(session)) changed = true;
      const item = this.live.get(session);
      if (item) { removed.push(item.id); this.live.delete(session); }
    }
    this.history = this.history.filter(item => {
      if (!keys.has(key(item))) return true;
      removed.push(item.id);
      return false;
    });
    if (removed.length) this.publish([], removed);
    if (changed || removed.length) this.scheduleSave();
  }

  apply(input: ActivityAction) {
    const updated: ActivityEntry[] = [];
    if (input.action === "mute" || input.action === "unmute") {
      const all = [...this.live.values(), ...this.history];
      const item = all.find(entry => entry.id === input.id);
      if (!item) return;
      const session = key(item);
      const mute = input.action === "mute";
      if (mute) this.muted.add(session);
      else this.muted.delete(session);
      for (const entry of all) if (key(entry) === session && entry.muted !== mute) {
        entry.muted = mute;
        updated.push(entry);
      }
    } else {
      // An old click (even from another device) cannot acknowledge a new prompt.
      for (const entry of this.history) {
        if (input.action !== "readAll" && entry.id !== input.id) continue;
        const read = input.action !== "unread";
        if (read !== entry.read) { entry.read = read; updated.push(entry); }
      }
    }
    if (!updated.length) return;
    this.scheduleSave();
    this.publish(updated, []);
  }

  private count() {
    let unread = 0, working = 0;
    let codexApprovals: ActivityUpdate["codexApprovals"];
    for (const item of this.live.values()) {
      if (item.muted) continue;
      if (item.state === "working") working++;
      else if (!item.read) unread++;
      if (item.backendId === "codex" && item.state === "approval") {
        (codexApprovals ??= []).push({ id: item.id, sessionId: item.sessionId });
      }
    }
    for (const item of this.history) if (!item.read && !item.muted) unread++;
    return { unread, working, codexApprovals };
  }

  private publish(entries: ActivityEntry[], removed: string[]) {
    const previous = this.counts;
    const counts = this.counts = this.count();
    const badgeChanged = previous.unread !== counts.unread || previous.working !== counts.working ||
      previous.codexApprovals?.length !== counts.codexApprovals?.length ||
      counts.codexApprovals?.some((item, index) => item.id !== previous.codexApprovals?.[index]?.id);
    let detail: string | undefined, badge: string | undefined;
    for (const [socket, mode] of this.viewers) {
      try {
        if (mode === "open") socket.send(detail ??= encode({ ...counts, entries, removed }));
        else if (badgeChanged) socket.send(badge ??= encode(counts));
      } catch { this.detach(socket); }
    }
  }

  // Coalesce bursts; never write for working/blocked/idle transitions.
  private scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 500);
    this.timer.unref();
  }

  private flush() {
    this.timer = undefined;
    this.saving = this.saving.then(async () => {
      const tmp = this.file + "." + randomUUID() + ".tmp";
      await writeFile(tmp, this.snapshot(), { flag: "wx", mode: 0o600 });
      await rename(tmp, this.file);
    }).catch(() => console.warn("Could not save Workbench activity history."));
  }

  async close() {
    this.closed = true;
    this.viewers.clear();
    if (this.timer) { clearTimeout(this.timer); this.flush(); }
    await this.saving;
  }
}
