import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { questionPreview, type TerminalQuestionEntry } from "./terminalQuestions";

export function TerminalQuestionNavigator({ questions, open, loading, error, onToggle, onJump, actions, enabled = true, rememberFor }: {
  questions: TerminalQuestionEntry[];
  open: boolean;
  loading: boolean;
  error?: string;
  onToggle: (open: boolean) => void;
  onJump: (id: string) => boolean | Promise<boolean>;
  actions?: React.ReactNode;
  enabled?: boolean;
  rememberFor?: string;
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const restoreTop = useRef<number | undefined>(undefined);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const openedOnHover = useRef(false);
  const tooltipId = useId();
  const panelId = useId();
  const [selected, setSelected] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [jumping, setJumping] = useState<string>();
  const jumpVersion = useRef(0);
  const [tooltip, setTooltip] = useState<{ question: TerminalQuestionEntry; top: number; right: number; width: number }>();

  // Only an explicitly opened navigator survives a desktop reload. A hover
  // preview must not start background question reads when the page returns.
  const key = rememberFor && "aw.questions.view." + rememberFor;
  useEffect(() => {
    if (!key) return;
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) return;
      sessionStorage.removeItem(key);
      if ((performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming)?.type !== "reload") return;
      const saved = JSON.parse(raw);
      if (!Number.isFinite(saved?.top)) return;
      restoreTop.current = saved.top;
      if (typeof saved.selected === "string") setSelected(saved.selected);
      onToggle(true);
    } catch { /* Tab storage is optional. */ }
  }, [key, onToggle]);
  useLayoutEffect(() => {
    if (!open) restoreTop.current = undefined;
    if (list.current && questions.length && restoreTop.current !== undefined) {
      list.current.scrollTop = restoreTop.current;
      restoreTop.current = undefined;
    }
  }, [open, questions.length]);
  useEffect(() => {
    if (!key || !open) return;
    const persist = (event: PageTransitionEvent) => {
      if (event.persisted || openedOnHover.current || closeTimer.current !== undefined || !list.current?.clientHeight) return;
      const top = restoreTop.current ?? list.current.scrollTop;
      try { sessionStorage.setItem(key, JSON.stringify({ top, selected })); }
      catch { /* Keep normal mouse and keyboard behavior. */ }
    };
    window.addEventListener("pagehide", persist);
    return () => window.removeEventListener("pagehide", persist);
  }, [key, open, selected]);

  function keepOpen(): void {
    if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }
  function leaveNavigator(event: React.PointerEvent): void {
    if (!open || event.pointerType !== "mouse") return;
    const next = event.relatedTarget;
    if (next instanceof Node && (containerRef.current?.contains(next) || tooltipRef.current?.contains(next))) return;
    keepOpen();
    // Allow crossing the small gaps between the button, list and full question.
    closeTimer.current = window.setTimeout(() => onToggle(false), 160);
  }

  function keepTooltip(): void {
    if (hideTimer.current !== undefined) window.clearTimeout(hideTimer.current);
  }
  function hideTooltip(): void {
    keepTooltip();
    hideTimer.current = window.setTimeout(() => setTooltip(undefined), 120);
  }
  function showTooltip(question: TerminalQuestionEntry, element: HTMLElement): void {
    keepTooltip();
    const rect = element.getBoundingClientRect();
    const width = Math.min(460, Math.max(200, rect.left - 28));
    const right = Math.min(window.innerWidth - width - 12, window.innerWidth - rect.left + 12);
    setTooltip({ question, width, right, top: Math.max(12, Math.min(rect.top, window.innerHeight - 372)) });
  }

  useEffect(() => {
    if (!open) { keepOpen(); openedOnHover.current = false; setTooltip(undefined); return; }
    const outside = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node) && !tooltipRef.current?.contains(event.target as Node)) onToggle(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, onToggle]);
  useEffect(() => () => {
    if (hideTimer.current !== undefined) window.clearTimeout(hideTimer.current);
    if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
  }, []);

  return (
    <div className="terminal-question-navigator" ref={containerRef} onPointerLeave={leaveNavigator} onKeyDown={(event) => {
      if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); onToggle(false); }
    }}>
      <div className="terminal-question-actions">
        {actions}
        {enabled ? <button aria-label="Question navigator" aria-controls={panelId} aria-expanded={open} className="terminal-question-toggle"
          onPointerEnter={(event) => {
            if (event.pointerType !== "mouse") return;
            keepOpen();
            if (!open) { openedOnHover.current = true; onToggle(true); }
          }} onClick={(event) => {
            keepOpen();
            // The first mouse click after hover must not immediately close it.
            const openingClick = openedOnHover.current && event.detail > 0;
            openedOnHover.current = false;
            onToggle(openingClick || !open);
          }} title="Questions" type="button">☷</button> : null}
      </div>
      {open ? <section aria-label="Questions" className="terminal-question-panel" id={panelId} onPointerEnter={keepOpen}>
        <header><strong>Questions</strong><small>{questions.length}</small><button aria-label="Close question navigator" onClick={() => onToggle(false)} type="button">×</button></header>
        {notice ? <p className="terminal-question-notice" role="status">{notice}</p> : null}
        {jumping ? <p className="terminal-question-notice" role="status">Locating question…</p> : null}
        {error ? <p className="terminal-question-notice" role="alert">{error}</p> : null}
        <div ref={list} className="terminal-question-list" onScroll={() => setTooltip(undefined)}>
          {questions.map((question, index) => <button aria-current={selected === question.id ? "location" : undefined}
            aria-describedby={tooltip?.question.id === question.id ? tooltipId : undefined} className={`terminal-question-row ${question.available ? "" : "unavailable"}`}
            disabled={jumping === question.id} key={question.id} onMouseEnter={(event) => showTooltip(question, event.currentTarget)} onMouseLeave={hideTooltip}
            onFocus={(event) => showTooltip(question, event.currentTarget)} onBlur={hideTooltip}
            onClick={async () => {
              openedOnHover.current = false;
              const version = ++jumpVersion.current;
              setJumping(question.id);
              setNotice(undefined);
              setTooltip(undefined);
              try {
                const found = await onJump(question.id);
                if (version !== jumpVersion.current) return;
                if (found) setSelected(question.id);
                else setNotice("This question is not in the loaded terminal history. Open the native transcript viewer or try again.");
              } finally { if (version === jumpVersion.current) setJumping(undefined); }
            }} type="button">
            <small>{String(index + 1).padStart(2, "0")}</small><span>{questionPreview(question.text)}</span>
          </button>)}
          {!questions.length ? <p className="terminal-question-empty">{loading ? "Loading questions…" : "No sent questions yet."}</p> : null}
        </div>
      </section> : null}
      {open && tooltip ? createPortal(<div className="terminal-question-tooltip" id={tooltipId} onMouseEnter={keepTooltip} onMouseLeave={hideTooltip}
        onPointerEnter={keepOpen} onPointerLeave={leaveNavigator}
        ref={tooltipRef} role="tooltip" style={{ top: tooltip.top, right: tooltip.right, width: tooltip.width }}>
        <strong>Full question</strong><div>{tooltip.question.text}</div>
        {!tooltip.question.available ? <small>Not currently located in the terminal history.</small> : null}
      </div>, document.body) : null}
    </div>
  );
}
