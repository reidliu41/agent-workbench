import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, unlink, writeFile } from "node:fs/promises";
import type { ActivityAction, ActivityEntry, ActivityState, ActivityUpdate } from "@agent-workbench/protocol";

type Socket = { send(data: string): void };
type Backend = ActivityEntry["backendId"];
type Source = Pick<ActivityEntry, "backendId" | "sessionId" | "title" | "profile">;

const limit = 100;
const liveLimit = 500;
const muteLimit = 1_000;
const fileLimit = 1024 * 1024;
const activityId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const profileName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// brainstorm-mix is the local Brainstorm session runner, not upstream MixRooms P2P.
const backendIds = new Set<Backend>(["codex", "claude", "opencode", "hermes", "brainstorm-mix"]);
const states = new Set<ActivityState>(["working", "approval", "input", "finished", "failed"]);
const control = /[\u0000-\u001f\u007f]/;

const key = (source: Pick<ActivityEntry, "backendId" | "profile" | "sessionId">) =>
  source.backendId + ":" + (source.profile ?? "") + ":" + source.sessionId;
const ended = (item: ActivityEntry) => item.state === "finished" || item.state === "failed";
const encode = (center: ActivityUpdate) => JSON.stringify({ type: "activity.center", center });

function validProfile(value: unknown): value is string {
  return typeof value === "string" && profileName.test(value) && !value.includes("..");
}

function validSession(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && !control.test(value);
}

function safeTitle(value: unknown): string {
  if (typeof value !== "string") return "Session";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200) || "Session";
}

function validDate(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
}

/** Only the gateway owns live state. History is bounded independently, so an
 * active decision can never be evicted by a busy neighboring session. */
export class ActivityCenter {
  private readonly viewers = new Map<Socket, "badge" | "open">();
  private readonly live = new Map<string, ActivityEntry>();
  private readonly muted = new Set<string>();
  private history: ActivityEntry[] = [];
  private counts = { unread: 0, working: 0 };
  private timer?: NodeJS.Timeout;
  private saving = Promise.resolve();
  private closed = false;

  constructor(private readonly file: string) {}

