import { defaultMixSettings } from "@agent-workbench/protocol";
import type { ActivityState, AgentEvent, MixAction, MixMessage, MixPhase, MixState, MixUpdate, Task } from "@agent-workbench/protocol";
import type { WorkbenchStore } from "../storage/localStore.js";
import { runMixMember } from "./mixCli.js";
import { codexModels, reportedModels } from "./mixModels.js";
import { check, jobFrom, memberPrompt, membersFrom, mentions } from "./mixRouting.js";
import { MixStore, type Room } from "./mixStore.js";

type Listener = (update: MixUpdate) => void;
interface Running {
  controller: AbortController;
  startedAt: number;
  phase: MixPhase;
  partial: string;
  timer?: NodeJS.Timeout;
  done?: Promise<void>;
}

export class MixRooms {
  private readonly store: MixStore;
  private readonly active = new Map<string, Running>();
  private readonly stopping = new Map<string, Promise<void>>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly removing = new Set<string>();
  private closed = false;
  private readonly titles = new Map<string, string>();
  onActivity?: (id: string, title: string, state: ActivityState | "idle") => void;

  constructor(private readonly catalogStore: WorkbenchStore, private readonly proxy?: NodeJS.ProcessEnv) {
    this.store = new MixStore(catalogStore.path + ".mix.sqlite");
  }

  catalog() { return this.store.catalog(); }
  sessionMember(backend: string, id: string) { return this.store.sessionMember(backend, id); }
  defaults() { return this.store.defaults(); }
  async memberOptions() { return { defaults: this.defaults(), codexModels: await codexModels() }; }
  status(id: string) { return reportedModels(this.require(id)); }

  private require(id: string): Room {
    check(!this.closed && !this.removing.has(id), "Mix is unavailable.");
    const room = this.store.room(id);
    check(room, "Mix not found.");
    // Never automatically replay an interrupted native prompt after a gateway restart.
    if (room.pending.length && !this.active.has(id) && !room.paused) room.paused = "Interrupted. Continue to retry or stop to clear the queue.";
    return room;
  }

  async open(id: string): Promise<void> {
    check(!this.closed && !this.removing.has(id), "Mix is unavailable.");
    // A subscribed group already passed the catalog check when its socket opened.
    if (this.listeners.has(id)) return;
    const task = await this.catalogStore.getTask(id);
    check(task?.backendId === "brainstorm-mix" && !this.removing.has(id), "Mix not found.");
    this.titles.set(id, task.title);
    if (this.store.room(id)) return;
    const project = (await this.catalogStore.listProjects()).find(item => item.id === task.projectId);
    const history = await this.catalogStore.listEvents(id);
    check(project && (await this.catalogStore.getTask(id))?.backendId === "brainstorm-mix" && !this.removing.has(id), "Mix folder or group not found.");
    const settings = defaultMixSettings();
    const selected = settings.members.filter(member => task.brainstorm?.participants.some(p => p.enabled && p.id === member.backend));
    if (selected.length) settings.members = selected;
    if (task.brainstorm?.topic) history.unshift({ type: "user.message", taskId: id, timestamp: task.createdAt, text: task.brainstorm.topic });
    const paused = task.brainstorm && !selected.length
      ? "Previous members are unavailable. Review the new members before continuing." : undefined;
    this.create(task, project.path, settings, history, paused);
  }

  create(task: Task, cwd: string, input = defaultMixSettings(), history?: AgentEvent[], paused?: string): void {
    const { settings, save } = membersFrom(input, this.defaults());
    this.titles.set(task.id, task.title);
    this.store.create({ id: task.id, cwd, ...settings, sessions: {}, jobs: [], pending: [],
      replies: 0, failures: [], revision: 0, paused }, task.updatedAt, history, save);
  }

  private state(room: Room): MixState {
    const { members, jobs, paused, allowReplies, maxReplies, revision, failures, cwd } = room;
    const active = this.active.get(room.id);
    const running = active ? room.pending[0]?.member : undefined;
    return { members, jobs, paused, allowReplies, maxReplies, revision, failures, cwd, running,
      startedAt: active?.startedAt, phase: active?.phase,
      pending: room.pending.slice(running ? 1 : 0).map(turn => turn.member) };
  }

  snapshot(id: string): Extract<MixUpdate, { type: "snapshot" }> {
    return { type: "snapshot", state: this.state(this.require(id)), page: this.store.page(id), partial: this.active.get(id)?.partial ?? "" };
  }

  history(id: string, before: number) {
    check(Number.isSafeInteger(before) && before > 0, "Invalid history cursor.");
    this.require(id);
    return this.store.page(id, before);
  }

