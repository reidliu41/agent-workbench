import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Task } from "@agent-workbench/protocol";
import type { PanelMemory, SessionPanel } from "./useWorkspaceNavigation";
import type { NoteView } from "./noteView";
import { rememberShell } from "./shellFocus";
import { PromptLibrary } from "./PromptLibrary";
import { SkillLibrary } from "./SkillLibrary";
import { StudyMenu, type StudyView } from "./StudyMenu";
import { ToolbarMenu, ViewMenu } from "./ViewMenu";
import { ApproveMenu } from "./ApprovalControls";
import { CaptureButton } from "./CaptureButton";
import type { GatewayFeatures } from "./useGatewayFeatures";
import { SessionSummary } from "./SessionSummary";
import { TerminalQuestionNavigator } from "./TerminalQuestionNavigator";
import { readSessionQuestions } from "./terminalQuestions";
import { TerminalClipboardNotice } from "./TerminalClipboardNotice";
import { TerminalInputTrace } from "./TerminalInputTrace";
import { useTerminalSession, type CheckNotice } from "./useTerminalSession";
import { useTerminalLinkPreview } from "./TerminalLinkPopover";
import { TerminalZoomControls, useTerminalZoom } from "./TerminalZoomControls";
import { AnswerLineToggle, ReadingGuideToggle } from "./AnswerLineToggle";
import { SideChatButton } from "./SideChatButton";
import { TerminalShellAction } from "./TerminalShellAction";
import { TerminalCommandSelector } from "./TerminalCommandSelector";
import { ShellCommandLibrary } from "./ShellCommandLibrary";
import { mobile } from "./mobile";
import { MobileTerminalKeys } from "./MobileControls";
import { agentCommands } from "./terminalShortcuts";
import { supportsModelPreview, type AgentMenu, type MenuAction, type ModelMenu } from "./terminalMenus";

import { takePrompt, useLinkedPulls } from "./pulls/session";
import { PullZoom } from "./pulls/PullZoom";
import { linkPull, type Api } from "./pulls/api";
const PullDetail = React.lazy(() => import("./pulls/Detail").then(m=>({default:m.Detail})));
const ProjectShellPanel = React.lazy(() => import("./ProjectShellPanel"));
const LearnPanel = React.lazy(() => import("./learn/LearnPanel"));
import type { DocDraft, DocsRequest } from "./DocsPanel";
const CommitChecks = React.lazy(() => import("./CommitChecks"));
import type { ReviewRequest, Session as ReviewSession } from "./review/model";
const ReviewPanel = React.lazy(() => import("./review/ReviewPanel"));
const devTools = [
  ["Review", "Review", "M3 4h18v13H9l-5 4v-4H3zM8 10l3 3 5-6", "Draft PR comments"],
  ["Checks", "Checks", "M9 5H5v16h14V5h-4M9 3h6v4H9zM8 13l3 3 5-6", "Pre-commit checks"],
] as const;
const DocsPanel = React.lazy(() => import("./DocsPanel"));
const NotesPanel = React.lazy(() => import("./NotesPanel"));
const shellWidthKey = "agent-workbench.project-terminal-width";
const terminalZoomKey = "agent-workbench.terminal-zoom";

