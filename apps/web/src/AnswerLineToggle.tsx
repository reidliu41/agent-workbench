import React, { useEffect, useRef, useState } from "react";
import type { Task } from "@agent-workbench/protocol";
import type { Terminal } from "@xterm/xterm";
import { useSessionWorking } from "./SessionActivity";
import type { TrailEffect } from "./terminalReadingGuide";

const changes = new EventTarget();
interface Props {
  task: Task;
  terminal: React.RefObject<Terminal | undefined>;
  token: string;
  visible: boolean;
}

function AnswerLines({ task, terminal, token, report }: Props & { report: (text: string) => void }) {
  const working = useSessionWorking({ backendId: task.backendId, id: task.agentSessionId ?? task.id, taskId: task.id });
  const refresh = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    let closed = false;
    let detach: (() => void) | undefined;
    void import("./terminalLineNumbers").then(({ attachLineNumbers }) => {
      if (closed || !terminal.current) return;
      const lines = attachLineNumbers(terminal.current, task.id, token, report);
      refresh.current = lines.refresh;
      detach = lines.dispose;
    }).catch(() => { if (!closed) report("Could not load line numbers."); });
    return () => { closed = true; refresh.current = undefined; detach?.(); };
  }, [task.id, task.agentSessionId, terminal, token, report]);
  // Use the existing activity feed. No polling or key interception.
  useEffect(() => { if (!working) refresh.current?.(); }, [working]);
  return null;
}

function useReadingPreference(setting: string) {
  const [value, setValue] = useState(() => {
    try { return localStorage.getItem(setting); } catch { return null; }
  });
  useEffect(() => {
    const sync = (event: Event) => setValue((event as CustomEvent<string>).detail);
    const fromTab = (event: StorageEvent) => {
      if (event.key === setting || event.key === null) setValue(event.newValue);
    };
    changes.addEventListener(setting, sync);
    window.addEventListener("storage", fromTab);
    return () => {
      changes.removeEventListener(setting, sync);
      window.removeEventListener("storage", fromTab);
    };
  }, [setting]);
  return [value, (next: string) => {
    changes.dispatchEvent(new CustomEvent(setting, { detail: next }));
    try { localStorage.setItem(setting, next); } catch { /* Open panes still work. */ }
  }] as const;
}

function useReadingToggle(key: string) {
  const [value, save] = useReadingPreference(key);
  return [value === "true", () => save(String(value !== "true"))] as const;
}

export function AnswerLineToggle(props: Props) {
  const [enabled, toggle] = useReadingToggle("agent-workbench.answer-line-numbers");
  const [notice, setNotice] = useState("");
  return <>
    <button className="terminal-question-toggle answer-line-toggle" type="button" aria-label="Answer line numbers"
      aria-pressed={enabled} title={enabled ? "Hide answer line numbers" + (notice ? " · " + notice : "") : "Show answer line numbers"}
      onMouseDown={event => event.preventDefault()} onClick={toggle}>
      <svg aria-hidden="true" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <path d="M7 3 5 15m8-12-2 12M3.5 7h12m-13 4h12" />
      </svg>
    </button>
    {enabled && props.visible && <AnswerLines {...props} report={setNotice} />}
  </>;
}

type GuideProps = Pick<Props, "task" | "visible"> & { surface: React.RefObject<HTMLDivElement | null> };
const trailEffects: TrailEffect[] = ["Pen", "Glow", "Dots"];
const colors = [
  ["Lime", "#d7ff7a"], ["Mint", "#61efc1"], ["Sky", "#79c5ff"],
  ["Lilac", "#c7a5ff"], ["Coral", "#ff9187"], ["Gold", "#ffcd69"],
] as const;

const minFade = 0.1, maxFade = 5, defaultFade = 1;

const TrailFade = React.lazy(() => import("./TrailFade"));

