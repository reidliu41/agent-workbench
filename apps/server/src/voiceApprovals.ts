import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  VOICE_WINDOW_MS, approvalMode, parseVoicePreferences,
  type ApprovalOptions, type ApprovalPresence, type VoiceAction, type VoiceEvent, type VoicePreferences, type VoicePrompt,
} from "@agent-workbench/protocol";
import type { WebSocket } from "ws";
import { allowsAutoYes } from "./autoYes.js";

const ANNOUNCEMENT_TIMEOUT_MS = 15_000;
const CONFIRM_TIMEOUT_MS = 3000;
// Only hold the native dialog for a quick browser round trip. A stalled
// tab or a long queue must leave the command reviewable in the CLI.
const NATIVE_FALLBACK_MS = 1500;

type RequestId = number | string;
interface Pending {
  prompt: VoicePrompt & { options: ApprovalOptions; mode: "popup" | "voice" };
  owner: WebSocket;
  source: WebSocket;
  request: RequestId;
  turn: string;
  item: string;
  expires: number;
  previewed?: boolean;
  listening?: boolean;
  armed?: boolean;
  elapsed?: boolean;
  native?: { show: () => void; timer: NodeJS.Timeout };
}

function finishNative(ticket: Pending, outcome: "manual" | "resolved") {
  const native = ticket.native;
  if (!native) return;
  ticket.native = undefined;
  clearTimeout(native.timer);
  if (outcome === "manual") native.show();
}

// A skipped or expired popup leaves the native RPC open. Keep only the
// identifiers needed to clear its badge, never a command or an actionable ticket.
type ManualRequest = Pick<Pending, "owner" | "source" | "request" | "turn" | "item"> & {
  prompt: Pick<Pending["prompt"], "thread" | "mode">;
};

function validPrefix(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 1024 &&
    value.every(arg => typeof arg === "string" && arg.trim() && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(arg)) &&
    value.join(" ").length <= 32768;
}

// A proposed prefix is not permission to use it if Codex supplied an
// explicit decision list. Never infer a policy from the displayed command.
function approvalOptions(params: Record<string, unknown>): ApprovalOptions | undefined {
  const offered = params.availableDecisions;
  const proposed = params.proposedExecpolicyAmendment;
  if (offered == null) {
    return { no: "cancel", remember: validPrefix(proposed) ? { kind: "prefix", prefix: proposed } : undefined };
  }
  if (!Array.isArray(offered) || !offered.includes("accept")) return;
  const options: ApprovalOptions = {
    no: offered.includes("cancel") ? "cancel" : offered.includes("decline") ? "decline" : undefined,
  };
  const policies = offered.filter(d => d && typeof d === "object" && "acceptWithExecpolicyAmendment" in d);
  if (offered.includes("acceptForSession")) {
    options.remember = { kind: "session" };
  } else if (policies.length === 1) {
    const prefix = policies[0].acceptWithExecpolicyAmendment?.execpolicy_amendment;
    if (validPrefix(prefix) && (proposed == null || (validPrefix(proposed) && proposed.length === prefix.length &&
        proposed.every((arg, i) => arg === prefix[i])))) {
      options.remember = { kind: "prefix", prefix };
    }
  }
  return options;
}

function decisionFor(action: VoiceAction, options: ApprovalOptions) {
  if (action.type === "yes") return "accept";
  if (action.type !== "choose") return;
  if (action.choice === "once") return "accept";
  if (action.choice === "no") return options.no;
  if (action.choice !== "remember" || !options.remember) return;
  return options.remember.kind === "session" ? "acceptForSession" :
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: options.remember.prefix } };
}

// One queue per gateway, even when multiple browsers can see the same CLI.
// A ticket only refers to a live RPC on its original private connection.
// With no listener, nothing is stored and no requests are replayed on enable.
export class VoiceApprovals {
  private readonly listeners = new Map<WebSocket, VoicePreferences & {
    watchManual: boolean; watchQueue: boolean; presence: ApprovalPresence;
    deferNative: Set<string>;
  }>();
  private readonly queue: Pending[] = [];
  private readonly manual = new Set<ManualRequest>();
  private timer?: NodeJS.Timeout;
  private deadline = 0;

  get enabled(): boolean { return this.listeners.size > 0; }
  get pending(): boolean { return this.queue.length > 0 || this.manual.size > 0; }

