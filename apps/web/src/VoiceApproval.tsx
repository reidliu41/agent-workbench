import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { VOICE_WINDOW_MS, approvalMode, parseVoicePreferences, voiceWindowMs, type ApprovalChoice, type ApprovalMode, type AutoYes, type NativeCliSession, type VoicePreferences, type VoicePrompt } from "@agent-workbench/protocol";
import type { GatewayFeatures } from "./useGatewayFeatures";
import "./voiceApproval.css";

const Listener = React.lazy(() => import("./VoiceListener"));
const key = "agent-workbench.approvals.codex.v2";
const off: VoicePreferences = { all: "off", overrides: {} };
const enabled = (prefs: VoicePreferences) => prefs.all !== "off" || Object.values(prefs.overrides).some(mode => mode !== "off");
const hasVoice = (prefs: VoicePreferences) => prefs.all === "voice" || Object.values(prefs.overrides).includes("voice");
function read(): VoicePreferences {
  try {
    const saved = localStorage.getItem(key) ?? localStorage.getItem("agent-workbench.voice.codex.v1");
    const prefs = saved && parseVoicePreferences(JSON.parse(saved), "popup");
    if (prefs) return prefs;
  } catch { /* Invalid or unavailable browser storage must not enable the mic. */ }
  return { all: "popup", overrides: {} };
}

type AlertMode = Exclude<ApprovalMode, "off">;
const modes = ["popup", "voice"] as const;
const labels = { popup: "Popup only", voice: "Voice Approval" };
export type ApprovalPlan = AutoYes | "once" | "remember";
export type ApprovalWarning = string | { message: string; durationMs: number };
export interface ApprovalTicket {
  prompt: VoicePrompt;
  choose: (choice?: ApprovalChoice) => void;
}
interface Controls {
  prefs: VoicePreferences;
  automatic: ReadonlyMap<string, ApprovalPlan>;
  setAutomatic: (id: string, mode?: ApprovalPlan) => void;
  busy: boolean;
  toggle: (mode: AlertMode, id?: string) => void;
  stop: () => void;
}

const ManualThreads = createContext<ReadonlySet<string>>(new Set());
const LiveApproval = createContext<ReadonlyMap<string, ApprovalTicket> | undefined>(undefined);
export const useApprovalThreads = () => useContext(LiveApproval);
const Voice = createContext<Controls | undefined>(undefined);

export function useSessionApprovals(thread: string) {
  const voice = useContext(Voice);
  const live = useContext(LiveApproval)?.get(thread);
  const waiting = useContext(ManualThreads).has(thread);
  return { voice, waiting, live };
}