  async init(): Promise<void> {
    try {
      // The activity journal is private local metadata. Refuse symlinks,
      // cross-user files, broad permissions and oversized input.
      const handle = await open(this.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const info = await handle.stat();
        const owner = process.getuid?.();
        if (!info.isFile() || info.size > fileLimit || info.nlink !== 1 ||
            (owner !== undefined && info.uid !== owner) ||
            (process.platform !== "win32" && (info.mode & 0o077) !== 0)) {
          throw new Error("Activity journal is not private.");
        }
        const data = JSON.parse(await handle.readFile("utf8")) as { history?: unknown; muted?: unknown };
        if (!Array.isArray(data.muted) || !Array.isArray(data.history)) return;
        const muted = data.muted as unknown[];
        const history = data.history as unknown[];
        for (const id of muted.slice(0, muteLimit)) {
          if (typeof id === "string" && id.length <= 1024 && !control.test(id)) this.muted.add(id);
        }
        for (const row of history.slice(0, limit)) {
          if (!row || typeof row !== "object") continue;
          const item = row as Record<string, unknown>;
          if (!activityId.test(String(item.id)) || !backendIds.has(item.backendId as Backend) ||
              !validSession(item.sessionId) || !states.has(item.state as ActivityState) || !validDate(item.at)) continue;
          if (item.profile !== undefined && !validProfile(item.profile)) continue;
          const entry: ActivityEntry = {
            id: item.id as string,
            backendId: item.backendId as Backend,
            sessionId: item.sessionId as string,
            title: safeTitle(item.title),
            state: item.state as ActivityState,
            at: item.at as string,
            read: item.read === true,
            muted: this.muted.has(key({
              backendId: item.backendId as Backend,
              sessionId: item.sessionId as string,
              profile: item.profile as string | undefined,
            })),
            profile: item.profile as string | undefined,
          };
          if (ended(entry)) this.history.push(entry);
        }
        this.counts = this.count();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Could not load Workbench activity history.");
    }
  }

  watch(socket: Socket, mode?: "badge" | "open"): void {
    if (mode !== "open" && mode !== "badge") {
      this.detach(socket);
      return;
    }
    if (this.viewers.get(socket) === mode) return;
    this.viewers.set(socket, mode);
    socket.send(encode(mode === "open" ? { ...this.counts, reset: true, entries: [...this.live.values(), ...this.history] }
      : this.counts));
  }

  detach(socket: Socket): void {
    this.viewers.delete(socket);
  }

  // Backups can run before the debounced write. Only include durable state.
  snapshot() {
    return JSON.stringify({ history: this.history, muted: [...this.muted] });
  }

  transition(source: Source, state: ActivityState | "idle"): void {
    if (this.closed || !backendIds.has(source.backendId) || !validSession(source.sessionId)) return;
    if (source.profile !== undefined && !validProfile(source.profile)) return;
    if (state !== "idle" && !states.has(state)) return;
    const session = key(source);
    const previous = this.live.get(session);
    if (previous?.state === state || (!previous && state === "idle")) return;
    const removed = previous ? [previous.id] : [];
    this.live.delete(session);
    if (state === "idle") {
      this.publish([], removed);
      return;
    }
    // Explicitly project metadata. Never retain a Task, a command, a path or raw terminal output.
    const item: ActivityEntry = {
      id: randomUUID(),
      backendId: source.backendId,
      sessionId: source.sessionId,
      profile: source.profile,
      title: safeTitle(source.title),
      state,
      at: new Date().toISOString(),
      read: state === "working",
      muted: this.muted.has(session),
    };
    if (ended(item)) {
      this.history.unshift(item);
      if (this.history.length > limit) removed.push(this.history.pop()!.id);
      this.scheduleSave();
    } else {
      this.live.set(session, item);
      if (this.live.size > liveLimit) {
        const oldest = this.live.values().next().value;
        if (oldest && oldest.id !== item.id) {
          this.live.delete(key(oldest));
          removed.push(oldest.id);
        }
      }
    }
    this.publish([item], removed);
  }

  rename(backend: string, sessionId: string, title: string, profile?: string): void {
    if (this.closed || !backendIds.has(backend as Backend) || !validSession(sessionId) ||
        (profile !== undefined && !validProfile(profile))) return;
    const next = safeTitle(title);
    const entries = [...this.live.values(), ...this.history].filter(item =>
      item.backendId === backend && item.sessionId === sessionId &&
      (profile === undefined || item.profile === profile) && item.title !== next);
    if (!entries.length) return;
    for (const item of entries) item.title = next;
    this.publish(entries, []);
    if (entries.some(ended)) this.scheduleSave();
  }

  remove(backend: string, ids: string[], profile?: string): void {
    if (this.closed || !backendIds.has(backend as Backend) || (profile !== undefined && !validProfile(profile))) return;
    const keys = new Set(ids.slice(0, 1000).filter(validSession).map(id => key({ backendId: backend as Backend, sessionId: id, profile })));
    const removed: string[] = [];
    let changed = false;
    for (const session of keys) {
      if (this.muted.delete(session)) changed = true;
      const item = this.live.get(session);
      if (item) {
        removed.push(item.id);
        this.live.delete(session);
      }
    }
    this.history = this.history.filter(item => {
      if (!keys.has(key(item))) return true;
      removed.push(item.id);
      return false;
    });
    if (removed.length) this.publish([], removed);
    if (changed || removed.length) this.scheduleSave();
  }

  apply(input: ActivityAction): void {
    if (this.closed) return;
    const updated: ActivityEntry[] = [];
    if (input.action === "mute" || input.action === "unmute") {
      const all = [...this.live.values(), ...this.history];
      const item = all.find(entry => entry.id === input.id);
      if (!item) return;
      const session = key(item);
      const mute = input.action === "mute";
      if (mute) {
        this.muted.add(session);
        while (this.muted.size > muteLimit) this.muted.delete(this.muted.values().next().value!);
      } else {
        this.muted.delete(session);
      }
      for (const entry of all) if (key(entry) === session && entry.muted !== mute) {
        entry.muted = mute;
        updated.push(entry);
      }
    } else {
      // An old click (even from another device) cannot acknowledge a new prompt.
      for (const entry of this.history) {
        if (input.action !== "readAll" && entry.id !== input.id) continue;
        const read = input.action !== "unread";
        if (read !== entry.read) {
          entry.read = read;
          updated.push(entry);
        }
      }
    }
    if (!updated.length) return;
    this.scheduleSave();
    this.publish(updated, []);
  }

  private count(): { unread: number; working: number } {
    let unread = 0;
    let working = 0;
    for (const item of this.live.values()) {
      if (item.muted) continue;
      if (item.state === "working") working++;
      else if (!item.read) unread++;
    }
    for (const item of this.history) if (!item.read && !item.muted) unread++;
    return { unread, working };
  }

  private publish(entries: ActivityEntry[], removed: string[]): void {
    const previous = this.counts;
    const counts = this.counts = this.count();
    let detail: string | undefined;
    let badge: string | undefined;
    for (const [socket, mode] of this.viewers) {
      try {
        if (mode === "open") socket.send(detail ??= encode({ ...counts, entries, removed }));
        else if (previous.unread !== counts.unread || previous.working !== counts.working) socket.send(badge ??= encode(counts));
      } catch {
        this.detach(socket);
      }
    }
  }

  // Coalesce bursts; never write for working/blocked/idle transitions.
  private scheduleSave(): void {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => this.flush(), 500);
    this.timer.unref();
  }

  private flush(): void {
    this.timer = undefined;
    this.saving = this.saving.then(async () => {
      const tmp = this.file + "." + randomUUID() + ".tmp";
      try {
        await writeFile(tmp, this.snapshot(), { flag: "wx", mode: 0o600 });
        await rename(tmp, this.file);
      } finally {
        await unlink(tmp).catch(() => undefined);
      }
    }).catch(() => console.warn("Could not save Workbench activity history."));
  }

  async close(): Promise<void> {
    this.closed = true;
    this.viewers.clear();
    if (this.timer) {
      clearTimeout(this.timer);
      this.flush();
    }
    await this.saving;
  }
}