  connect(socket: WebSocket): void {
    socket.on("close", () => {
      this.listeners.delete(socket);
      this.resolve(p => p.owner === socket, "manual");
    });
    socket.on("message", raw => {
      let action: VoiceAction;
      try { action = JSON.parse(String(raw)); } catch { return; }
      if (action?.type === "subscribe") {
        const prefs = parseVoicePreferences(action.modes ?? action.preferences);
        if (!prefs) return;
        const deferNative = new Set(Array.isArray(action.deferNative) ? action.deferNative.filter(id => typeof id === "string") : []);
        this.listeners.set(socket, { ...prefs, watchManual: action.watchManual === true,
          watchQueue: action.watchQueue === true, presence: action.presence ?? "visible", deferNative });
        this.resolve(p => p.owner === socket && approvalMode(prefs, p.prompt.thread) !== p.prompt.mode, "manual");
        for (const p of this.queue) {
          if (p.owner === socket && (!deferNative.has(p.prompt.thread) || action.presence === "hidden")) finishNative(p, "manual");
        }
        this.send(socket, { type: "ready" });
        return;
      }
      if (action?.type === "presence") {
        const listener = this.listeners.get(socket);
        if (listener) listener.presence = action.presence;
        if (action.presence === "hidden") {
          for (const p of this.queue) if (p.owner === socket) finishNative(p, "manual");
        }
        return;
      }
      const current = this.queue[0];
      if (!current) return;
      // Only explicit clicks on a delivered ticket may bypass FIFO. Timers,
      // one-shot plans and the microphone always belong to the queue head.
      if (action?.id !== current.prompt.id) {
        if (action?.type !== "choose" && action?.type !== "skip") return;
        const queued = this.queue.find(p => p.previewed && p.owner === socket && p.prompt.id === action.id);
        if (!queued) return;
        if (action.type === "skip" || performance.now() >= queued.expires) return this.remove(p => p === queued);
        return this.respond(queued, action);
      }
      if (current.owner !== socket) return;
      const now = performance.now();
      if (action.type === "skip" || now >= current.expires) return this.remove(p => p === current);
      if (action.type === "armTimeout") {
        if (!current.prompt.supportsAutoYes || action.thread !== current.prompt.thread || typeof action.enabled !== "boolean") return;
        if (current.elapsed || (this.deadline && now >= this.deadline)) return this.remove(p => p === current);
        current.armed = action.enabled;
        return;
      }
      if (!this.deadline && (action.type === "displayed" || (action.type === "listening" && current.prompt.mode === "voice"))) {
        finishNative(current, "manual");
        current.listening = action.type === "listening";
        this.deadline = now + VOICE_WINDOW_MS;
        this.timeout(current, Math.min(VOICE_WINDOW_MS, current.expires - now));
        return;
      }
      if (action.type === "yes" && !current.listening) return;
      if (action.type === "autoYes") {
        if (!current.prompt.supportsAutoYes || action.thread !== current.prompt.thread) return;
        if (action.when === "timeout") {
          if (!current.armed || !current.elapsed || now < this.deadline) return;
        } else if (action.when !== "immediate" || (this.deadline && now >= this.deadline)) return;
      } else if (this.deadline && now >= this.deadline && !(current.elapsed && action.type === "choose" && action.choice === "no")) {
        return this.remove(p => p === current);
      }
      this.respond(current, action);
    });
  }

  private respond(current: Pending, action: VoiceAction) {
    // Only the original RPC supplies the arguments, never the browser.
    const decision = action.type === "autoYes" ? "accept" : decisionFor(action, current.prompt.options);
    if (!decision) return;
    if (current.source.readyState === current.source.OPEN && current.owner.readyState === current.owner.OPEN) {
      current.source.send(JSON.stringify({ id: current.request, result: { decision } }));
    } else finishNative(current, "manual");
    this.answered(current.source, current.request);
  }

  request(source: WebSocket, thread: string, request: RequestId, params: Record<string, unknown>,
    showNative?: () => void): "deferred" | undefined {
    if (!this.enabled || !thread || params.threadId !== thread) return;
    if (typeof request === "string" ? !request : !Number.isSafeInteger(request)) return;
    // Each RPC id is scoped to a single connection. Ambiguous duplicates
    // must stay manual, even if the replacement isn't eligible for voice.
    if (this.queue.some(p => p.source === source && p.request === request)) {
      this.answered(source, request);
      return;
    }
    if (this.queue.length >= 32 || (params.kind != null && params.kind !== "command") ||
        (params.environmentId != null && params.environmentId !== "local") ||
        params.networkApprovalContext || params.additionalPermissions || params.proposedNetworkPolicyAmendments ||
        typeof params.turnId !== "string" || !params.turnId || typeof params.itemId !== "string" || !params.itemId ||
        typeof params.command !== "string" || !params.command.trim() || params.command.length > 32768 ||
        /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(params.command)) return;
    const options = approvalOptions(params);
    if (!options) return;
    // A silent default on another device must not steal an opted-in voice request.
    for (const mode of ["voice", "popup"] as const) {
      const owner = this.ownerFor(thread, mode);
      if (!owner) continue;
      const listener = this.listeners.get(owner)!;
      const prompt: Pending["prompt"] = {
        id: randomUUID(), thread, command: params.command, windowMs: VOICE_WINDOW_MS, mode, options,
        supportsAutoYes: allowsAutoYes(params.command),
        cwd: typeof params.cwd === "string" ? params.cwd : undefined,
        reason: typeof params.reason === "string" ? params.reason : undefined,
      };
      // Reserve the full window for every request ahead of this one.
      const expires = performance.now() + (this.queue.length + 1) * (ANNOUNCEMENT_TIMEOUT_MS + VOICE_WINDOW_MS + CONFIRM_TIMEOUT_MS);
      const ref = { owner, source, request, turn: params.turnId, item: params.itemId };
      if (!prompt.supportsAutoYes && listener.watchManual && this.manual.size < 64) {
        this.manual.add({ ...ref, prompt: { thread, mode } });
        this.notifyManual(owner);
      }
      const previewed = this.queue.length > 0 && listener.watchQueue;
      const ticket: Pending = { ...ref, prompt, expires, previewed };
      // The hint only changes delivery to the terminal. The browser must
      // still confirm the exact ticket at the front of the queue.
      const deferred = showNative && prompt.supportsAutoYes && listener.deferNative.has(thread);
      if (deferred) {
        const timer = setTimeout(() => finishNative(ticket, "manual"), NATIVE_FALLBACK_MS);
        timer.unref();
        ticket.native = { show: showNative, timer };
      }
      this.queue.push(ticket);
      if (this.queue.length === 1) this.next();
      else if (previewed) this.send(owner, { type: "queued", prompt });
      return deferred ? "deferred" : undefined;
    }
  }