export function VoiceProvider({ token, sessions, children, openSessionTab }: {
  token: string; sessions: NativeCliSession[]; children: React.ReactNode; openSessionTab: (sessionId: string) => boolean;
}) {
  const [tickets, setTickets] = useState<ReadonlyMap<string, ApprovalTicket>>();
  const [manual, setManual] = useState<string[]>();
  // Older gateways only report the foreground request.
  const ticket = tickets?.values().next().value;
  const blocked = ticket && !ticket.prompt.supportsAutoYes && !manual?.includes(ticket.prompt.thread)
    ? ticket.prompt.thread : undefined;
  const manualThreads = useMemo(() => {
    const threads = new Set(manual);
    if (blocked) threads.add(blocked);
    return threads;
  }, [manual, blocked]);
  const [prefs, setPrefs] = useState(read);
  // Automatic approvals have no global default and never enter browser storage.
  const [automatic, update] = useState(new Map<string, ApprovalPlan>());
  const setAutomatic = useCallback((id: string, mode?: ApprovalPlan) => {
    update(previous => {
      if (previous.get(id) === mode) return previous;
      const next = new Map(previous);
      if (mode) next.set(id, mode);
      else next.delete(id);
      return next;
    });
  }, []);
  const apply = useCallback((next: VoicePreferences) => {
    update(previous => previous.size
      ? new Map([...previous].filter(([id]) => approvalMode(next, id) !== "off")) : previous);
    setPrefs(next);
  }, []);
  const [issue, setIssue] = useState<ApprovalWarning>("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== key && event.key !== null) return;
      revision.current++;
      setBusy(false);
      setIssue("");
      apply(read());
    };
    window.addEventListener("storage", sync);
    return () => { revision.current++; window.removeEventListener("storage", sync); };
  }, [apply]);

  const save = useCallback((next: VoicePreferences) => {
    revision.current++;
    setBusy(false);
    setIssue("");
    try { localStorage.setItem(key, JSON.stringify(next)); }
    catch { setIssue("Settings could not be saved. Approval alerts are off in this tab."); apply(off); return; }
    apply(next);
  }, [apply]);

  const toggle = useCallback(async (mode: AlertMode, id?: string) => {
    const next = { all: prefs.all, overrides: { ...prefs.overrides } };
    const current = id ? approvalMode(prefs, id) : prefs.all;
    const target = current === mode ? "off" : mode;
    if (id) {
      if (target === prefs.all) delete next.overrides[id];
      else next.overrides[id] = target;
    } else next.all = target;
    if (!hasVoice(prefs) && hasVoice(next)) {
      const request = ++revision.current;
      setBusy(true);
      try {
        const { prepareVoice } = await import("./voiceSpeech");
        if (request !== revision.current) return;
        await prepareVoice(true, () => request !== revision.current);
      } catch (error) {
        if (request === revision.current) {
          setIssue(error instanceof Error ? error.message : "Check on-device speech and microphone access.");
          setBusy(false);
        }
        return;
      }
      if (request !== revision.current) return;
    }
    save(next);
  }, [prefs, save]);

  useEffect(() => {
    if (!issue) return;
    const timer = setTimeout(() => setIssue(""), typeof issue === "string" ? 9_000 : issue.durationMs);
    return () => clearTimeout(timer);
  }, [issue]);

  const controls = useMemo(() => ({ prefs, busy, toggle, automatic, setAutomatic, stop: () => save(off) }),
    [prefs, busy, toggle, save, automatic, setAutomatic]);
  return <Voice.Provider value={controls}>
    <LiveApproval.Provider value={tickets}>
      <ManualThreads.Provider value={manualThreads}>
        {children}
      </ManualThreads.Provider>
    </LiveApproval.Provider>
    {enabled(prefs) && <React.Suspense fallback={null}>
      <Listener onTickets={setTickets} onManual={setManual} prefs={prefs} token={token} sessions={sessions} warn={setIssue}
        openSessionTab={openSessionTab} automatic={automatic} setAutomatic={setAutomatic} />
    </React.Suspense>}
    {(issue || busy) && <div role="status" className="voice-toast">
      <span>{(typeof issue === "string" ? issue : issue.message) || "Checking local English speech and microphone access…"}</span>
      <button type="button" className="secondary compact-button" onClick={() => { revision.current++; setBusy(false); setIssue(""); }}>{busy ? "Cancel" : "Dismiss"}</button>
    </div>}
  </Voice.Provider>;
}

function Mic() {
  return <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
    <rect x="9" y="2" width="6" height="13" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6" />
  </svg>;
}

function PopupIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
    <rect x="2.5" y="4" width="19" height="16" rx="3" /><path d="M3 9h18m-7 7h4" />
  </svg>;
}

export const planLabels = {
  once: "Approve the next request once if eligible",
  remember: "Review the next command rule before saving it",
  timeout: "Auto Yes after 3 minutes",
  immediate: "Auto Yes immediately",
};