function ReadingGuide({ task, surface, color, effect, seconds }: GuideProps & { color: string; effect: TrailEffect; seconds: number }) {
  const working = useSessionWorking({ backendId: task.backendId, id: task.agentSessionId ?? task.id, taskId: task.id });
  useEffect(() => {
    if (working || !surface.current) return;
    let closed = false;
    let detach: (() => void) | undefined;
    void import("./terminalReadingGuide").then(({ attachReadingGuide }) => {
      if (!closed && surface.current) detach = attachReadingGuide(surface.current, color, effect, Math.round(seconds * 1000));
    }).catch(() => { if (!closed) console.warn("Could not load the mouse trail."); });
    return () => { closed = true; detach?.(); };
  }, [surface, task.id, working, color, effect, seconds]);
  return null;
}

export function ReadingGuideToggle(props: GuideProps) {
  const [enabled, toggle] = useReadingToggle("agent-workbench.reading-guide");
  const [colorName, setColor] = useReadingPreference("agent-workbench.trail-color");
  const [style, setStyle] = useReadingPreference("agent-workbench.trail-effect");
  const [fade, saveFade] = useReadingPreference("agent-workbench.trail-fade-seconds");
  const saved = Number(fade);
  const seconds = saved >= minFade && saved <= maxFade ? Math.round(saved * 10) / 10 : defaultFade;
  const color = (colors.find(([name]) => name === colorName) ?? colors[0])[1];
  const effect = trailEffects.find(name => name === style) ?? "Pen";
  const [open, setOpen] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLButtonElement>(null);
  const panelId = React.useId();
  useEffect(() => {
    if (!open) return;
    if (!props.visible) { setOpen(false); return; }
    function outside(event: Event) {
      if (!group.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      if (group.current?.contains(document.activeElement)) arrow.current?.focus();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open, props.visible]);
  return <>
    <div className="trail-controls" ref={group} onMouseDown={event => event.preventDefault()}>
      <button className="terminal-question-toggle reading-guide-toggle" type="button" aria-label="Mouse trail"
        aria-pressed={enabled} title={enabled ? "Hide mouse trail" : "Show mouse trail while the agent is idle"}
        onClick={() => { setOpen(false); toggle(); }}>
        <svg aria-hidden="true" viewBox="0 0 18 18" fill="none" stroke={enabled ? color : "currentColor"} strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5">
          <path d="M2 15c.5-5 7 1 6-4S3 8 4 10c.8 1.5 3.2.3 5.5-3" />
          <path d="m9 2 7 3-3 1-1 3z" fill={enabled ? color : "none"} />
        </svg>
      </button>
      <button className="terminal-question-toggle trail-options" ref={arrow} type="button" title="Mouse trail settings"
        aria-label="Mouse trail settings" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen(value => !value)}>
        <svg aria-hidden="true" width="8" height="6" viewBox="0 0 8 6"><path fill="currentColor" d="M0 1h8L4 6z" /></svg>
      </button>
      {open && <div className="trail-settings" role="group" aria-label="Mouse trail settings" id={panelId}>
        <strong>Color</strong>
        <div className="trail-colors">
          {colors.map(([name, hex]) => <button key={name} type="button" title={name} aria-label={name} aria-pressed={color === hex}
            style={{color:hex}} onClick={() => setColor(name)}>
            <span>{color === hex && <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="m3 8 3 3 7-7" /></svg>}</span>
          </button>)}
        </div>
        <strong>Effect</strong>
        {trailEffects.map(name => <button key={name} type="button" className="trail-effect" aria-pressed={effect === name} onClick={() => setStyle(name)}>
          <svg aria-hidden="true" width="64" height="18" viewBox="0 0 64 18" fill="none" stroke={color} strokeLinecap="round">
            <path d="M4 13C19 13 15 3 32 9S49 15 59 4" strokeWidth={name === "Dots" ? 3.5 : 2.5} strokeDasharray={name === "Dots" ? ".1 6" : undefined}
              style={name === "Glow" ? {filter:"drop-shadow(0 0 3px " + color + ")"} : undefined} />
          </svg>
          {name}{effect === name && <span aria-hidden="true">✓</span>}
        </button>)}
        <React.Suspense fallback={null}>
          <TrailFade seconds={seconds} save={saveFade} min={minFade} max={maxFade} initial={defaultFade} />
        </React.Suspense>
      </div>}
    </div>
    {enabled && props.visible && <ReadingGuide {...props} color={color} effect={effect} seconds={seconds} />}
  </>;
}