  private ownerFor(thread: string, mode: "voice" | "popup") {
    let visible: WebSocket | undefined;
    for (const [owner, prefs] of this.listeners) {
      if (owner.readyState !== owner.OPEN || prefs.presence === "hidden" || approvalMode(prefs, thread) !== mode) continue;
      if (prefs.presence === "focused") return owner;
      visible ??= owner;
    }
    return visible;
  }

  answered(source: WebSocket, id: RequestId): void {
    this.resolve(p => p.source === source && p.request === id);
  }

  completed(source: WebSocket, thread: string, turn?: string, item?: string): void {
    this.resolve(p => p.source === source && p.prompt.thread === thread &&
      (!turn || p.turn === turn) && (!item || p.item === item));
  }

  disconnect(source: WebSocket): void {
    this.resolve(p => p.source === source);
  }

  private notifyManual(owner: WebSocket) {
    const threads = new Set<string>();
    for (const entry of this.manual) if (entry.owner === owner) threads.add(entry.prompt.thread);
    this.send(owner, { type: "manual", threads: [...threads] });
  }

  private resolve(matches: (p: ManualRequest) => boolean, outcome: "manual" | "resolved" = "resolved") {
    if (this.manual.size) {
      const changed = new Set<WebSocket>();
      for (const entry of this.manual) {
        if (!matches(entry)) continue;
        this.manual.delete(entry);
        changed.add(entry.owner);
      }
      for (const owner of changed) this.notifyManual(owner);
    }
    this.remove(matches, outcome);
  }

  private remove(matches: (p: Pending) => boolean, outcome: "manual" | "resolved" = "manual"): void {
    const first = this.queue[0];
    if (!first) return;
    for (let i = this.queue.length - 1; i >= 0; --i) {
      const entry = this.queue[i]!;
      if (!matches(entry)) continue;
      this.queue.splice(i, 1);
      finishNative(entry, outcome);
      if (entry === first || entry.previewed) this.send(entry.owner, { type: "clear", id: entry.prompt.id });
    }
    if (this.queue[0] === first) return;
    clearTimeout(this.timer);
    this.deadline = 0;
    this.next();
  }

  private next(): void {
    while (this.queue[0]) {
      const first = this.queue[0];
      if (first.owner.readyState === first.owner.OPEN && first.source.readyState === first.source.OPEN &&
          first.expires > performance.now()) {
        first.expires = Math.min(first.expires, performance.now() + ANNOUNCEMENT_TIMEOUT_MS + VOICE_WINDOW_MS + CONFIRM_TIMEOUT_MS);
        // The owner already has the command and rule. Only send its ID again.
        this.send(first.owner, first.previewed ? { type: "promote", id: first.prompt.id } : { type: "prompt", prompt: first.prompt });
        this.timeout(first, Math.min(ANNOUNCEMENT_TIMEOUT_MS, first.expires - performance.now()));
        return;
      }
      this.queue.shift();
      finishNative(first, "manual");
      if (first.previewed) this.send(first.owner, { type: "clear", id: first.prompt.id });
    }
  }

  private timeout(first: Pending, ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (first !== this.queue[0]) return;
      // A timer alone can never authorize a command. Ask the same live tab
      // to confirm its session choice, after the full countdown has elapsed.
      if (first.armed && this.deadline && !first.elapsed && this.deadline <= first.expires) {
        const now = performance.now();
        if (now < this.deadline) return this.timeout(first, Math.ceil(this.deadline - now));
        first.expires = Math.min(first.expires, this.deadline + CONFIRM_TIMEOUT_MS);
        if (now < first.expires) {
          first.elapsed = true;
          this.send(first.owner, { type: "elapsed", id: first.prompt.id, thread: first.prompt.thread });
          return this.timeout(first, first.expires - now);
        }
      }
      this.remove(p => p === first);
    }, ms);
    this.timer.unref();
  }

  private send(socket: WebSocket, event: VoiceEvent): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
  }
}
