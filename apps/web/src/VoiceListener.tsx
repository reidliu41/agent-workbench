import { LoginError, openSocket } from "./gatewayAuth";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  approvalMode, voiceWindowMs, type ApprovalChoice, type ApprovalPresence, type AutoYes, type NativeCliSession, type VoiceAction,
  type VoiceEvent, type VoicePreferences, type VoicePrompt,
} from "@agent-workbench/protocol";
import { ApprovalButtons } from "./ApprovalControls";
import { usePendingCodexApprovals } from "./SessionActivity";
import type { ApprovalPlan, ApprovalTicket, ApprovalWarning } from "./VoiceApproval";
import type { askOnce } from "./voiceSpeech";

function VoiceCountdown({ until }: { until: number }) {
  const [seconds, setSeconds] = useState(0);
  useLayoutEffect(() => {
    let timer: number | undefined;
    function tick() {
      // Follow the original deadline even after a delayed tick or a silence retry.
      const remaining = Math.max(0, until - performance.now());
      const next = Math.ceil(remaining / 1000);
      setSeconds(next);
      if (next > 0) timer = window.setTimeout(tick, Math.ceil(remaining - (next - 1) * 1000));
    }
    tick();
    return () => clearTimeout(timer);
  }, [until]);
  return <b role="timer">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} left</b>;
}

function presence(): ApprovalPresence {
  return document.hidden ? "hidden" : document.hasFocus() ? "focused" : "visible";
}

// The terminal may still be waiting after a popup expires or its owner
// disconnects. Activity metadata can only navigate to Codex, never approve.
function useReminders(prompts: VoicePrompt[], prefs: VoicePreferences) {
  const pending = usePendingCodexApprovals();
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [shown, setShown] = useState<string[]>([]);
  const due = useRef(0);
  const missing = useMemo(() => pending.filter(item =>
    approvalMode(prefs, item.sessionId) !== "off" && !dismissed.includes(item.id) &&
    !prompts.some(p => p.thread === item.sessionId)), [pending, prefs, dismissed, prompts]);
  useEffect(() => {
    setDismissed(prev => prev.length ? prev.filter(id => pending.some(item => item.id === id)) : prev);
  }, [pending]);
  useEffect(() => {
    // Give the ticket socket a head start. Other queue traffic must not
    // keep pushing the same reminder into the future.
    if (missing.every(item => shown.includes(item.id))) {
      due.current = 0;
      if (shown.length > missing.length) setShown(missing.map(item => item.id));
      return;
    }
    due.current ||= performance.now() + 450;
    const timer = window.setTimeout(() => setShown(missing.map(item => item.id)), due.current - performance.now());
    return () => clearTimeout(timer);
  }, [missing, shown]);
  const dismiss = useCallback((thread: string) => {
    const item = pending.find(item => item.sessionId === thread);
    if (item) setDismissed(prev => [...prev, item.id]);
  }, [pending]);
  return { reminders: missing.filter(item => shown.includes(item.id)), dismiss };
}

