import { LoginError, openSocket } from "./gatewayAuth";
import React, { useLayoutEffect, useRef, useState } from "react";
import {
  approvalMode, voiceWindowMs, type ApprovalChoice, type AutoYes, type NativeCliSession, type VoiceAction,
  type VoiceEvent, type VoicePreferences, type VoicePrompt,
} from "@agent-workbench/protocol";
import { ApprovalButtons } from "./ApprovalControls";
import type { ApprovalPlan, ApprovalTicket } from "./VoiceApproval";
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

export default function VoiceListener({ onTicket, onManual, token, prefs, sessions, warn, automatic, setAutomatic }: {
  onTicket: (ticket?: ApprovalTicket) => void;
  onManual: (threads?: string[]) => void;
  token: string; prefs: VoicePreferences; sessions: NativeCliSession[]; warn: (message: string) => void;
  automatic: ReadonlyMap<string, ApprovalPlan>; setAutomatic: (id: string, mode?: ApprovalPlan) => void;
}) {
  const [current, show] = useState<{ prompt: VoicePrompt; name: string; until?: number; silent?: boolean; review?: boolean }>();
  const cardRef = useRef<HTMLElement>(null);
  const controls = useRef<{ sync: () => void; syncAuto: () => void; choose: (id: string, choice?: ApprovalChoice) => void;
    toggle: (prompt: VoicePrompt, mode: AutoYes) => void } | undefined>(undefined);
  const latest = useRef({ prefs, sessions, automatic });
  useLayoutEffect(() => { latest.current = { prefs, sessions, automatic }; }, [prefs, sessions, automatic]);
  useLayoutEffect(() => controls.current?.sync(), [prefs]);
  useLayoutEffect(() => controls.current?.syncAuto(), [automatic]);

  useLayoutEffect(() => {
    let disposed = false, socket: WebSocket | undefined, retry: number | undefined, attempt = 0;
    let active: VoicePrompt | undefined;
    let armed = false;
    let speech: ReturnType<typeof askOnce> | undefined;
    let expiry: number | undefined;
    function send(message: VoiceAction) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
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
      if (!active || active.id !== id) return;
      const allowed = !document.hidden && approvalMode(latest.current.prefs, active.thread) === (active.mode ?? "voice");
      if (!choice || !allowed) send({ type: "skip", id });
      else if (choice === "yes") send({ type: "yes", id });
      else send({ type: "choose", id, choice });
      reset();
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
      const modes = latest.current.prefs;
      if (active && approvalMode(modes, active.thread) !== (active.mode ?? "voice")) finish(active.id);
      // A gateway still running the old build must see silent alerts as off.
      const preferences = {
        all: modes.all === "voice",
        overrides: Object.fromEntries(Object.entries(modes.overrides).map(([id, mode]) => [id, mode === "voice"])),
      };
      send({ type: "subscribe", preferences, modes, watchManual: true });
    }
    async function begin(prompt: VoicePrompt) {
      if (active || document.hidden || approvalMode(latest.current.prefs, prompt.thread) !== (prompt.mode ?? "voice")) {
        send({ type: "skip", id: prompt.id });
        return;
      }
      const session = latest.current.sessions.find(s => s.backendId === "codex" && s.id === prompt.thread);
      const name = session?.displayName || prompt.thread.slice(-8);
      active = prompt;
      const plan = latest.current.automatic.get(prompt.thread);
      if (plan === "once" || plan === "remember") {
        // Consume the next request even when it is manual-only. A queued
        // request can arrive before React commits the new preferences.
        const remaining = new Map(latest.current.automatic);
        remaining.delete(prompt.thread);
        latest.current.automatic = remaining;
        setAutomatic(prompt.thread);
        if (plan === "once" && prompt.supportsAutoYes && prompt.mode) {
          send({ type: "autoYes", id: prompt.id, thread: prompt.thread, when: "immediate" });
          return reset();
        }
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
      onManual(undefined);
      reset();
      for (const id of latest.current.automatic.keys()) setAutomatic(id);
      if (!document.hidden && !attempt) warn("Approval alerts disconnected. Review requests in Codex until the gateway reconnects.");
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
        if (message.type === "prompt") begin(message.prompt);
        if (message.type === "elapsed" && armed && active?.id === message.id && active.thread === message.thread) {
          autoYes(active, "timeout");
        }
        if (message.type === "clear" && active?.id === message.id) reset();
      };
      ws.onclose = event => {
        if (socket !== ws) return;
        socket = undefined;
        disconnected(event.code === 1008);
      };
    }
    function closeSocket() {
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
    function visibility() {
      // Keep an in-flight ticket on its original socket so a manual decision
      // or timeout can still clear it while the microphone is off.
      if (document.hidden && !active) return closeSocket();
      if (!document.hidden) connect();
      speech?.visibilityChanged();
    }
    controls.current = { sync, syncAuto, toggle, choose: finish };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", visibility);
    connect();
    return () => {
      disposed = true;
      controls.current = undefined;
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", visibility);
      leave();
    };
  }, [token, warn, setAutomatic, onManual]);

  useLayoutEffect(() => {
    const prompt = current?.prompt;
    if (!prompt) return;
    onTicket({ prompt, choose: choice => controls.current?.choose(prompt.id, choice) });
    return () => onTicket(undefined);
  }, [current?.prompt, onTicket]);

  const ticket = current?.prompt;
  useLayoutEffect(() => {
    if (!ticket?.options) return;
    const { id, thread } = ticket;
    const paneSelector = '.session-pane[data-active="true"][data-agent="codex"]';
    // Leave focus in the terminal. After native navigation or typing, Enter
    // must follow Codex's own selection, which may have moved away from Yes.
    let nativeInput = false;
    function keyDown(event: KeyboardEvent) {
      const target = event.target;
      if (!(target instanceof HTMLElement) || event.defaultPrevented || !event.isTrusted || document.hidden) return;
      const inPopup = cardRef.current?.contains(target);
      const plainEnter = event.key === "Enter" && !event.isComposing && event.keyCode !== 229 &&
        !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
      // Focused buttons keep their standard activation (including Skip and
      // No). Hover alone never selects a persistent approval.
      if (inPopup) {
        if (target.closest("button, input, label")) {
          if (event.key === "Enter" && (!plainEnter || event.repeat)) event.preventDefault();
          return;
        }
      } else {
        const terminal = target.matches(".native-terminal-cli .xterm-helper-textarea");
        if (!terminal && (target !== document.body || !plainEnter)) return;
        const pane = terminal ? target.closest<HTMLElement>(paneSelector) : document.querySelector<HTMLElement>(paneSelector);
        if (!pane || pane.dataset.sessionId !== thread || pane.closest("[hidden]") || nativeInput) return;
        if (!plainEnter && !["Shift", "Control", "Alt", "Meta"].includes(event.key)) nativeInput = true;
      }
      if (!plainEnter || document.querySelector('dialog[open], [aria-modal="true"], .model-picker')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) controls.current?.choose(id, "once");
    }
    window.addEventListener("keydown", keyDown, true);
    return () => window.removeEventListener("keydown", keyDown, true);
  }, [ticket]);

  if (!current) return null;
  const { prompt, name, until, silent } = current;
  const title = silent ? "Codex approval" : "Voice Approval";
  const choose = (choice?: ApprovalChoice) => controls.current?.choose(prompt.id, choice);
  return <aside key={prompt.id} ref={cardRef} tabIndex={-1} className="voice-popup" aria-label={title}>
    <header>
      <strong>{title}</strong>
      <span className="voice-state">
        {!silent && <span role="status">{until ? "Listening" : "Announcing…"}</span>}
        {until && <VoiceCountdown until={until} />}
        <button className="secondary compact-button" type="button" title="Skip and leave the request in Codex" onClick={() => choose()}>Skip</button>
      </span>
    </header>
    <div className="approval-content">
      <b>{name}</b>
      {prompt.cwd && <small>{prompt.cwd}</small>}
      {prompt.reason && <p>{prompt.reason}</p>}
      <pre dir="ltr">{prompt.command}</pre>
    </div>
    {prompt.options && <ApprovalButtons options={prompt.options} choose={choose} review={current.review} />}
    {prompt.options && <div className="approval-auto" role="group" aria-label="Auto Yes for this session">
      <div>
        <b>Auto Yes · This session</b>
        {(["timeout", "immediate"] as const).map(mode => <label key={mode}>
          <input type="checkbox" disabled={!prompt.supportsAutoYes} checked={automatic.get(prompt.thread) === mode}
            onChange={() => controls.current?.toggle(prompt, mode)} />
          {mode === "timeout" ? "After 3 min" : "Immediately"}
        </label>)}
      </div>
      <small>{prompt.supportsAutoYes === undefined ? "Restart the Workbench gateway to enable Auto Yes."
        : prompt.supportsAutoYes ? "Approves this and future commands in this session, including possible file changes. Reload or turn off to stop."
        : "Manual approval required. Auto Yes is blocked for this command only."}</small>
    </div>}
    {!silent && <footer><span>Say <b>Yes</b> to approve once</span></footer>}
  </aside>;
}
