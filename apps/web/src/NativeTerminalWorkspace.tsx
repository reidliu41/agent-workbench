import React, { useEffect, useRef, useState } from "react";
import type { SessionQuestionListResponse, Task } from "@agent-workbench/protocol";
import { ProjectShellPanel } from "./ProjectShellPanel";
import { PromptLibrary } from "./PromptLibrary";
import { SessionSummary } from "./SessionSummary";
import { TerminalQuestionNavigator } from "./TerminalQuestionNavigator";
import { TerminalClipboardNotice } from "./TerminalClipboardNotice";
import { useTerminalSession } from "./useTerminalSession";

const shellWidthKey = "agent-workbench.project-terminal-width";
const terminalZoomKey = "agent-workbench.terminal-zoom";

export default function NativeTerminalWorkspace({ task, token, onSaveSummary, onTaskUpdated }: {
  task: Task;
  token: string;
  onSaveSummary: (summary: string) => Promise<Task>;
  onTaskUpdated: (task: Task) => void;
}): React.JSX.Element {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const [zoom, setZoom] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(terminalZoomKey));
      return Number.isFinite(saved) && saved >= 80 && saved <= 200 ? Math.round(saved / 10) * 10 : 120;
    } catch { return 120; }
  });
  const [shellOpen, setShellOpen] = useState(false);
  const [workspaceWidth, setWorkspaceWidth] = useState(1000);
  const [shellWidth, setShellWidth] = useState(() => {
    const saved = Number(window.localStorage.getItem(shellWidthKey));
    return Number.isFinite(saved) && saved >= 160 ? Math.min(saved, 1200) : 400;
  });
  const [dragging, setDragging] = useState(false);
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const [questionsLoading, setQuestionsLoading] = useState(false);
  const [questionsError, setQuestionsError] = useState<string>();
  const { containerRef, connectionRef, status, error, isAtBottom, questionEntries, clipboardState } = useTerminalSession({ task, token, channel: "terminal", fontSize: 13 * zoom / 100, onTaskUpdated });
  const maxShellWidth = Math.max(160, workspaceWidth - Math.min(320, workspaceWidth * 0.4) - 12);
  const visibleShellWidth = Math.min(shellWidth, maxShellWidth);

  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const observer = new ResizeObserver(() => setWorkspaceWidth(workspace.clientWidth));
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    window.localStorage.setItem(shellWidthKey, String(shellWidth));
  }, [shellWidth]);

  useEffect(() => {
    try { window.localStorage.setItem(terminalZoomKey, String(zoom)); } catch { /* Keep the current zoom if browser storage is unavailable. */ }
  }, [zoom]);

  useEffect(() => {
    if (!questionsOpen || !["codex", "claude"].includes(task.backendId)) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh(): Promise<void> {
      setQuestionsLoading(true);
      try {
        const response = await fetch(`/api/sessions/${task.id}/questions?token=${encodeURIComponent(token)}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Could not load questions. Please try again.");
        const result = await response.json() as SessionQuestionListResponse;
        if (!controller.signal.aborted) {
          connectionRef.current?.updateQuestions(result.questions);
          setQuestionsError(undefined);
        }
      } catch (failure) {
        if (!controller.signal.aborted) setQuestionsError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        if (!controller.signal.aborted) {
          setQuestionsLoading(false);
          timer = window.setTimeout(() => void refresh(), 4000);
        }
      }
    }
    void refresh();
    return () => { controller.abort(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [questionsOpen, task.id, task.backendId, token]);

  function resizeShell(clientX: number): void {
    const bounds = workspaceRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const width = bounds.right - clientX;
    setShellOpen(width >= 64);
    if (width >= 64) setShellWidth(Math.max(160, Math.min(width, maxShellWidth)));
  }

  function finishResize(event: React.PointerEvent<HTMLDivElement>): void {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return (
    <div className={`native-terminal-workspace resizable-terminal-workspace ${dragging ? "resizing" : ""}`}
      ref={workspaceRef} style={{ gridTemplateColumns: `minmax(0, 1fr) 12px ${shellOpen ? visibleShellWidth : 0}px` }}>
      <section className="native-session-output">
        <header className="native-session-heading">
          <div>
            <h2>{task.title}</h2>
            <small title={task.worktreePath}>{task.worktreePath}</small>
            {task.agentSessionId ? <code>{task.agentSessionId}</code> : null}
          </div>
        </header>
        <SessionSummary onSave={onSaveSummary} task={task} />
        <nav className="session-tabs native-session-controls" aria-label="Session tabs">
          <button aria-current="page" className="selected" onClick={() => connectionRef.current?.focus()} type="button">Agent CLI</button>
          <div className="native-agent-controls">
            <PromptLibrary token={token} canInsert={status === "running"} onInsert={(content) => {
              if (!connectionRef.current) throw new Error("The terminal is not connected yet.");
              connectionRef.current.insertPrompt(content);
            }} />
            <span className={`terminal-status ${status}`}>{status}</span>
            <button className="secondary compact-button" onClick={() => connectionRef.current?.reconnect()} type="button">{status === "exited" ? "Resume" : "Reconnect"}</button>
            <button className="danger compact-button" disabled={status !== "running"} onClick={() => connectionRef.current?.stop()} type="button">Stop</button>
            <button aria-label="Toggle shell" aria-expanded={shellOpen} className="secondary compact-button" onClick={() => setShellOpen((open) => !open)} type="button">Shell</button>
          </div>
        </nav>
        {error ? <div className="error" role="alert">{error}</div> : null}
        <div aria-label="Session terminal output" className="native-terminal-output">
          <div className="native-terminal-surface" ref={containerRef} />
          <TerminalClipboardNotice state={clipboardState} onCopy={() => connectionRef.current?.copyClipboard()} onDismiss={() => connectionRef.current?.dismissClipboard()} />
          <TerminalQuestionNavigator enabled={["codex", "claude"].includes(task.backendId)} error={questionsError} loading={questionsLoading}
            onJump={(id) => connectionRef.current?.jumpToQuestion(id) ?? false} onToggle={setQuestionsOpen} open={questionsOpen} questions={questionEntries}
            actions={<div aria-label="Terminal zoom" className="terminal-zoom-controls">
              <button aria-label="Zoom out" disabled={zoom <= 80} onClick={() => setZoom((current) => Math.max(80, current - 10))} title="Zoom out" type="button">−</button>
              <output aria-label="Terminal zoom percentage" aria-live="polite">{zoom}%</output>
              <button aria-label="Zoom in" disabled={zoom >= 200} onClick={() => setZoom((current) => Math.min(200, current + 10))} title="Zoom in" type="button">+</button>
            </div>} />
          {!isAtBottom ? <button aria-label="Back to bottom" className="native-terminal-scroll-bottom" onClick={() => connectionRef.current?.scrollToBottom()} type="button">↓ Back to bottom <kbd>Esc</kbd></button> : null}
        </div>
      </section>
      <div aria-label="Resize shell" aria-orientation="vertical" aria-valuemin={0} aria-valuemax={Math.round(maxShellWidth)}
        aria-valuenow={shellOpen ? Math.round(visibleShellWidth) : 0} className="native-terminal-divider" role="separator" tabIndex={0}
        onDoubleClick={(event) => { if (event.target === event.currentTarget) setShellOpen((open) => !open); }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            const next = (shellOpen ? visibleShellWidth : 0) + (event.key === "ArrowLeft" ? 32 : -32);
            setShellOpen(next >= 160 || !shellOpen && event.key === "ArrowLeft");
            setShellWidth(Math.min(maxShellWidth, Math.max(160, next)));
          } else if (event.key === "Home") { event.preventDefault(); setShellOpen(false); }
          else if (event.key === "Enter") { event.preventDefault(); setShellOpen((open) => !open); }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.target !== event.currentTarget) return;
          event.preventDefault();
          draggingRef.current = true;
          setDragging(true);
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => { if (draggingRef.current) resizeShell(event.clientX); }}
        onPointerUp={finishResize} onPointerCancel={finishResize}
        onLostPointerCapture={() => { draggingRef.current = false; setDragging(false); }}>
        <button aria-label={shellOpen ? "Collapse shell" : "Expand shell"} aria-expanded={shellOpen}
          onClick={() => setShellOpen((open) => !open)} title={shellOpen ? "Collapse shell" : "Expand shell"} type="button">{shellOpen ? "›" : "‹"}</button>
      </div>
      {shellOpen ? <aside aria-label="Shell" className="native-project-terminal"><ProjectShellPanel task={task} token={token} /></aside> : null}
    </div>
  );
}