function ModelPicker({ backend, menu, disabled, run, close }: {
  backend: string; menu: ModelMenu; disabled: boolean; run: (action: MenuAction) => void; close: () => void;
}) {
  const [chooseVariant, setChooseVariant] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const touchStart = useRef<{ y: number; top: number } | undefined>(undefined);
  const lastWheel = useRef(-Infinity);
  useEffect(() => {
    list.current?.children[menu.selected]?.scrollIntoView({ block: "nearest" });
  }, [menu]);
  const models = menu.kind === "model";
  const preview = supportsModelPreview(backend);
  const adjusting = menu.kind === "effort" && menu.inlineEffort;
  const title = models ? "Select model" : menu.title.replace(/^Select Reasoning Level for /, "Select effort for ");
  // Scroll the visible list normally. At its edge, ask the CLI for the
  // next screen only on a fresh gesture so momentum can't skip pages.
  function browse(delta: number, startTop?: number) {
    const el = list.current;
    if (!preview || !el || disabled || !delta) return;
    const top = startTop ?? el.scrollTop;
    if (delta > 0 && menu.below && top + el.clientHeight >= el.scrollHeight - 1) run({ menu, page: 1 });
    if (delta < 0 && menu.above && top <= 1) run({ menu, page: -1 });
  }
  return <div className="model-picker-shade" data-backend={backend} onMouseDown={event => event.preventDefault()}
    onClick={event => { if (event.target === event.currentTarget && !disabled) close(); }}>
    <section className="model-picker" role="dialog" aria-label="Model picker" aria-busy={disabled}>
      <header>
        <div>
          <strong>{title}</strong>
          {models && (backend === "codex" || menu.inlineEffort) && <small>Step 1 of 2{(menu.above || menu.below) && " · Scroll for more models"}</small>}
          {menu.kind === "effort" && <small>Step 2 of 2 · {backend === "codex" || menu.sessionKey ? "This session only" : "Use CLI settings"}</small>}
          {menu.kind === "advanced" && <small>These levels consume usage limits faster.</small>}
        </div>
        <button className="secondary compact-button" type="button" disabled={disabled} onClick={close}
          aria-label="Back or close model picker" title="Esc">{models ? "×" : "←"}</button>
      </header>
      {adjusting ? <div className="model-effort">
        <button type="button" className="secondary" aria-label="Decrease effort" disabled={disabled}
          onClick={() => run({ menu, adjust: -1 })}>−</button>
        <strong aria-live="polite">{menu.inlineEffort}</strong>
        <button type="button" className="secondary" aria-label="Increase effort" disabled={disabled}
          onClick={() => run({ menu, adjust: 1 })}>+</button>
        <button type="button" disabled={disabled} onClick={() => run({ menu, index: menu.selected })}>Apply</button>
      </div> : <div className="model-picker-list" ref={list}
        onWheel={event => {
          if (event.ctrlKey || !event.deltaY) return;
          if (event.timeStamp - lastWheel.current > 160) browse(event.deltaY);
          lastWheel.current = event.timeStamp;
        }}
        onTouchStart={event => {
          touchStart.current = event.touches.length === 1 ? { y: event.touches[0]!.clientY, top: event.currentTarget.scrollTop } : undefined;
        }}
        onTouchEnd={event => {
          const start = touchStart.current;
          touchStart.current = undefined;
          if (start === undefined || !event.changedTouches.length) return;
          const delta = start.y - event.changedTouches[0]!.clientY;
          if (Math.abs(delta) > 36) browse(delta, start.top);
        }}>
        {menu.options.map((option, index) => <button type="button" key={index} disabled={disabled}
          className="model-option" aria-label={option.name} aria-current={option.current}
          data-highlighted={index === menu.selected} onClick={() => run({ menu, index, chooseVariant })}>
          <span>{option.name}{option.detail && <small>{option.detail}</small>}</span>
          {option.current ? <b>Current</b> : <span aria-hidden="true">›</span>}
        </button>)}
      </div>}
      {!adjusting && backend !== "codex" && <footer>
        {models && backend === "opencode" ?
          <label><input type="checkbox" checked={chooseVariant} disabled={disabled}
            onChange={event => setChooseVariant(event.target.checked)} /> Choose variant</label> :
          <span>{menu.sessionKey ? "This session only" : "Use CLI settings"}</span>}
        {(menu.above || menu.below) && <div>
          <button type="button" className="secondary compact-button" aria-label="Previous models" title="Previous models"
            onClick={() => run({ menu, page: -1 })} disabled={disabled || !menu.above}>↑</button>
          <button type="button" className="secondary compact-button" aria-label="More models" title="More models"
            onClick={() => run({ menu, page: 1 })} disabled={disabled || !menu.below}>↓</button>
        </div>}
      </footer>}
    </section>
  </div>;
}