export function VoiceIndicator({ session, working }: { session: NativeCliSession; working: boolean }) {
  const voice = useContext(Voice);
  const manual = useContext(ManualThreads).has(session.id);
  if (!supportsVoice(session) || !voice) return null;
  const mode = voice.automatic.get(session.id);
  return <>
    {manual ? <span className="auto-yes-indicator manual" title="Manual approval required. Auto Yes cannot approve this command.">Manual</span>
      : mode && (working || mode === "once" || mode === "remember") && <span className="auto-yes-indicator" title={planLabels[mode]}>
        {mode === "once" ? "Yes once" : mode === "remember" ? "Review rule" : "Auto Yes"}
      </span>}
    {approvalMode(voice.prefs, session.id) === "voice" &&
      <span className="voice-mic" title="Voice Approval enabled" aria-label="Voice Approval enabled" role="img"><Mic /></span>}
  </>;
}

function supportsVoice(session: NativeCliSession) {
  return session.backendId === "codex" && (session.customization?.launch?.network ?? "auto") === "auto";
}

export function ApprovalModes({ thread, supported = true, close }: { thread: string; supported?: boolean; close?: () => void }) {
  const voice = useContext(Voice);
  if (!voice) return null;
  const current = supported ? approvalMode(voice.prefs, thread) : "off";
  return <>{modes.map(mode => <button key={mode} type="button" role={close ? "menuitemcheckbox" : "switch"} aria-checked={current === mode}
    disabled={voice.busy || !supported}
    title={!supported ? "Approval alerts require Codex Auto with a shared daemon." : mode === "popup"
      ? "Show command approvals without speech or a microphone." : "A nearby Yes can approve the current command once. Requires local English speech."}
    onClick={() => { voice.toggle(mode, thread); close?.(); }}>
    {mode === "popup" ? <PopupIcon /> : <Mic />}{labels[mode]}<span className="voice-track" />
  </button>)}
  </>;
}

export function VoiceMenuItem({ session, close }: { session: NativeCliSession; close: () => void }) {
  const voice = useContext(Voice);
  if (!voice || session.backendId !== "codex") return null;
  return <>
    <ApprovalModes thread={session.id} supported={supportsVoice(session)} close={close} />
    {voice.automatic.has(session.id) && <button type="button" role="menuitem"
      onClick={() => { voice.setAutomatic(session.id); close(); }}>
      <PopupIcon />{voice.automatic.get(session.id) === "remember" ? "Cancel rule review" : "Turn off Auto Yes"}
    </button>}
  </>;
}

function durationLabel(ms: number) {
  return ms % 60_000 === 0 ? `${ms / 60_000} minutes` : `${ms / 1000} seconds`;
}

export function VoiceSettings({ features }: { features: GatewayFeatures }) {
  const voice = useContext(Voice);
  if (!voice) return null;
  const count = Object.keys(voice.prefs.overrides).length;
  const duration = features.voiceApproval === 1 ? voiceWindowMs(features.voiceWindowMs) : VOICE_WINDOW_MS;
  return <section className="settings-section voice-settings">
    <header>
      <h3><PopupIcon />Codex approvals</h3>
      <div className="voice-modes">{modes.map(mode => <button key={mode} className="secondary compact-button" type="button" disabled={voice.busy} role="switch"
        aria-label={labels[mode] + " for all Codex sessions"} aria-checked={voice.prefs.all === mode} onClick={() => voice.toggle(mode)}>
        {mode === "popup" ? <PopupIcon /> : <Mic />}{labels[mode]}<span className="voice-track" />
      </button>)}</div>
    </header>
    <p>Show command requests for up to {durationLabel(duration)} in all Codex Auto sessions using the shared daemon. Change individual sessions in their ••• menu.</p>
    {features.voiceApproval === 1 && features.approvalChoices !== 1 && <p>Restart the gateway when your sessions are safe to interrupt to enable popup approvals.</p>}
    <small>Popup only is silent and needs no microphone. Voice Approval listens locally after announcing the session. A nearby “Yes” immediately approves once. Voice requires HTTPS or localhost and may download an English language pack.</small>
    {enabled(voice.prefs) && <div>
      <small>{count ? `${count} session override${count > 1 ? "s" : ""} · ` : ""}Saved in this browser</small>
      <button type="button" className="secondary compact-button" onClick={voice.stop}>Turn off all</button>
    </div>}
  </section>;
}