export default function VoiceListener({ onTickets, onManual, token, prefs, sessions, warn, automatic, setAutomatic, openSessionTab }: {
  openSessionTab: (sessionId: string) => boolean;
  onTickets: (tickets?: ReadonlyMap<string, ApprovalTicket>) => void;
  onManual: (threads?: string[]) => void;
  token: string; prefs: VoicePreferences; sessions: NativeCliSession[]; warn: (warning: ApprovalWarning) => void;
  automatic: ReadonlyMap<string, ApprovalPlan>; setAutomatic: (id: string, mode?: ApprovalPlan) => void;
}) {
  const [current, show] = useState<{ prompt: VoicePrompt; name: string; until?: number; silent?: boolean; review?: boolean }>();
  const [queued, setQueued] = useState<VoicePrompt[]>([]);
  const head = current?.prompt;
  const allPrompts = useMemo(() => head ? [head, ...queued] : queued, [head, queued]);
  const deferNative = useMemo(() => {
    const threads = [...automatic].filter(([, plan]) => plan === "immediate").map(([thread]) => thread);
    return threads.length ? threads : undefined;
  }, [automatic]);
  // Keep silent tickets in FIFO and suppress duplicate activity reminders.
  // Only requests with visible controls belong in the count and keyboard handlers.
  const { reminders, dismiss } = useReminders(allPrompts, prefs);
  const prompts = useMemo(() => {
    if (!queued.length || !deferNative) return allPrompts;
    return allPrompts.filter(p => p === head || !p.supportsAutoYes || !p.mode || automatic.get(p.thread) !== "immediate");
  }, [allPrompts, head, queued.length, automatic, deferNative]);
  const cardRef = useRef<HTMLElement>(null);
  const controls = useRef<{ sync: () => void; syncAuto: () => void; choose: (id: string, choice?: ApprovalChoice) => void;
    toggle: (prompt: VoicePrompt, mode: AutoYes) => void } | undefined>(undefined);
  const latest = useRef({ prefs, sessions, automatic, dismiss, deferNative });
  useLayoutEffect(() => { latest.current = { prefs, sessions, automatic, dismiss, deferNative }; }, [prefs, sessions, automatic, dismiss, deferNative]);
  useLayoutEffect(() => controls.current?.sync(), [prefs, deferNative]);
  useLayoutEffect(() => controls.current?.syncAuto(), [automatic]);

  useLayoutEffect(() => {
    let disposed = false, socket: WebSocket | undefined, retry: number | undefined, attempt = 0;
    let active: VoicePrompt | undefined;
    const waiting = new Map<string, VoicePrompt>();
    const responding = new Set<string>();
    let armed = false;
    let speech: ReturnType<typeof askOnce> | undefined;
    let expiry: number | undefined;
    function send(message: VoiceAction) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    }
    function clearWaiting() {
      responding.clear();
      if (!waiting.size) return;
      waiting.clear();
      setQueued([]);
    }
    function consumePlan(thread: string) {
      const plan = latest.current.automatic.get(thread);
      if (plan !== "once" && plan !== "remember") return;
      // Do not carry a one-shot plan over to the following request, even
      // if this one was handled in Codex before it reached the front.
      const remaining = new Map(latest.current.automatic);
      remaining.delete(thread);
      latest.current.automatic = remaining;
      setAutomatic(thread);
      return plan;
    }
    function reset() {
      clearTimeout(expiry);
      active = undefined;
      armed = false;
      speech?.cancel();
      speech = undefined;
      show(undefined);
      if (document.hidden) closeSocket();
    }
    function finish(id: string, choice?: ApprovalChoice | "yes") {
      const prompt = active?.id === id ? active : waiting.get(id);
      if (!prompt || responding.has(id) || (choice === "yes" && prompt !== active)) return;
      const allowed = !document.hidden && approvalMode(latest.current.prefs, prompt.thread) === (prompt.mode ?? "voice");
      if (!choice || !allowed) send({ type: "skip", id });
      else if (choice === "yes") send({ type: "yes", id });
      else send({ type: "choose", id, choice });
      if (prompt === active) reset();
      else responding.add(id);
    }
    function toggle(prompt: VoicePrompt, mode: AutoYes) {
      if (active !== prompt || document.hidden || !prompt.supportsAutoYes) return;
      setAutomatic(prompt.thread, latest.current.automatic.get(prompt.thread) === mode ? undefined : mode);
    }
    function autoYes(prompt: VoicePrompt, when: AutoYes) {
      if (prompt !== active) return;
      const { thread, id } = prompt;
      if (!prompt.supportsAutoYes || document.hidden || latest.current.automatic.get(thread) !== when ||
          approvalMode(latest.current.prefs, thread) !== prompt.mode) return finish(id);
      send({ type: "autoYes", id, thread, when });
      reset();
    }
    function syncAuto() {
      if (!active?.supportsAutoYes) return;
      const mode = latest.current.automatic.get(active.thread);
      if (mode === "immediate") return autoYes(active, mode);
      if (armed === (mode === "timeout")) return;
      armed = mode === "timeout";
      send({ type: "armTimeout", thread: active.thread, id: active.id, enabled: armed });
    }
    function sync() {
      const { prefs: modes, deferNative } = latest.current;
      if (active && approvalMode(modes, active.thread) !== (active.mode ?? "voice")) finish(active.id);
      // A gateway still running the old build must see silent alerts as off.
      const preferences = {
        all: modes.all === "voice",
        overrides: Object.fromEntries(Object.entries(modes.overrides).map(([id, mode]) => [id, mode === "voice"])),
      };
      send({ type: "subscribe", preferences, modes, watchManual: true, watchQueue: true, presence: presence(), deferNative });
    }
    async function begin(prompt: VoicePrompt) {
      if (active || document.hidden || approvalMode(latest.current.prefs, prompt.thread) !== (prompt.mode ?? "voice")) {
        send({ type: "skip", id: prompt.id });
        return;
      }
      const session = latest.current.sessions.find(s => s.backendId === "codex" && s.id === prompt.thread);
      const name = session?.displayName || prompt.thread.slice(-8);
      active = prompt;
      const plan = consumePlan(prompt.thread);
      if (plan === "once" && prompt.supportsAutoYes && prompt.mode) {
        send({ type: "autoYes", id: prompt.id, thread: prompt.thread, when: "immediate" });
        return reset();
      }
      syncAuto();
      if (active !== prompt) return;
      const duration = voiceWindowMs(prompt.windowMs);
      function expired() {
        if (active !== prompt) return;
        // The gateway owns the deadline. A speech error, No or Skip never
        // takes this path. Leave a disconnected ticket for manual review.
        if (!armed || document.hidden) return finish(prompt.id);
        expiry = window.setTimeout(() => finish(prompt.id), 5000);
      }
      function popup() {
        show({ prompt, name, until: performance.now() + duration, silent: true, review: plan === "remember" });
        send({ type: "displayed", id: prompt.id });
        expiry = window.setTimeout(expired, duration);
      }
      if (prompt.mode === "popup" || (plan === "remember" && prompt.options)) return popup();
      // Stop local lesson narration before the approval microphone can open.
      window.dispatchEvent(new Event("aw:voice-approval"));
      show({ prompt, name });
      try {
        const { askOnce, prepareVoice } = await import("./voiceSpeech");
        await prepareVoice(false, () => active !== prompt);
        if (active !== prompt) return;
        if (document.hidden) return finish(prompt.id);
        // Never read untrusted command output or the approval reason aloud.
        const spoken = /^[\w .-]{1,36}$/.test(name) ? name : prompt.thread.slice(-6);
        speech = askOnce(spoken, duration, until => {
          if (active !== prompt) return;
          show({ prompt, name, until });
          send({ type: "listening", id: prompt.id });
        }, (yes, error) => {
          if (active !== prompt) return;
          if (error) warn(error);
          finish(prompt.id, yes ? "yes" : undefined);
        }, expired);
      } catch (error) {
        if (active !== prompt) return;
        warn(String(error));
        if (prompt.options) popup();
        else finish(prompt.id);
      }
    }
    let connecting: AbortController | undefined;
    function disconnected(unauthorized: boolean) {
      clearWaiting();
      onManual(undefined);
      reset();
      for (const id of latest.current.automatic.keys()) setAutomatic(id);
      if (!document.hidden && !attempt) warn({
        message: "Approval alerts disconnected. Review requests in Codex until the gateway reconnects.",
        durationMs: 12_000,
      });
      if (!unauthorized && !document.hidden) retry = window.setTimeout(connect, Math.min(30000, 1500 * 2 ** Math.min(5, attempt++)));
    }
    async function connect() {
      if (disposed || document.hidden || socket || connecting) return;
      clearTimeout(retry);
      const request = connecting = new AbortController();
      let ws: WebSocket;
      try { ws = await openSocket(token, "/ws/voice", request.signal); }
      catch (error) {
        if (!request.signal.aborted) disconnected(error instanceof LoginError);
        return;
      } finally { if (connecting === request) connecting = undefined; }
      socket = ws;
      ws.onopen = () => { if (socket === ws) sync(); };
      ws.onmessage = event => {
        if (socket !== ws) return;
        let message: VoiceEvent;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.type === "ready") attempt = 0;
        if (message.type === "manual") onManual(message.threads);
        if (message.type === "queued") {
          waiting.set(message.prompt.id, message.prompt);
          setQueued([...waiting.values()]);
        }
        if (message.type === "prompt") begin(message.prompt);
        if (message.type === "promote") {
          const { id } = message;
          // A click and promotion can cross in flight. Wait for clear
          // instead of starting speech or an automatic action a second time.
          const prompt = waiting.get(id);
          if (!prompt || responding.has(id)) return;
          waiting.delete(id);
          setQueued([...waiting.values()]);
          begin(prompt);
        }
        if (message.type === "elapsed" && armed && active?.id === message.id && active.thread === message.thread) {
          autoYes(active, "timeout");
        }
        if (message.type === "clear") {
          const pending = waiting.get(message.id);
          if (pending) {
            if ([...waiting.values()].find(p => p.thread === pending.thread) === pending) consumePlan(pending.thread);
            responding.delete(message.id);
            waiting.delete(message.id);
            setQueued([...waiting.values()]);
          }
          if (active?.id === message.id) reset();
        }
      };
      ws.onclose = event => {
        if (socket !== ws) return;
        socket = undefined;
        disconnected(event.code === 1008);
      };
    }
    function closeSocket() {
      clearWaiting();
      onManual(undefined);
      clearTimeout(retry);
      connecting?.abort();
      connecting = undefined;
      socket?.close();
      socket = undefined;
    }
    function leave() {
      reset();
      closeSocket();
      for (const id of latest.current.automatic.keys()) setAutomatic(id);
    }
    function reportPresence() {
      send({ type: "presence", presence: presence() });
    }
    function visibility() {
      // Keep an in-flight ticket on its original socket so a manual decision
      // or timeout can still clear it while the microphone is off.
      if (document.hidden && !active) return closeSocket();
      if (!document.hidden) connect();
      reportPresence();
      speech?.visibilityChanged();
    }
    controls.current = { sync, syncAuto, toggle, choose(id, choice) {
      const prompt = active?.id === id ? active : waiting.get(id);
      if (prompt && !choice) latest.current.dismiss(prompt.thread);
      finish(id, choice);
    } };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("focus", reportPresence);
    window.addEventListener("blur", reportPresence);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", visibility);
    connect();
    return () => {
      disposed = true;
      controls.current = undefined;
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("focus", reportPresence);
      window.removeEventListener("blur", reportPresence);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", visibility);
      leave();
    };
  }, [token, warn, setAutomatic, onManual]);

  useLayoutEffect(() => {
    if (!prompts.length) return onTickets(undefined);
    const tickets = new Map<string, ApprovalTicket>();
    for (const prompt of prompts) {
      if (!tickets.has(prompt.thread)) {
        tickets.set(prompt.thread, { prompt, choose: choice => controls.current?.choose(prompt.id, choice) });
      }
    }
    onTickets(tickets);
  }, [prompts, onTickets]);
  useLayoutEffect(() => () => onTickets(undefined), [onTickets]);

  // Preserve native navigation even if another session joins the queue.
  const nativeInput = useRef(new WeakSet<VoicePrompt>());
  useLayoutEffect(() => {
    if (!prompts.length) return;
    const paneSelector = '.session-pane[data-active="true"][data-agent="codex"]';
    function keyDown(event: KeyboardEvent) {
      const target = event.target;
      if (!(target instanceof HTMLElement) || event.defaultPrevented || !event.isTrusted || document.hidden) return;
      const plainEnter = event.key === "Enter" && !event.isComposing && event.keyCode !== 229 &&
        !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
      let ticket: VoicePrompt | undefined;
      if (cardRef.current?.contains(target)) {
        if (target.closest("button, input, label")) {
          if (event.key === "Enter" && (!plainEnter || event.repeat)) event.preventDefault();
          return;
        }
        const id = target.closest<HTMLElement>("[data-ticket]")?.dataset.ticket;
        ticket = prompts.find(prompt => prompt.id === id);
      } else {
        const terminal = target.matches(".native-terminal-cli .xterm-helper-textarea");
        if (!terminal && (target !== document.body || !plainEnter)) return;
        const pane = terminal ? target.closest<HTMLElement>(paneSelector) : document.querySelector<HTMLElement>(paneSelector);
        if (!pane || pane.closest("[hidden]")) return;
        // Do not send a page shortcut to a queued row, which may even be
        // outside the visible list. Other terminals keep their native keys.
        const matching = prompts.find(prompt => prompt.thread === pane.dataset.sessionId);
        if (!matching || nativeInput.current.has(matching)) return;
        if (!plainEnter && !["Shift", "Control", "Alt", "Meta"].includes(event.key)) nativeInput.current.add(matching);
        if (matching !== head) return;
        ticket = matching;
      }
      if (!plainEnter || !ticket?.options || document.querySelector('dialog[open], [aria-modal="true"], .model-picker')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) controls.current?.choose(ticket.id, "once");
    }
    window.addEventListener("keydown", keyDown, true);
    return () => window.removeEventListener("keydown", keyDown, true);
  }, [prompts, head]);

  const count = prompts.length + reminders.length;
  if (!count) return null;
  const sessionName = (id: string) => sessions.find(s => s.backendId === "codex" && s.id === id)?.displayName || id.slice(-8);
  return <aside ref={cardRef} className="voice-popup" aria-label="Codex approvals">
    <header>
      <strong>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3 4 6v5q0 6 8 10 8-4 8-10V6Zm-4 9 3 3 5-6" />
        </svg>
        Codex approvals
      </strong>
      <span role="status">{count} pending</span>
    </header>
    <div className="approval-list">
      {prompts.map(prompt => {
        const active = prompt === head ? current : undefined;
        const name = active?.name || sessionName(prompt.thread);
        return <ApprovalRow key={prompt.id} prompt={prompt} name={name} until={active?.until}
          voice={!!active && !active.silent} review={active?.review} plan={automatic.get(prompt.thread)}
          choose={choice => controls.current?.choose(prompt.id, choice)}
          toggle={active && (mode => controls.current?.toggle(prompt, mode))} />;
      })}
      {reminders.map(({ id, sessionId }) => <section key={id} className="approval-request approval-reminder">
        <div><strong>{sessionName(sessionId)}</strong><small>Waiting for approval in Codex</small></div>
        <button className="compact-button" type="button" onClick={() => {
          if (openSessionTab(sessionId)) dismiss(sessionId);
          else warn("Could not open the session. Allow pop-ups for Workbench and try again.");
        }}>Open in new tab</button>
        <button className="compact-button secondary" type="button" onClick={() => dismiss(sessionId)}>Dismiss</button>
      </section>)}
    </div>
  </aside>;
}