function AgentShortcuts({ backend, disabled, run, menu, container, status, reconnect, stop, children }: {
  backend: string; disabled: boolean; run: (command: MenuAction) => Promise<string | undefined> | undefined;
  menu?: AgentMenu; container: React.RefObject<HTMLDivElement | null>;
  status: string; reconnect: () => void; stop: () => void; children: (done: () => void) => React.ReactNode;
}) {
  const [pending, setPending] = useState<MenuAction>();
  const [notice, setNotice] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const openTimer = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<"inside" | "outside">();
  const hovering = !!preview;
  function cancelOpen() {
    window.clearTimeout(openTimer.current);
    openTimer.current = undefined;
  }
  useEffect(() => cancelOpen, [disabled, menu, pending]);
  useEffect(() => {
    if (!hovering) return;
    // A shorter effort list can move out from under a stationary pointer.
    // Only actual mouse movement out of the picker should dismiss it.
    let inside = true;
    const track = (next: boolean) => {
      if (inside === next) return;
      inside = next;
      setPreview(inside ? "inside" : "outside");
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const el = event.target;
      track(el instanceof Element && !!(trigger.current?.contains(el) || el.closest(".model-picker")));
    };
    const exit = (event: PointerEvent) => { if (!event.relatedTarget) track(false); };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerout", exit);
    return () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerout", exit);
    };
  }, [hovering]);
  useEffect(() => {
    if (!preview) return;
    // Selecting a model (including with Enter) commits to the second step.
    // Moving off the shorter effort list must no longer send Escape.
    if (backend === "codex" && (menu?.kind === "effort" || menu?.kind === "advanced")) {
      setPreview(undefined);
      return;
    }
    if (pending || disabled) return;
    if (!menu || menu.kind === "status") { setPreview(undefined); return; }
    if (preview === "inside") return;
    const timer = window.setTimeout(() => {
      setPreview(undefined);
      void act("dismiss-models");
    }, 200);
    return () => window.clearTimeout(timer);
  }, [preview, pending, disabled, menu, backend]);
  useEffect(() => {
    // A delayed picker can arrive after the command timeout.
    if (backend === "codex" && menu && menu.kind !== "status") setNotice(undefined);
  }, [backend, menu]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [statusCommand, modelCommand] = agentCommands(backend);
  const showingStatus = menu?.kind === "status";
  const showingModel = !!menu && !showingStatus;
  const keepOpen = preview && showingModel;
  async function act(action: MenuAction) {
    setNotice(undefined);
    setPending(action);
    try {
      const message = await run(action);
      if (action !== "preview-models" && action !== "dismiss-models") setNotice(message);
    }
    finally { setPending(undefined); }
  }
  return <div className="agent-shortcuts" role="group" aria-label="CLI shortcuts">
    <ToolbarMenu label="Status" groupLabel="Session controls" active={showingStatus ? "usage" : undefined}
      align="start" className="session-control-menu">
      {done => <>
        {statusCommand && <button type="button" aria-label="Token Usage" disabled={disabled || !!pending} aria-pressed={showingStatus}
          title={showingStatus ? "Close status (Esc)" : "View CLI status and usage (/status)"}
          onClick={() => { done(); cancelOpen(); setPreview(undefined); void act(statusCommand); }}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 19a10 10 0 1 1 16 0H4ZM12 14l4-5M5 12h1m6-6v1m6 5h1" /></svg>
          Token Usage
        </button>}
        <button type="button" onClick={() => { done(); reconnect(); }}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 10a8 8 0 1 0-1 7M20 4v6h-6" /></svg>
          {status === "exited" ? "Resume" : "Reconnect"}
        </button>
        <button type="button" className="session-stop" disabled={status !== "running"} onClick={() => { done(); stop(); }}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="3" /></svg>
          Stop
        </button>
        {children(done)}
      </>}
    </ToolbarMenu>
    {modelCommand && <button className="secondary compact-button" type="button" ref={trigger}
      disabled={disabled || !!pending} aria-busy={pending === modelCommand} aria-pressed={showingModel}
      onPointerEnter={event => {
        if (mobile || !supportsModelPreview(backend) || event.pointerType !== "mouse" || event.buttons || disabled || pending || menu) return;
        cancelOpen();
        openTimer.current = window.setTimeout(() => {
          setPreview("inside");
          void act("preview-models");
        }, 320);
      }}
      onPointerLeave={cancelOpen}
      title={keepOpen ? "Click to keep open" : showingModel ? "Back or close (Esc)" : `Switch model (${modelCommand})`}
      onMouseDown={event => event.preventDefault()} onClick={() => {
        cancelOpen();
        setPreview(undefined);
        if (keepOpen) return;
        void act(modelCommand);
      }}>
      {!mobile && <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="m10 2 8 4.5-8 4.5-8-4.5L10 2Zm-8 8 8 4.5 8-4.5M2 13.5l8 4.5 8-4.5" />
      </svg>}
      Model
    </button>}
    {modelCommand && menu && menu.kind !== "status" && menu.selected >= 0 && container.current?.parentElement && createPortal(
      <ModelPicker backend={backend} menu={menu} disabled={disabled || !!pending} run={act}
        close={() => act(modelCommand)} />, container.current.parentElement)}
    {notice && <span className="agent-shortcut-notice" role="status">{notice}</span>}
  </div>;
}

