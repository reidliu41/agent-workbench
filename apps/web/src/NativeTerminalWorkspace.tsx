import type { SessionQuestion, SessionQuestionListResponse, Task } from "@agent-workbench/protocol";
import { Alert, Badge, Button } from "@madronis/react";
import React, { useEffect, useRef, useState } from "react";
import { AnswerLineToggle } from "./AnswerLineToggle";
import { apiFetch } from "./auth";
import { CaptureButton } from "./CaptureButton";
import { PromptLibrary } from "./PromptLibrary";
import { type Api, linkPull } from "./pulls/api";
import { PullZoom } from "./pulls/PullZoom";
import { takePrompt, useLinkedPulls } from "./pulls/session";
import { SessionSummary } from "./SessionSummary";
import { ShellCommandLibrary } from "./ShellCommandLibrary";
import { SkillLibrary } from "./SkillLibrary";
import { rememberShell } from "./shellFocus";
import { TerminalClipboardNotice } from "./TerminalClipboardNotice";
import { TerminalCommandSelector } from "./TerminalCommandSelector";
import { TerminalInputTrace } from "./TerminalInputTrace";
import { useTerminalLinkPreview } from "./TerminalLinkPopover";
import { TerminalQuestionNavigator } from "./TerminalQuestionNavigator";
import { TerminalShellAction } from "./TerminalShellAction";
import { TerminalZoomControls, useTerminalZoom } from "./TerminalZoomControls";
import { useTerminalSession } from "./useTerminalSession";
import type { PanelMemory, SessionPanel } from "./useWorkspaceNavigation";

const PullDetail = React.lazy(() => import("./pulls/Detail").then((m) => ({ default: m.Detail })));
const ProjectShellPanel = React.lazy(() => import("./ProjectShellPanel"));
const NotesPanel = React.lazy(() => import("./NotesPanel"));
const shellWidthKey = "agent-workbench.project-terminal-width";
const terminalZoomKey = "agent-workbench.terminal-zoom";

function terminalStatusTone(status: string): "ok" | "warning" | "danger" | "neutral" {
  if (status === "running" || status === "connected") return "ok";
  if (status === "connecting" || status === "reconnecting") return "warning";
  if (status === "error" || status === "exited" || status === "detached") return "danger";
  return "neutral";
}