  subscribe(id: string, listener: Listener) {
    const listeners = this.listeners.get(id) ?? new Set<Listener>();
    listener(this.snapshot(id));
    listeners.add(listener);
    this.listeners.set(id, listeners);
    return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(id); };
  }

  private notify(id: string, event: MixUpdate) {
    for (const listener of this.listeners.get(id) ?? []) listener(event);
  }

  action(id: string, input: MixAction): void {
    const room = this.require(id);
    check(input && typeof input === "object", "Invalid Mix request.");
    if (input.type === "job" || input.type === "removeJob" || input.type === "settings") {
      check("revision" in input && input.revision === room.revision, "The group changed. Reopen the editor.");
      room.revision++;
    }
    const messages = this.store.change(room, post => {
      const schedule = (source: number, targets: string[], jobId?: string) => {
        check(room.pending.length + targets.length <= 64, "The message queue is full. Wait for replies or stop the discussion.");
        room.replies = 0;
        for (const member of targets) room.pending.push({ member, source, jobId });
      };
      switch (input.type) {
        case "settings": {
          check(!room.pending.length, "Wait for replies or stop the discussion before changing members.");
          const { settings, save } = membersFrom(input.settings, this.defaults(), room.members);
          const ids = new Set(settings.members.map(member => member.id));
          check(room.jobs.every(job => ids.has(job.assignee)), "Reassign or remove tasks before removing their owner.");
          for (const key of Object.keys(room.sessions)) if (!ids.has(key)) delete room.sessions[key];
          room.failures = room.failures.filter(key => {
            const before = room.members.find(member => member.id === key);
            const after = settings.members.find(member => member.id === key);
            return after && before?.network === after.network && before.codexModel === after.codexModel;
          });
          this.store.saveDefaults(save);
          Object.assign(room, settings);
          break;
        }
        case "message": {
          check(typeof input.text === "string" && input.text.trim() && input.text.length <= 16000, "Enter a message of up to 16,000 characters.");
          check(input.replyTo === undefined || Number.isSafeInteger(input.replyTo) && this.store.message(id, input.replyTo), "Invalid reply.");
          const text = input.text.trim();
          const ids = mentions(text, room.members);
          // Preserve explicit per-message CLI selection from older Workbench clients.
          const targets = input.targets;
          check(targets === undefined || Array.isArray(targets), "Invalid recipient list.");
          const chosen = targets ? ids.filter(key => targets.includes(room.members.find(m => m.id === key)!.backend)) : ids;
          check(chosen.length, "Choose an available Mix member.");
          schedule(post({ kind: "user", author: "You", text, replyTo: input.replyTo }).seq, chosen);
          break;
        }
        case "talk": {
          check(!room.pending.length && room.members.length > 1, "Wait for the current discussion to finish and choose two or more members.");
          const last = this.store.page(id).messages.reverse().find(message => message.kind === "user" || message.kind === "agent");
          check(last, "Start with a topic.");
          const message = post({ kind: "user", author: "You", text: "Discuss the latest point with each other. Add new evidence or explain any disagreement.", replyTo: last.seq });
          schedule(message.seq, room.members.map(member => member.id));
          break;
        }
        case "job": {
          const job = jobFrom(input.job, room, this.store);
          const previous = room.jobs.find(item => item.id === job.id);
          const assigned = !previous || previous.assignee !== job.assignee || previous.title !== job.title;
          if (assigned) check(!room.pending.some(turn => turn.jobId === job.id), "Wait for the task reply or stop the discussion.");
          if (previous) Object.assign(previous, job);
          else room.jobs.unshift(job);
          const owner = room.members.find(member => member.id === job.assignee)!;
          const status = { todo: "To do", doing: "Doing", done: "Done" }[job.status];
          const message = post({ kind: "task", author: "You", text: `@${owner.name} · ${status} · ${job.title}`, jobId: job.id, replyTo: job.source });
          if (assigned && job.status !== "done") schedule(message.seq, [job.assignee], job.id);
          break;
        }
        case "removeJob":
          check(room.jobs.some(job => job.id === input.id) && !room.pending.some(turn => turn.jobId === input.id), "Wait for the assigned reply before removing a task.");
          room.jobs = room.jobs.filter(job => job.id !== input.id);
          break;
        case "pause":
          room.paused = "Paused. The current reply can finish.";
          break;
        case "continue":
          check(room.paused, "Mix is not paused.");
          room.paused = undefined;
          room.replies = 0;
          break;
        case "clear":
          room.pending = room.pending.slice(0, this.active.has(id) ? 1 : 0);
          break;
        case "stop":
          room.paused = undefined;
          room.pending = [];
          post({ kind: "notice", author: "Mix", text: "Discussion stopped. Pending replies cleared." });
          break;
        default: check(false, "Unknown Mix action.");
      }
    });
    if (input.type === "stop") this.cancel(id);
    this.advance(room, messages);
  }

  // Each room has one speaker at a time. The next member sees all preceding replies.
  private advance(room: Room, messages: MixMessage[]) {
    const id = room.id;
    const turn = room.pending[0];
    if (!this.closed && !room.paused && turn && !this.active.has(id)) {
      const running: Running = { controller: new AbortController(), startedAt: Date.now(), phase: "starting", partial: "" };
      this.active.set(id, running);
      running.done = this.speak(room, running).catch(() => {
        if (this.active.get(id) !== running) return;
        this.cancel(id);
        this.onActivity?.(id, this.titles.get(id) ?? "Mix", "failed");
        this.notify(id, { type: "error", message: "Mix could not save this turn. Reopen the group before continuing." });
      });
    }
    // Report only lifecycle changes, never streamed text or individual phases.
    const report = (state: ActivityState | "idle") => this.onActivity?.(id, this.titles.get(id) ?? "Mix", state);
    if (messages.some(message => message.kind === "error")) report("failed");
    if (this.active.has(id)) report("working");
    else if (room.paused && turn) report("input");
    else if (messages.some(message => message.kind === "agent") && !room.failures.length) report("finished");
    else report("idle");
    this.notify(id, { type: "update", state: this.state(room), messages });
  }

  private async speak(start: Room, running: Running) {
    const { id } = start;
    // A rapid Stop + Send must not race a CLI still closing the same native session.
    const stopping = this.stopping.get(id);
    if (stopping) await stopping;
    if (running.controller.signal.aborted) return;
    const turn = start.pending[0]!;
    const member = start.members.find(item => item.id === turn.member)!;
    const { prompt, cursor } = memberPrompt(this.store, start, turn, member);
    let result: Awaited<ReturnType<typeof runMixMember>> | undefined, error = "";
    try {
      result = await runMixMember({
        proxy: this.proxy, network: member.network, codexModel: member.codexModel,
        backend: member.backend, cwd: start.cwd, prompt, sessionId: start.sessions[member.id]?.id, signal: running.controller.signal,
        onPhase: phase => {
          if (running.controller.signal.aborted || running.phase === phase) return;
          running.phase = phase;
          this.notify(id, { type: "phase", phase });
        },
        onText: text => {
          if (running.controller.signal.aborted) return;
          running.partial = text;
          if (!running.timer && this.listeners.has(id)) running.timer = setTimeout(() => {
            running.timer = undefined;
            this.notify(id, { type: "partial", text: running.partial });
          }, 80);
        },
      });
    } catch (failure) {
      error = failure instanceof Error ? failure.message : "Member unavailable.";
    }
    clearTimeout(running.timer);
    if (this.active.get(id) !== running) return;
    const room = this.require(id);
    const messages = this.store.change(room, post => {
      room.pending.shift();
      room.failures = room.failures.filter(key => key !== member.id);
      const common = { author: member.name, memberId: member.id, replyTo: turn.source, jobId: turn.jobId };
      if (!result) {
        room.failures.push(member.id);
        post({ ...common, kind: "error", text: error });
        return;
      }
      const reply = post({ ...common, kind: "agent", text: result.text });
      room.sessions[member.id] = { id: result.sessionId, cursor, lastModel: result.model };
      if (!room.allowReplies) return;
      for (const key of mentions(reply.text, room.members, member.id)) {
        if (room.pending.some(queued => queued.member === key) || room.pending.length >= 64) continue;
        room.pending.push({ member: key, source: reply.seq, auto: true });
      }
      if (turn.auto) room.replies++;
      if (room.replies >= room.maxReplies && room.pending.some(queued => queued.auto)) {
        room.paused = "Automatic reply limit reached. Continue for another round or stop here.";
      }
    });
    this.active.delete(id);
    this.advance(room, messages);
  }

  private cancel(id: string) {
    const running = this.active.get(id);
    if (!running) return this.stopping.get(id);
    this.active.delete(id);
    clearTimeout(running.timer);
    running.controller.abort();
    if (running.done) {
      this.stopping.set(id, running.done);
      void running.done.then(() => {
        if (this.stopping.get(id) === running.done) this.stopping.delete(id);
      });
    }
    return running.done;
  }

  async remove(id: string) {
    this.require(id);
    this.removing.add(id);
    try {
      await this.cancel(id);
      const deletedTaskIds = await this.catalogStore.deleteNativeSessions("brainstorm-mix", [id]);
      this.store.remove(id);
      this.notify(id, { type: "deleted" });
      this.listeners.delete(id);
      this.titles.delete(id);
      return { deletedTaskIds, deletedSessionIds: [id] };
    } finally { this.removing.delete(id); }
  }

  async close() {
    this.closed = true;
    for (const id of this.active.keys()) this.cancel(id);
    await Promise.all(this.stopping.values());
    this.listeners.clear();
    this.store.close();
  }
}