export default function NativeTerminalWorkspace({ task, api, token, features, network, panelMemory, onSaveSummary, onTaskUpdated, visible = true }: {
  panelMemory: PanelMemory;
  api: Api;
  network?: string;
  visible?: boolean;
  task: Task;
  token: string;
  features: GatewayFeatures;
  onSaveSummary: (summary: string) => Promise<Task>;
  onTaskUpdated: (task: Task) => void;
}): React.JSX.Element {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);
  const supportsSkills = ["codex", "claude", "opencode"].includes(task.backendId);
  const draggingRef = useRef(false);
  const [zoom, setZoom] = useTerminalZoom(mobile ? terminalZoomKey + ".mobile" : terminalZoomKey, mobile ? 100 : 120);
  const [links, updatePull] = useLinkedPulls(task);
  const [selected, selectPanel] = useState(panelMemory.initial);
  // Resolve saved PRs against today's links before opening any detail view.
  const pull = selected && typeof selected === "object"
    ? links.find(link => link.repo === selected.repo && link.number === selected.number) : undefined;
  const panel = pull ? "PR" : selected === "shell" ? selected
    : supportsSkills && (selected === "Notes" || selected === "Learn" || selected === "Docs" || selected === "Checks" || selected === "Review") ? selected : undefined;
  function setPanel(next?: SessionPanel) {
    selectPanel(next);
    panelMemory.save(next);
  }
  const [revealShell, setRevealShell] = useState<{ id: string }>();
  function showCommandShell(id?: string) {
    if (id) {
      rememberShell(task.id, id);
      setRevealShell({ id });
    }
    setPanel("shell");
  }
  const [studyWidth, setStudyWidth] = useState<number | undefined>(() => {
    if (mobile || (panel !== "Notes" && panel !== "Docs")) return;
    try {
      const width = Number(sessionStorage.getItem("aw.notes.width." + task.id));
      if (Number.isFinite(width) && width >= 300) return width;
    } catch { /* The default width still adapts to the workspace. */ }
  });
  const noteView = useRef<NoteView>(null);
  const tool = panel === "shell" || panel === "PR" ? undefined : panel;
  const reading = tool || panel === "PR";
  const dividerLabel = panel === "PR" ? "Collapse PR" : tool ? `Close ${tool}` : panel ? "Collapse shell" : "Expand shell";
  const minSideWidth = reading ? 300 : 160;
  const sideOpen = !!panel;
  const toggleSide = () => setPanel(panel ? undefined : "shell");
  const [toolsOpen, setToolsOpen] = useState(false);
  const camera = useRef<HTMLInputElement>(null);
  function toggleTool(view: StudyView | "Checks" | "Review") {
    setToolsOpen(false);
    setPanel(view === tool ? undefined : view);
  }
  const [workspaceWidth, setWorkspaceWidth] = useState(1000);
  const [shellWidth, setShellWidth] = useState(() => {
    const saved = Number(window.localStorage.getItem(shellWidthKey));
    return Number.isFinite(saved) && saved >= 160 ? Math.min(saved, 1200) : 400;
  });
  const [dragging, setDragging] = useState(false);
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const [selectingCommands, setSelectingCommands] = useState(false);
  const [questionsLoading, setQuestionsLoading] = useState(false);
  const [questionsError, setQuestionsError] = useState<string>();
  const { linkHandler, linkPreview } = useTerminalLinkPreview(task.id);
  const { containerRef, terminalRef, connectionRef, status, agentMenu, captureVersion, checkNotice, reviewNotice, docNotice, setDocNotice, error, questionEntries, clipboardState, selection, textSelection, setTextSelection, selectionBox, selectionError } = useTerminalSession({ task, token, channel: "terminal", fontSize: 13 * zoom / 100, onTaskUpdated, linkHandler, selectionActions: true });
  const [reviewRequest, setReviewRequest] = useState<ReviewRequest>();
  const shownReview = useRef<ReviewRequest>(undefined);
  function openReview(request?: ReviewRequest) {
    setToolsOpen(false);
    setReviewRequest(request);
    setPanel("Review");
  }
  useEffect(() => {
    if (!visible || !reviewNotice || reviewNotice === shownReview.current) return;
    shownReview.current = reviewNotice;
    openReview(reviewNotice);
  }, [visible, reviewNotice]);
  const [offerCheck, setOfferCheck] = useState(false);
  const shownCheck = useRef<CheckNotice>(undefined);
  useEffect(() => {
    if (!visible || !checkNotice || shownCheck.current?.id === checkNotice.id) return;
    const waiting = shownCheck.current?.action === "requested";
    shownCheck.current = checkNotice;
    // The user may already have dismissed the waiting view.
    if (waiting && checkNotice.action === "check") return;
    // Preserve any editor or shell the user is already working in.
    if (!panel) setPanel("Checks");
    else if (panel !== "Checks") setOfferCheck(true);
  }, [visible, checkNotice, panel]);
  useEffect(() => { if (panel === "Checks") setOfferCheck(false); }, [panel]);
  const docDraft = useRef<DocDraft>(undefined);
  const [docRequest, setDocRequest] = useState<DocsRequest>();
  const offerSave = docNotice?.action === "ask" || docNotice?.action === "failed";
  function openDocs(request?: DocsRequest) {
    setDocNotice(undefined);
    setDocRequest(request);
    setPanel("Docs");
  }
  useEffect(() => {
    if (!visible || !docNotice || offerSave) return;
    if (panel === "Docs" || (!panel && docNotice.action === "open")) openDocs(docNotice);
  }, [visible, docNotice, panel, offerSave]);
  const [initial, setInitial] = useState<string>();
  const [manual, setManual] = useState(false);
  const [pullError, setPullError] = useState("");
  useEffect(() => { setInitial(takePrompt(task.id)); }, [task.id]);
  useEffect(() => {
    if (!initial || manual) return;
    if (!visible || status === "exited" || status === "error") { setManual(true); return; }
    if (status !== "running") return;
    const controller = new AbortController();
    const deadline = Date.now()+8000;
    let timer: number;
    const attempt = () => {
      const connection = connectionRef.current;
      if (!document.hidden && connection?.initialPromptReady()) {
        void connection.sendCheckedPrompt(initial,controller.signal).then(()=>setInitial(undefined),
          ()=>setManual(true));
      } else if (Date.now() >= deadline) setManual(true);
      else timer = window.setTimeout(attempt,200);
    };
    timer=window.setTimeout(attempt,250);
    return ()=>{ controller.abort(); window.clearTimeout(timer); };
  }, [initial,manual,status,visible]);
  const maxShellWidth = Math.max(160, workspaceWidth - Math.min(320, workspaceWidth * 0.4) - 12);
  const sideWidth = Math.min(reading ? studyWidth ?? Math.max(420, Math.round(workspaceWidth * .42)) : shellWidth, maxShellWidth);
  const setSideWidth = reading ? setStudyWidth : setShellWidth;

  useEffect(() => {
    const workspace = workspaceRef.current;
    if (mobile || !workspace) return;
    const observer = new ResizeObserver(() => setWorkspaceWidth(workspace.clientWidth));
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!mobile) window.localStorage.setItem(shellWidthKey, String(shellWidth));
  }, [shellWidth]);

  useEffect(() => {
    // Keep the same line wrapping on reload. Never freeze the responsive default.
    if (mobile || (panel !== "Notes" && panel !== "Docs") || dragging || studyWidth === undefined) return;
    try { sessionStorage.setItem("aw.notes.width." + task.id, String(studyWidth)); }
    catch { /* Tab storage is optional. */ }
  }, [task.id, panel, dragging, studyWidth]);

  useEffect(() => {
    if (!visible || !questionsOpen || !["codex", "claude", "opencode"].includes(task.backendId)) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh(): Promise<void> {
      setQuestionsLoading(true);
      try {
        const questions = await readSessionQuestions(task.id, token, controller.signal);
        if (!controller.signal.aborted) {
          connectionRef.current?.updateQuestions(questions);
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
  }, [visible, questionsOpen, task.id, task.backendId, token]);

  function resizeShell(clientX: number): void {
    const bounds = workspaceRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const width = bounds.right - clientX;
    if (width < 64) setPanel(undefined);
    else {
      if (!panel) setPanel("shell");
      setSideWidth(Math.max(minSideWidth, Math.min(width, maxShellWidth)));
    }
  }

  function finishResize(event: React.PointerEvent<HTMLDivElement>): void {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  const reviewSession: ReviewSession | undefined = (tool === "Review" || panel === "PR") ? {
    id: task.id, prompt: task.prompt, sessionId: task.agentSessionId ?? task.id, backendId: task.backendId, token,
    sample: task.backendId === "codex" && (!network || network === "auto") && features.sideChat === 1 && status === "running",
    send: async (text, signal) => {
      if (!connectionRef.current || status !== "running") throw new Error("Reconnect the session before sending.");
      if (selectingCommands || agentMenu) throw new Error("Close the current menu or selection first.");
      await connectionRef.current.sendCheckedPrompt(text, signal);
    },
  } : undefined;
  return (
    <div className={`native-terminal-workspace resizable-terminal-workspace ${dragging ? "resizing" : ""}`}
      ref={workspaceRef} data-shell-open={sideOpen}
      style={{ gridTemplateColumns: mobile ? "minmax(0, 1fr)" : `minmax(0, 1fr) var(--shell-divider-width) ${sideOpen ? sideWidth : 0}px` }}>
      <section className="native-session-output" hidden={mobile && sideOpen} data-tools-open={mobile ? toolsOpen : undefined}>
        <header className="native-session-heading">
          <div>
            <h2>{task.title}</h2>
            <small title={task.worktreePath}>{task.worktreePath}</small>
            {task.agentSessionId ? <code>{task.agentSessionId}</code> : null}
          </div>
          {!!links.length && <div className="pr-session-links">{links.map(link=><button key={link.repo+"#"+link.number}
            type="button" className="secondary compact-button" title={link.repo+" · "+link.title}
            aria-pressed={pull === link}
            onClick={() => { setPullError(""); setPanel(pull === link ? undefined : { repo: link.repo, number: link.number }); }}>
            <span aria-hidden="true">⑂</span> #{link.number} {link.state}</button>)}</div>}
        </header>
        {initial && <div className="pr-first-prompt" role="status">
          {manual ? "Prompt not sent. Check your CLI before inserting." : "Waiting for an empty CLI prompt…"}
          {manual && <button type="button" className="secondary compact-button" onClick={()=>{
            try {
              if(!connectionRef.current) throw new Error("Reconnect the agent first.");
              connectionRef.current.insertPrompt(initial,false);
              setInitial(undefined); setPullError("");
            } catch(e) { setPullError(String(e)); }
          }}>Insert draft</button>}
          <button type="button" className="secondary compact-button" onClick={()=>{ setInitial(undefined);setPullError(""); }}>Cancel</button>
          {pullError}
        </div>}
        <SessionSummary onSave={onSaveSummary} task={task} />
        <nav className="session-tabs native-session-controls" aria-label="Session tabs">
          <button aria-current="page" className="selected" onClick={() => connectionRef.current?.focus()} type="button">
            {mobile && <span className={`terminal-status ${status}`} role="img" aria-label={status} title={status} />}
            Agent CLI
          </button>
          <AgentShortcuts key={task.id} backend={task.backendId} disabled={status !== "running" || selectingCommands}
            menu={agentMenu} container={containerRef} status={status}
            reconnect={() => connectionRef.current?.reconnect()} stop={() => connectionRef.current?.stop()}
            run={command => connectionRef.current?.runCommand(command)}>
            {done => task.backendId === "codex" && task.agentSessionId && <ApproveMenu thread={task.agentSessionId} done={done}
              network={network} features={features} />}
          </AgentShortcuts>
          <div className="native-agent-controls">
            <TerminalInputTrace read={() => connectionRef.current?.readInputTrace()} />
            {supportsSkills && features.capture === 1 && <CaptureButton task={task} token={token}
              version={captureVersion} insert={content => {
                if (status !== "running" || !connectionRef.current) throw new Error("Reconnect the agent before inserting a request.");
                connectionRef.current.insertPrompt(content, false, true);
              }} />}
            <ShellCommandLibrary key={task.id} task={task} token={token} selecting={selectingCommands} onOpenShell={showCommandShell} onSelect={() => {
                connectionRef.current?.cancelCommandSelection(); setSelectingCommands((value) => !value);
              }} />
            {supportsSkills ? <SkillLibrary task={task} token={token} features={features} /> : null}
            <PromptLibrary token={token} canInsert={status === "running"} onInsert={(content, submit) => {
              if (!connectionRef.current) throw new Error("The terminal is not connected yet.");
              connectionRef.current.insertPrompt(content, submit);
            }} />
            {!mobile && <span role="status" className={`terminal-status ${status}${status === "running" ? " sr-only" : ""}`}>{status}</span>}
            {supportsSkills && visible && <>
              <ViewMenu label="Dev" groupLabel="Dev tools" views={devTools}
                active={tool === "Checks" || tool === "Review" ? tool : undefined} select={toggleTool} />
              <StudyMenu active={tool === "Checks" || tool === "Review" ? undefined : tool} select={toggleTool} />
            </>}
            {mobile && toolsOpen && <button type="button" className="secondary compact-button mobile-photo" disabled={status !== "running"}
              onClick={() => { camera.current?.click(); setToolsOpen(false); }}>Take photo</button>}
            <button aria-label="Toggle shell" aria-expanded={panel === "shell"} className="secondary compact-button" onClick={() => setPanel(panel === "shell" ? undefined : "shell")} type="button">Shell</button>
            {mobile && <button className="secondary mobile-tools" aria-expanded={toolsOpen} type="button" onClick={() => {
              setQuestionsOpen(false);
              setSelectingCommands(false);
              connectionRef.current?.cancelCommandSelection();
              setToolsOpen(open => !open);
            }}>Tools {toolsOpen ? "▴" : "▾"}</button>}
          </div>
        </nav>
        {error ? <div className="error" role="alert">{error}</div> : null}
        <div aria-label="Session terminal output" className="native-terminal-output" ref={outputRef}>
          <div className="native-terminal-cli">
          <div className="native-terminal-surface" ref={containerRef} />
          {offerCheck && !offerSave && panel !== "Checks" && <div className="doc-offer" role="status">
            <button className="compact-button" onClick={() => setPanel("Checks")}>Show checks</button>
            <button className="secondary compact-button" onClick={() => setOfferCheck(false)}>Dismiss</button>
          </div>}
          {offerSave && panel !== "Docs" && <div className="doc-offer" role="status">
            <span>{docNotice.action === "failed" ? "Auto-save failed" : "Save reply to Docs?"}</span>
            <button className="compact-button" onClick={() => openDocs({ action: "last" })}>{docNotice.action === "failed" ? "Retry" : "Save"}</button>
            <button className="secondary compact-button" onClick={() => setDocNotice(undefined)}>Skip</button>
          </div>}
          <TerminalCommandSelector enabled={selectingCommands} box={selectionBox} error={selectionError}
            onStart={(x, y) => connectionRef.current?.startCommandSelection(x, y)} onMove={(x, y) => connectionRef.current?.moveCommandSelection(x, y)}
            onFinish={(x, y) => { const done = connectionRef.current?.finishCommandSelection(x, y) ?? false; if (done) setSelectingCommands(false); return done; }}
            onCancel={() => { connectionRef.current?.cancelCommandSelection(); setSelectingCommands(false); connectionRef.current?.focus(); }} />
          {linkPreview}
          <TerminalShellAction sessionId={task.id} sessionTitle={task.title} token={token} selection={selection}
            onOpenShell={showCommandShell} onFocusTerminal={() => connectionRef.current?.focus()} onDismissSelection={() => connectionRef.current?.cancelCommandSelection()} />
          <TerminalClipboardNotice state={clipboardState} onCopy={() => connectionRef.current?.copyClipboard()} onDismiss={() => connectionRef.current?.dismissClipboard()} />
          <TerminalQuestionNavigator enabled={supportsSkills} rememberFor={!mobile && supportsSkills ? task.id : undefined} error={questionsError} loading={questionsLoading}
            onJump={(id) => connectionRef.current?.jumpToQuestion(id) ?? false} onToggle={setQuestionsOpen} open={questionsOpen} questions={questionEntries}
            actions={<>
              {(task.backendId === "codex" || (supportsSkills && features.review === 1 && textSelection)) && <SideChatButton
                selectionOnly={task.backendId !== "codex"} onReview={features.review === 1 ? (text, original) => openReview({ text, original }) : undefined} key={task.id} taskId={task.id} token={token} host={outputRef}
                selection={textSelection} dismiss={setTextSelection} visible={visible && !selectingCommands && !(mobile && sideOpen)}
                unavailable={features.sideChat !== 1 ? "Restart the Workbench gateway when it is safe to interrupt running tasks."
                  : network && network !== "auto" ? "Side Chat requires a Codex session with Connection set to Auto."
                  : status !== "running" ? "Reconnect Codex to ask a side question." : undefined} />}
              {supportsSkills && !mobile && features.docs === 1 && <ToolbarMenu
                label="Document actions"
                groupLabel="Document actions" className="docs-menu" active={docNotice ? "notice" : panel === "Docs" ? "docs" : undefined}
                icon={<svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M4 2h8l4 4v12H4zM12 2v5h4M7 10h6m-6 4h4"/></svg>}>
                {done => {
                  const text = terminalRef.current?.getSelection() || selection?.text;
                  return <>
                    <button onClick={() => { done(); openDocs({ action: "last" }); }}>Save last answer</button>
                    <button disabled={!text} onClick={() => { done(); if (text) openDocs({ action: "selection", text }); }}>Save selected text</button>
                    <button disabled={!text} onClick={() => { done(); if (text) openDocs({ action: "append", text }); }}>Append to document…</button>
                    <button onClick={() => { done(); openDocs(docNotice?.id ? { action: "open", id: docNotice.id } : undefined); }}>Open Docs</button>
                  </>;
                }}
              </ToolbarMenu>}
              {!mobile && task.backendId === "codex" && <AnswerLineToggle task={task} terminal={terminalRef} token={token}
                visible={visible && !selectingCommands && !agentMenu} />}
              {!mobile && supportsSkills && <ReadingGuideToggle task={task} surface={containerRef}
                visible={visible && !selectingCommands && !agentMenu && !questionsOpen} />}
              <TerminalZoomControls zoom={zoom} setZoom={setZoom} />
            </>} />
          </div>
        </div>
        {mobile && <MobileTerminalKeys key={task.id} disabled={status !== "running"} camera={camera}
          attach={visible && !sideOpen ? (images, signal, progress) => {
            if (!connectionRef.current) throw new Error("Reconnect the session before attaching images.");
            return connectionRef.current.attachImages(images, signal, progress);
          } : undefined}
          send={key => connectionRef.current?.sendKey(key)} />}
      </section>
      <div aria-label={`Resize ${panel ?? "shell"}`} aria-orientation="vertical" aria-valuemin={0} aria-valuemax={Math.round(maxShellWidth)}
        aria-valuenow={sideOpen ? Math.round(sideWidth) : 0} className="native-terminal-divider" role="separator" tabIndex={0}
        onDoubleClick={(event) => { if (event.target === event.currentTarget) toggleSide(); }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            const next = (sideOpen ? sideWidth : 0) + (event.key === "ArrowLeft" ? 32 : -32);
            if (next < minSideWidth && sideOpen) setPanel(undefined);
            else if (!sideOpen && event.key === "ArrowLeft") setPanel("shell");
            setSideWidth(Math.min(maxShellWidth, Math.max(minSideWidth, next)));
          } else if (event.key === "Home") { event.preventDefault(); setPanel(undefined); }
          else if (event.key === "Enter") { event.preventDefault(); toggleSide(); }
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
        <button aria-label={dividerLabel} aria-expanded={sideOpen}
          onClick={toggleSide} title={dividerLabel} type="button">{sideOpen ? "›" : "‹"}</button>
      </div>
      {panel === "PR" && pull && <aside aria-label="PR" className="native-project-terminal pr-side">
        <div className="pr-side-tools">
          <button className="secondary compact-button" onClick={toggleSide}>‹ Agent CLI</button>
          <PullZoom />
          <button className="secondary compact-button" onClick={async ()=>{
            try {
              await linkPull(api,{repo:pull.repo,number:pull.number,backendId:task.backendId,sessionId:task.agentSessionId ?? task.id,unlink:true});
              setPanel(undefined);
            } catch(e) {setPullError(String(e));}
          }}>Unlink PR</button>
        </div>
        {pullError && <div role="alert">{pullError}</div>}
        <React.Suspense fallback={<p className="empty">Opening PR…</p>}>
          <PullDetail session={reviewSession} api={api} key={pull.repo+"#"+pull.number} target={pull} close={toggleSide} onRead={({overview})=>updatePull(overview)} />
        </React.Suspense>
      </aside>}
      {tool && visible && <aside aria-label={tool} className={`native-project-terminal ${tool === "Learn" ? "learn-panel" : "notes-panel"}`}>
        <React.Suspense fallback={<button className="secondary" onClick={toggleSide}>Close {tool}</button>}>
          {tool === "Review" ? features.review === 1 ?
            <ReviewPanel key={task.id} api={api} links={links} request={reviewRequest} consume={()=>setReviewRequest(undefined)}
              close={()=>{setReviewRequest(undefined);toggleSide();}}
              session={reviewSession}/> : <div><button className="secondary" onClick={toggleSide}>Close Review</button>
              {!features.pending&&<p className="empty">Update the gateway to use Review.</p>}</div> :
          tool === "Checks" ? features.checks === 1 ? <CommitChecks key={task.id} taskId={task.id} api={api} close={toggleSide} notice={checkNotice}
            rerun={async signal => {
              if (!connectionRef.current || status !== "running") throw new Error("Reconnect the session before sending.");
              if (selectingCommands || agentMenu) throw new Error("Close the current menu or selection first.");
              await connectionRef.current.sendCheckedPrompt("$aw-check Run pre-commit checks. Wait for my confirmation in Checks.", signal);
            }} /> : <div><button className="secondary" onClick={toggleSide}>Close Checks</button>
              {!features.pending && <p className="empty">Update the gateway to use Checks.</p>}</div> :
          tool === "Docs" ? features.docs === 1 ?
            <DocsPanel key={task.id} taskId={task.id} api={api} close={toggleSide} request={docRequest} memory={docDraft}
              offer={offerSave ? docNotice.action : undefined} dismissOffer={() => setDocNotice(undefined)}
              consume={() => setDocRequest(undefined)} discuss={async (text, signal) => {
                if (!connectionRef.current || status !== "running") throw new Error("Reconnect the agent before sending.");
                if (selectingCommands || agentMenu) throw new Error("Close the CLI menu or finish selecting commands first.");
                await connectionRef.current.sendCheckedPrompt(text, signal);
                if (mobile) toggleSide();
              }} /> :
            <div><button className="secondary" onClick={toggleSide}>Close Docs</button>
              {!features.pending && <p className="empty">Update the gateway to use Docs.</p>}</div> :
          tool === "Notes" ? <NotesPanel key={task.id} taskId={task.id} token={token} close={toggleSide} memory={noteView} /> :
          features.pending ? <button className="secondary" onClick={toggleSide}>Close Learn</button> :
          <LearnPanel key={task.id} taskId={task.id} token={token} enabled={features.learn === 1}
            codex={task.backendId === "codex" ? { shared: !network || network === "auto", running: status === "running", sample: features.sideChat === 1 } : undefined}
            selection={selection?.text} close={toggleSide} sendToMain={task.backendId === "codex" ? undefined : (text, signal) => {
              if (!connectionRef.current || status !== "running") throw new Error("Reconnect the agent before asking Learn.");
              if (selectingCommands || agentMenu) throw new Error("Close the CLI menu or finish selecting commands first.");
              return connectionRef.current.sendCheckedPrompt(text, signal);
            }} />}
        </React.Suspense>
      </aside>}
      {visible && panel === "shell" ? <aside aria-label="Shell" className="native-project-terminal">
        {mobile && <button type="button" className="secondary mobile-close-shell" onClick={() => setPanel(undefined)}>‹ Agent CLI</button>}
        <React.Suspense fallback={null}>
          {/* Don't attach the legacy shell while the saved layout capability is still unknown. */}
          {!features.pending && <ProjectShellPanel key={task.id} task={task} token={token} enabled={features.shellPanes === 1}
            reveal={revealShell} onClose={() => setPanel(undefined)}
            maxWidth={maxShellWidth} onExpand={width => setShellWidth(Math.min(maxShellWidth, width))} />}
        </React.Suspense>
      </aside> : null}
    </div>
  );
}