function ApprovalRow({ prompt, name, until, voice, review, plan, choose, toggle }: {
  prompt: VoicePrompt; name: string; until?: number; voice: boolean; review?: boolean; plan?: ApprovalPlan;
  choose: (choice?: ApprovalChoice) => void; toggle?: (mode: AutoYes) => void;
}) {
  const [expanded, setExpanded] = useState(!prompt.options || !!review);
  const nameButton = useRef<HTMLButtonElement>(null);
  const preview = useMemo(() => prompt.command.trimStart().replace(/\r\n?|\n/g, " ↵ "), [prompt.command]);
  const autoHint = prompt.supportsAutoYes === undefined ? "Restart the Workbench gateway to enable Auto Yes."
    : prompt.supportsAutoYes ? "Approves this and future commands in this session, including possible file changes. Reload or turn off to stop."
    : "Manual approval required. Auto Yes is blocked for this command only.";
  useLayoutEffect(() => { if (review) setExpanded(true); }, [review]);
  return <section className="approval-request" tabIndex={-1} data-ticket={prompt.id} aria-label={name}>
    <div className="approval-summary">
      <button ref={nameButton} className="approval-name" type="button" aria-expanded={expanded} title={name + " · Command details"}
        onClick={() => setExpanded(!expanded)}>
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg>
        <span>{name}</span>
      </button>
      {prompt.supportsAutoYes === false && <span className="auto-yes-indicator manual">Manual</span>}
      {until && <VoiceCountdown until={until} />}
      <button className="secondary compact-button" type="button" title="Skip and leave the request in Codex"
        onClick={event => { if (event.detail <= 1) choose(); }}>Skip</button>
    </div>
    {expanded ? <pre dir="ltr">{prompt.command}</pre> :
      <button type="button" className="approval-preview" dir="ltr" title="Show full command"
        onClick={() => {
          // Keep Enter on the disclosure when the preview is replaced.
          nameButton.current?.focus({ preventScroll: true });
          setExpanded(true);
        }}>
        <span aria-hidden="true">$</span><code>{preview}</code>
      </button>}
    {voice && <div className="voice-state" role="status"><span>{until ? "Listening" : "Announcing…"}</span> · Say Yes to approve once</div>}
    {prompt.options && <ApprovalButtons options={prompt.options} choose={choose} review={review} />}
    {prompt.options && toggle && <div className="approval-auto" role="group" aria-label="Auto Yes for this session" title={autoHint}>
      <b>Auto Yes<span> · This session</span></b>
      {(["timeout", "immediate"] as const).map(mode => <label key={mode}>
        <input type="checkbox" disabled={!prompt.supportsAutoYes} checked={plan === mode}
          onChange={() => toggle(mode)} />
        {mode === "timeout" ? "After 3 min" : "Immediately"}
      </label>)}
    </div>}
    {expanded && <div className="approval-content">
      {prompt.cwd && <small>{prompt.cwd}</small>}
      {prompt.reason && <p>{prompt.reason}</p>}
      {prompt.options && toggle && <small>{autoHint}</small>}
    </div>}
  </section>;
}