export default function NativeTerminalWorkspace({
  task,
  token,
  api,
  onSaveSummary,
  onTaskUpdated,
  onToggleSplit,
  panelMemory,
  splitActive = false,
}: {
  task: Task;
  token: string;
  api: Api;
  onSaveSummary: (summary: string) => Promise<Task>;
  onTaskUpdated: (task: Task) => void;
  onToggleSplit?: () => void;
  panelMemory: PanelMemory;
  splitActive?: boolean;
}): React.JSX.Element {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const [zoom, setZoom] = useTerminalZoom(terminalZoomKey);
  const [selected, selectPanel] = useState<SessionPanel | undefined>(panelMemory.initial);
  const [revealShell, setRevealShell] = useState<{ id: string }>();
  const [workspaceWidth, setWorkspaceWidth] = useState(1000);
  const [shellWidth, setShellWidth] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(shellWidthKey));
      return Number.isFinite(saved) && saved >= 160 ? Math.min(saved, 1200) : 400;
    } catch {
      return 400;
    }
  });
  const [dragging, setDragging] = useState(false);
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const [selectingCommands, setSelectingCommands] = useState(false);
  const [questionsLoading, setQuestionsLoading] = useState(false);
  const [questionsError, setQuestionsError] = useState<string>();
  const [links, updatePull] = useLinkedPulls(task);
  // Resolve a remembered pull against today's links before opening its detail view.
  const pull =
    typeof selected === "object"
      ? links.find((link) => link.repo === selected.repo && link.number === selected.number)
      : undefined;
  const notesOpen = selected === "notes";
  const shellOpen = selected === "shell";
  const prOpen = pull !== undefined;
  const sideOpen = shellOpen || notesOpen || prOpen;
  function setPanel(next?: SessionPanel): void {
    selectPanel(next);
    panelMemory.save(next);
  }
  const [initial, setInitial] = useState<string>();
  const [manual, setManual] = useState(false);
  const [pullError, setPullError] = useState("");
  const { linkHandler, linkPreview } = useTerminalLinkPreview(task.id);
  const {
    containerRef,
    terminalRef,
    connectionRef,
    status,
    error,
    isAtBottom,
    questionEntries,
    clipboardState,
    selection,
    selectionBox,
    selectionError,
    captureVersion,
  } = useTerminalSession({
    task,
    token,
    channel: "terminal",
    fontSize: (13 * zoom) / 100,
    onTaskUpdated,
    linkHandler,
    selectionActions: true,
  });
  // A PR start option can carry an optional first prompt. Send it only after
  // the CLI shows its empty composer, or offer it as a manual draft.
  useEffect(() => {
    setInitial(takePrompt(task.id));
  }, [task.id]);
  useEffect(() => {
    if (!initial || manual) return;
    if (status === "exited" || status === "error") {
      setManual(true);
      return;
    }
    if (status !== "running") return;
    const controller = new AbortController();
    const deadline = Date.now() + 8000;
    let timer: number;
    const attempt = (): void => {
      const connection = connectionRef.current;
      if (!document.hidden && connection?.initialPromptReady()) {
        void connection.sendCheckedPrompt(initial, controller.signal).then(
          () => setInitial(undefined),
          () => setManual(true),
        );
      } else if (Date.now() >= deadline) setManual(true);
      else timer = window.setTimeout(attempt, 200);
    };
    timer = window.setTimeout(attempt, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [initial, manual, status, connectionRef]);
  const updateQuestionsRef = useRef<(questions: SessionQuestion[]) => void>((questions) => {
    connectionRef.current?.updateQuestions(questions);
  });
  updateQuestionsRef.current = (questions) => {
    connectionRef.current?.updateQuestions(questions);
  };
  const maxShellWidth = Math.max(160, workspaceWidth - Math.min(320, workspaceWidth * 0.4) - 12);
  const visibleShellWidth = Math.min(shellWidth, maxShellWidth);
  // Stays undefined until the capability is known, so a restored Shell never
  // attaches a fallback terminal before the layout capability arrives.
  const [shellPanes, setShellPanes] = useState<number>();
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/health", { signal: controller.signal, cache: "no-store" })
      .then((response) => response.json())
      .then((health: { features?: { shellPanes?: number } }) => {
        if (!controller.signal.aborted) setShellPanes(health.features?.shellPanes === 1 ? 1 : 0);
      })
      .catch(() => {
        if (!controller.signal.aborted) setShellPanes(0);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const observer = new ResizeObserver(() => setWorkspaceWidth(workspace.clientWidth));
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(shellWidthKey, String(shellWidth));
    } catch {
      /* Keep the terminal usable when browser storage is unavailable. */
    }
  }, [shellWidth]);

  useEffect(() => {
    if (!questionsOpen || !["codex", "claude", "opencode"].includes(task.backendId)) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let stopped = false;
    async function refresh(): Promise<void> {
      if (stopped) return;
      if (document.visibilityState !== "visible") {
        timer = window.setTimeout(() => void refresh(), 4000);
        return;
      }
      setQuestionsLoading(true);
      try {
        const response = await apiFetch(
          `/api/sessions/${task.id}/questions`,
          { signal: controller.signal },
          token,
        );
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          stopped = true;
          if (!controller.signal.aborted) {
            setQuestionsError(
              response.status === 404
                ? "Questions are not available for this session."
                : "Questions are no longer authorized for this session.",
            );
          }
          return;
        }
        if (!response.ok) throw new Error("Could not load questions. Please try again.");
        const result = (await response.json()) as SessionQuestionListResponse;
        if (!controller.signal.aborted) {
          updateQuestionsRef.current(result.questions);
          setQuestionsError(undefined);
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          setQuestionsError(failure instanceof Error ? failure.message : String(failure));
        }
      } finally {
        if (!controller.signal.aborted) {
          setQuestionsLoading(false);
          if (!stopped) timer = window.setTimeout(() => void refresh(), 4000);
        }
      }
    }
    void refresh();
    return () => {
      stopped = true;
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [questionsOpen, task.id, task.backendId, token]);

  function showCommandShell(id?: string): void {
    if (id) {
      rememberShell(task.id, id);
      setRevealShell({ id });
    }
    setPanel("shell");
  }

  function toggleShell(): void {
    setPanel(shellOpen ? undefined : "shell");
  }

  function toggleNotes(): void {
    setPanel(notesOpen ? undefined : "notes");
  }

  function toggleSide(): void {
    setPanel(notesOpen || !shellOpen ? "shell" : undefined);
  }

  function resizeShell(clientX: number): void {
    const bounds = workspaceRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const width = bounds.right - clientX;
    // Notes and PR keep their place while the divider moves; the shell opens with the width.
    if (width < 64) setPanel(undefined);
    else if (!notesOpen && !prOpen) setPanel("shell");
    if (width >= 64) setShellWidth(Math.max(160, Math.min(width, maxShellWidth)));
  }

  function finishResize(event: React.PointerEvent<HTMLDivElement>): void {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  return (
    <div
      className={`native-terminal-workspace resizable-terminal-workspace ${dragging ? "resizing" : ""}`}
      ref={workspaceRef}
      style={{
        gridTemplateColumns: `minmax(0, 1fr) 12px ${sideOpen ? visibleShellWidth : 0}px`,
      }}
    >
      <section className="native-session-output">
        <header className="native-session-heading">
          <div>
            <h2>{task.title}</h2>
            <small title={task.worktreePath}>{task.worktreePath}</small>
            {task.agentSessionId ? <code>{task.agentSessionId}</code> : null}
          </div>
          {!!links.length && (
            <div className="pr-session-links">
              {links.map((link) => (
                <button
                  key={`${link.repo}#${link.number}`}
                  type="button"
                  className="secondary compact-button"
                  title={`${link.repo} · ${link.title}`}
                  aria-pressed={pull === link}
                  onClick={() => {
                    setPullError("");
                    setPanel(pull === link ? undefined : { number: link.number, repo: link.repo });
                  }}
                >
                  <span aria-hidden="true">⑂</span> #{link.number} {link.state}
                </button>
              ))}
            </div>
          )}
        </header>
        {initial && (
          <div className="pr-first-prompt" role="status">
            {manual
              ? "Prompt not sent. Check your CLI before inserting."
              : "Waiting for an empty CLI prompt…"}
            {manual && (
              <button
                type="button"
                className="secondary compact-button"
                onClick={() => {
                  try {
                    if (!connectionRef.current) throw new Error("Reconnect the agent first.");
                    connectionRef.current.insertPrompt(initial, false);
                    setInitial(undefined);
                    setPullError("");
                  } catch (e) {
                    setPullError(String(e));
                  }
                }}
              >
                Insert draft
              </button>
            )}
            <button
              type="button"
              className="secondary compact-button"
              onClick={() => {
                setInitial(undefined);
                setPullError("");
              }}
            >
              Cancel
            </button>
            {pullError}
          </div>
        )}
        <SessionSummary onSave={onSaveSummary} task={task} />
        <nav aria-label="Session tabs" className="session-tabs native-session-controls">
          <Button
            aria-current="page"
            className="selected h-auto min-h-[30px] px-2.5 py-1 text-xs"
            onClick={() => connectionRef.current?.focus()}
            size="sm"
            variant="secondary"
          >
            Agent CLI
          </Button>
          <div className="native-agent-controls">
            <TerminalInputTrace read={() => connectionRef.current?.readInputTrace()} />
            {["codex", "claude", "opencode", "hermes"].includes(task.backendId) ? (
              <CaptureButton
                insert={(content) => {
                  if (status !== "running" || !connectionRef.current) {
                    throw new Error("Reconnect the agent before inserting a capture request.");
                  }
                  connectionRef.current.insertPrompt(content, false);
                }}
                task={task}
                token={token}
                version={captureVersion}
              />
            ) : null}
            <ShellCommandLibrary
              key={task.id}
              onOpenShell={showCommandShell}
              onSelect={() => {
                connectionRef.current?.cancelCommandSelection();
                setSelectingCommands((value) => !value);
              }}
              selecting={selectingCommands}
              task={task}
              token={token}
            />
            {["codex", "claude", "opencode", "hermes"].includes(task.backendId) ? (
              <SkillLibrary task={task} token={token} />
            ) : null}
            <PromptLibrary
              canInsert={status === "running"}
              onInsert={(content, submit) => {
                if (!connectionRef.current) throw new Error("The terminal is not connected yet.");
                connectionRef.current.insertPrompt(content, submit);
              }}
              token={token}
            />
            <Badge
              className={`terminal-status ${status} px-2 py-[3px] text-[11px] font-semibold`}
              tone={terminalStatusTone(status)}
            >
              {status}
            </Badge>
            <Button
              className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
              onClick={() => connectionRef.current?.reconnect()}
              size="sm"
              variant="secondary"
            >
              {status === "exited" ? "Resume" : "Reconnect"}
            </Button>
            <Button
              className="danger compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
              disabled={status !== "running"}
              onClick={() => connectionRef.current?.stop()}
              size="sm"
              variant="danger"
            >
              Stop
            </Button>
            <Button
              aria-expanded={notesOpen}
              aria-label="Toggle notes"
              className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
              onClick={toggleNotes}
              size="sm"
              variant="secondary"
            >
              Notes
            </Button>
            <Button
              aria-expanded={shellOpen}
              aria-label="Toggle shell"
              className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
              onClick={toggleShell}
              size="sm"
              variant="secondary"
            >
              Shell
            </Button>
            {onToggleSplit ? (
              <Button
                aria-label={splitActive ? "Close split view" : "Compare sessions"}
                aria-pressed={splitActive}
                className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                onClick={onToggleSplit}
                size="sm"
                variant="secondary"
              >
                {splitActive ? "Unsplit" : "Split"}
              </Button>
            ) : null}
          </div>
        </nav>
        {error ? (
          <Alert className="mx-3 my-2 py-2.5 text-[13px]" description={error} tone="danger" />
        ) : null}
        <section aria-label="Session terminal output" className="native-terminal-output">
          <div className="native-terminal-cli">
            <div className="native-terminal-surface" ref={containerRef} />
            <TerminalCommandSelector
              box={selectionBox}
              enabled={selectingCommands}
              error={selectionError}
              onCancel={() => {
                connectionRef.current?.cancelCommandSelection();
                setSelectingCommands(false);
                connectionRef.current?.focus();
              }}
              onFinish={(x, y) => {
                const done = connectionRef.current?.finishCommandSelection(x, y) ?? false;
                if (done) setSelectingCommands(false);
                return done;
              }}
              onMove={(x, y) => connectionRef.current?.moveCommandSelection(x, y)}
              onStart={(x, y) => connectionRef.current?.startCommandSelection(x, y)}
            />
            {linkPreview}
            <TerminalShellAction
              onDismissSelection={() => connectionRef.current?.cancelCommandSelection()}
              onFocusTerminal={() => connectionRef.current?.focus()}
              onOpenShell={showCommandShell}
              selection={selection}
              sessionId={task.id}
              sessionTitle={task.title}
              token={token}
            />
            <TerminalClipboardNotice
              onCopy={() => connectionRef.current?.copyClipboard()}
              onDismiss={() => connectionRef.current?.dismissClipboard()}
              state={clipboardState}
            />
            <TerminalQuestionNavigator
              actions={
                <>
                  {task.backendId === "codex" ? (
                    <AnswerLineToggle
                      task={task}
                      terminal={terminalRef}
                      token={token}
                      visible={!selectingCommands}
                    />
                  ) : null}
                  <TerminalZoomControls setZoom={setZoom} zoom={zoom} />
                </>
              }
              enabled={["codex", "claude", "opencode"].includes(task.backendId)}
              error={questionsError}
              loading={questionsLoading}
              onJump={(id) => connectionRef.current?.jumpToQuestion(id) ?? false}
              onToggle={setQuestionsOpen}
              open={questionsOpen}
              questions={questionEntries}
            />
            {!isAtBottom ? (
              <Button
                aria-label="Back to bottom"
                className="native-terminal-scroll-bottom h-auto px-2.5 py-[5px] text-xs"
                onClick={() => connectionRef.current?.scrollToBottom()}
                size="sm"
                variant="secondary"
              >
                ↓ Back to bottom <kbd>Esc</kbd>
              </Button>
            ) : null}
          </div>
        </section>
      </section>
      {/* biome-ignore lint/a11y/useSemanticElements: WAI-ARIA focusable window splitter separator wraps the collapse button; <hr> is a void element */}
      <div
        aria-label={`Resize ${notesOpen ? "notes" : prOpen ? "PR" : "shell"}`}
        aria-orientation="vertical"
        aria-valuemax={Math.round(maxShellWidth)}
        aria-valuemin={0}
        aria-valuenow={sideOpen ? Math.round(visibleShellWidth) : 0}
        className="native-terminal-divider"
        onDoubleClick={(event) => {
          if (event.target === event.currentTarget) toggleSide();
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            const grow = event.key === "ArrowLeft";
            const next = (sideOpen ? visibleShellWidth : 0) + (grow ? 32 : -32);
            const open = next >= 160 || (!sideOpen && grow);
            // Notes and PR only collapse below the minimum width; the shell also follows the width.
            const pinned = notesOpen || prOpen;
            if (pinned ? next < 160 : !open) setPanel(undefined);
            else if (!pinned) setPanel("shell");
            setShellWidth(Math.min(maxShellWidth, Math.max(160, next)));
          } else if (event.key === "Home") {
            event.preventDefault();
            setPanel(undefined);
          } else if (event.key === "Enter") {
            event.preventDefault();
            toggleSide();
          }
        }}
        onLostPointerCapture={() => {
          draggingRef.current = false;
          setDragging(false);
        }}
        onPointerCancel={finishResize}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.target !== event.currentTarget) return;
          event.preventDefault();
          draggingRef.current = true;
          setDragging(true);
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (draggingRef.current) resizeShell(event.clientX);
        }}
        onPointerUp={finishResize}
        role="separator"
        tabIndex={0}
      >
        <Button
          aria-expanded={sideOpen}
          aria-label={sideOpen ? "Collapse side panel" : "Expand side panel"}
          className="h-12 min-h-12 w-3 rounded-[var(--radius-sm)] border-0 bg-[var(--aw-elevated)] p-0 text-lg text-[color:var(--aw-accent)]"
          onClick={toggleSide}
          size="sm"
          title={sideOpen ? "Collapse side panel" : "Expand side panel"}
          variant="ghost"
        >
          {sideOpen ? "›" : "‹"}
        </Button>
      </div>
      {prOpen && pull ? (
        <aside aria-label="PR" className="native-project-terminal pr-side">
          <div className="pr-side-tools">
            <button
              className="secondary compact-button"
              onClick={() => setPanel(undefined)}
              type="button"
            >
              ‹ Agent CLI
            </button>
            <PullZoom />
            <button
              className="secondary compact-button"
              onClick={async () => {
                try {
                  await linkPull(api, {
                    repo: pull.repo,
                    number: pull.number,
                    backendId: task.backendId,
                    sessionId: task.agentSessionId ?? task.id,
                    unlink: true,
                  });
                  setPanel(undefined);
                } catch (e) {
                  setPullError(String(e));
                }
              }}
              type="button"
            >
              Unlink PR
            </button>
          </div>
          {pullError ? <div role="alert">{pullError}</div> : null}
          <React.Suspense fallback={<p className="empty">Opening PR…</p>}>
            <PullDetail
              api={api}
              close={() => setPanel(undefined)}
              key={`${pull.repo}#${pull.number}`}
              onRead={({ overview }) => updatePull(overview)}
              target={pull}
            />
          </React.Suspense>
        </aside>
      ) : null}
      {shellOpen ? (
        <aside aria-label="Shell" className="native-project-terminal">
          <React.Suspense fallback={null}>
            {/* Wait for the capability so a restored Shell never attaches a fallback terminal first. */}
            {shellPanes !== undefined ? (
              <ProjectShellPanel
                enabled={shellPanes === 1}
                key={task.id}
                maxWidth={maxShellWidth}
                onClose={() => setPanel(undefined)}
                onExpand={(width) => setShellWidth(Math.min(maxShellWidth, width))}
                reveal={revealShell}
                task={task}
                token={token}
              />
            ) : null}
          </React.Suspense>
        </aside>
      ) : null}
      {notesOpen ? (
        <aside aria-label="Notes" className="native-project-terminal notes-panel">
          <React.Suspense fallback={<p className="p-3 text-sm">Loading notes…</p>}>
            <NotesPanel close={toggleNotes} key={task.id} taskId={task.id} token={token} />
          </React.Suspense>
        </aside>
      ) : null}
    </div>
  );
}
