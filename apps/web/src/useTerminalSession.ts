import { apiFetch, LoginError, openSocket } from "./gatewayAuth";
import { notifyPullLinks } from "./pulls/api";
import { useEffect, useRef, useState } from "react";
import { Terminal, type ILinkHandler, type IMarker } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { mobile } from "./mobile";
import type { AttachImages, MobileTerminalKey } from "./MobileControls";
import { MAX_SESSION_IMAGE_UPLOAD_BYTES, PROMPT_CONTROL_PATTERN, SESSION_IMAGE_TYPES, TERMINAL_SCROLLBACK, TERMINAL_THEME } from "@agent-workbench/protocol";
import type { ShellLayout, ServerMessage, SessionQuestion, Task, UploadSessionImageResponse } from "@agent-workbench/protocol";
import { locateTerminalQuestions, readSessionQuestions, type TerminalQuestionEntry } from "./terminalQuestions";
import { invalidateNativeQuestionNavigation, isPassiveTerminalInput, jumpToNativeQuestion, nativeFindEditing, nativeTranscriptReading } from "./nativeTranscriptNavigation";
import { attachTerminalClipboard, type TerminalClipboardState } from "./terminalClipboard";
import { attachTerminalWheel } from "./terminalWheel";
import { attachTerminalScrollbar } from "./terminalScrollbar";
import { matchesComposer } from "./terminalShortcuts";
import { createMenuController, type AgentMenu, type MenuAction } from "./terminalMenus";
import { useActivityLookup } from "./SessionActivity";
import { claudeTranscriptViewing, jumpToClaudeQuestion } from "./nativeClaudeNavigation";
import { attachTerminalWebLinks } from "./terminalLinks";
import { createTerminalImeGuard } from "./terminalIme";
import { attachTerminalInputTrace } from "./terminalInputDiagnostics";
import { attachTerminalSelection, type TerminalTextSelection, type TerminalSelectionBox } from "./terminalSelection";
import "@xterm/xterm/css/xterm.css";

export type CheckNotice = { id: string; action: "requested" | "check" };

interface TerminalConnection {
  runCommand: (command: MenuAction) => Promise<string | undefined>;
  sendKey: (key: MobileTerminalKey) => void;
  attachImages: AttachImages;
  reconnect: () => void;
  clear: () => void;
  stop: () => void;
  focus: () => void;
  insertPrompt: (content: string, submit?: boolean, inline?: boolean) => void;
  initialPromptReady: () => boolean;
  sendCheckedPrompt: (content: string, signal: AbortSignal) => Promise<void>;
  scrollToBottom: () => void;
  updateQuestions: (questions: SessionQuestion[]) => void;
  jumpToQuestion: (id: string) => boolean | Promise<boolean>;
  setFontSize: (size: number) => void;
  copyClipboard: () => void;
  dismissClipboard: () => void;
  readInputTrace: () => string | undefined;
  startCommandSelection: (x: number, y: number) => void;
  moveCommandSelection: (x: number, y: number) => void;
  finishCommandSelection: (x: number, y: number) => boolean;
  cancelCommandSelection: () => void;
}

export function useTerminalSession({ task, token, channel, paneId, onLayout, onTaskUpdated, fontSize = 13, linkHandler, selectionActions = false }: {
  task: Task;
  token: string;
  channel: "terminal" | "shell";
  paneId?: string;
  onLayout?: (layout: ShellLayout) => void;
  onTaskUpdated?: (task: Task) => void;
  fontSize?: number;
  linkHandler?: ILinkHandler;
  selectionActions?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | undefined>(undefined);
  const working = useActivityLookup();
  const connectionRef = useRef<TerminalConnection | undefined>(undefined);
  const updateRef = useRef(onTaskUpdated);
  const layoutRef = useRef(onLayout);
  layoutRef.current = onLayout;
  const fontSizeRef = useRef(fontSize);
  const [status, setStatus] = useState("connecting");
  const [agentMenu, setAgentMenu] = useState<AgentMenu>();
  const [captureVersion, setCaptureVersion] = useState(0);
  const [cwd, setCwd] = useState(task.worktreePath);
  const [error, setError] = useState<string>();
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [questionEntries, setQuestionEntries] = useState<TerminalQuestionEntry[]>([]);
  const [clipboardState, setClipboardState] = useState<TerminalClipboardState>();
  const [selection, setSelection] = useState<TerminalTextSelection>();
  const [checkNotice, setCheckNotice] = useState<CheckNotice>();
  const [reviewNotice, setReviewNotice] = useState<{id:string}>();
  const [docNotice, setDocNotice] = useState<ServerMessage["doc"]>();
  const [textSelection, setTextSelection] = useState<TerminalTextSelection>();
  const [selectionBox, setSelectionBox] = useState<TerminalSelectionBox>();
  const [selectionError, setSelectionError] = useState<string>();
  updateRef.current = onTaskUpdated;
  fontSizeRef.current = fontSize;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    let socket: WebSocket | undefined;
    let connecting: AbortController | undefined;
    let reconnectTimer: number | undefined;
    let fontFrame: number | undefined;
    let scrollFrame: number | undefined;
    let lastAtBottom = true;
    let writes = 0;
    let hasConnected = false;
    let startExited = false;
    let reconnectDelay = 500;
    let questionTimer: number | undefined;
    let questions: SessionQuestion[] = [];
    let buildingIndex = false;
    let questionRetries = 0;
    let latestQuestionLocated = true;
    let questionSignature = "";
    let navigationVersion = 0;
    let navigation: AbortController | undefined;
    let lastInput = -Infinity;
    let navigationFind = false;
    let restoreComposerOnConnect = false;
    let linkRequest: MouseEvent | undefined;
    let linkFrame: number | undefined;
    let refreshingLinkHit = false;
    const nativeCodex = channel === "terminal" && task.backendId === "codex";
    const nativeClaude = channel === "terminal" && task.backendId === "claude";
    const questionMarkers = new Map<string, IMarker>();
    function cancelLinkRequest(): void {
      linkRequest = undefined;
      if (linkFrame !== undefined) window.cancelAnimationFrame(linkFrame);
      linkFrame = undefined;
    }
    const previewLinks: ILinkHandler | undefined = linkHandler ? {
      ...linkHandler,
      activate(event, uri, range) {
        // Let mouseup reach xterm's document-level selection cleanup. Stopping
        // propagation here would leave a drag active beneath the preview.
        event.preventDefault();
        cancelLinkRequest();
        if (terminal.rows > 1) {
          // The capture-phase hit test below has already refreshed this link.
          linkHandler.activate(event, uri, range);
          return;
        }
        linkRequest = event;
        // A one-row viewport cannot re-enter lookup from another row. In that
        // case require a fresh render result before showing a destination.
        terminal.refresh(0, terminal.rows - 1);
        linkFrame = window.requestAnimationFrame(() => {
          linkFrame = window.requestAnimationFrame(cancelLinkRequest);
        });
      },
      hover(event, uri, range) {
        linkHandler.hover?.(event, uri, range);
        if (!linkRequest) return;
        const click = linkRequest;
        cancelLinkRequest();
        if (Math.abs(event.clientX - click.clientX) <= 2 && Math.abs(event.clientY - click.clientY) <= 2) linkHandler.activate(click, uri, range);
      },
    } : undefined;
    const terminal = new Terminal({
      allowProposedApi: true,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize: fontSizeRef.current,
      scrollback: TERMINAL_SCROLLBACK,
      cursorBlink: true,
      theme: TERMINAL_THEME,
      linkHandler: previewLinks,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(container);
    terminalRef.current = terminal;
    fit.fit();
    const clipboard = attachTerminalClipboard(terminal, setClipboardState, text => selectionReader?.nativeCopy(text));
    const selectionReader = selectionActions ? attachTerminalSelection(terminal, setSelection, setSelectionBox, setSelectionError,
      clipboard.copySelection, setTextSelection) : undefined;
    const inputTrace = attachTerminalInputTrace(terminal, channel);
    const ime = createTerminalImeGuard(terminal, inputTrace?.record);
    const links = previewLinks ? attachTerminalWebLinks(terminal, previewLinks) : undefined;
    function refreshLinkHit(event: MouseEvent): void {
      if (!previewLinks || event.button !== 0 || terminal.rows < 2) return;
      const screen = terminal.element?.querySelector<HTMLElement>(".xterm-screen");
      const bounds = screen?.getBoundingClientRect();
      if (!bounds || event.clientX < bounds.left || event.clientX >= bounds.right || event.clientY < bounds.top || event.clientY >= bounds.bottom) return;
      cancelLinkRequest();
      // xterm also caches misses on a row after output changes. Re-enter its
      // public pointer lookup from another row before this real mouse press.
      // Synthetic lookup events must never become native mouse-protocol input.
      const height = bounds.height / terminal.rows;
      const otherRow = Math.floor((event.clientY - bounds.top) / height) === 0 ? 1 : 0;
      refreshingLinkHit = true;
      try {
        for (const y of [bounds.top + (otherRow + 0.5) * height, event.clientY]) screen?.dispatchEvent(new MouseEvent("mousemove", {
          bubbles: true, clientX: event.clientX, clientY: y, buttons: 0,
          ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey,
        }));
      } finally { refreshingLinkHit = false; }
    }
    if (previewLinks) terminal.element?.addEventListener("mousedown", refreshLinkHit, true);
    // The server answers mode queries once. The browser only renders the screen.
    // Handling these also avoids xterm 6's broken ESM requestMode path.
    const modeQueryHandlers = [
      terminal.parser.registerCsiHandler({ intermediates: "$", final: "p" }, () => true),
      terminal.parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, () => true),
      terminal.parser.registerOscHandler(10, (data) => data === "?"),
      terminal.parser.registerOscHandler(11, (data) => data === "?"),
    ];
    setStatus("connecting");
    setCwd(task.worktreePath);
    setError(undefined);
    setIsAtBottom(true);
    setQuestionEntries([]);
    setClipboardState(undefined);
    setTextSelection(undefined);
    setSelection(undefined);
    setSelectionBox(undefined); setSelectionError(undefined);

    function rebuildQuestionIndex(): void {
      if (questionTimer !== undefined) window.clearTimeout(questionTimer);
      questionTimer = undefined;
      if (disposed || !questions.length) return;
      if ((nativeCodex || nativeClaude) && terminal.buffer.active.type === "alternate") {
        latestQuestionLocated = true;
        setQuestionEntries(questions.map((question) => ({ ...question, available: true })));
        return;
      }
      if (terminal.buffer.active.type !== "normal") return;
      buildingIndex = true;
      for (const marker of questionMarkers.values()) marker.dispose();
      questionMarkers.clear();
      const buffer = terminal.buffer.normal;
      const locations = locateTerminalQuestions(buffer, questions, nativeClaude ? { preferShaded: false } : {});
      for (const [id, line] of locations) {
        const marker = terminal.registerMarker(line - buffer.baseY - buffer.cursorY);
        if (!marker) continue;
        questionMarkers.set(id, marker);
        marker.onDispose(() => { if (!buildingIndex && !disposed) scheduleQuestionIndex(); });
      }
      buildingIndex = false;
      latestQuestionLocated = questionMarkers.has(questions.at(-1)!.id);
      setQuestionEntries(questions.map((question) => ({ ...question, available: questionMarkers.has(question.id) })));
    }

    function scheduleQuestionIndex(): void {
      if (!disposed && questions.length && questionTimer === undefined) questionTimer = window.setTimeout(rebuildQuestionIndex, 180);
    }

    function updateScrollPosition(): void {
      scrollFrame = undefined;
      if (disposed) return;
      const buffer = terminal.buffer.active;
      const atBottom = buffer.viewportY >= buffer.baseY;
      if (atBottom !== lastAtBottom) { lastAtBottom = atBottom; setIsAtBottom(atBottom); }
    }
    function scheduleScrollPosition(): void {
      if (!disposed && scrollFrame === undefined) scrollFrame = window.requestAnimationFrame(updateScrollPosition);
    }
    // Only the project shell has an AW scroll button. Agent CLIs draw their own UI.
    const scroll = channel === "shell" ? terminal.onScroll(scheduleScrollPosition) : undefined;
    const menus = channel === "terminal" ? createMenuController(terminal, task.backendId, {
      onChange: setAgentMenu,
      input: data => send("input", { data }),
      blocked: allowWorking => disposed || socket?.readyState !== WebSocket.OPEN || writes > 0 ||
        !container.clientHeight || document.hidden || !!navigation || ime.hasPendingInput() ||
        (!allowWorking && working({ backendId: task.backendId, id: task.agentSessionId ?? task.id, taskId: task.id })),
    }) : undefined;
    const parsed = terminal.onWriteParsed(() => {
      wheel.parsed?.();
      if (!writes) menus?.parsed();
      if (scroll) scheduleScrollPosition();
      if (!latestQuestionLocated && questionRetries > 0 && questionTimer === undefined) {
        questionRetries--;
        scheduleQuestionIndex();
      }
    });
    const bufferChange = terminal.buffer.onBufferChange(() => {
      if (mobile) wheel.reset();
      if (scroll) scheduleScrollPosition();
      scheduleQuestionIndex();
    });

    function send(action: string, fields: object = {}): void {
      if (!disposed && socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: `${channel}.${action}`, taskId: task.id, paneId, ...fields }));
      }
    }

    function cancelNavigation(restoreComposer = false): void {
      menus?.cancel();
      const closeFind = restoreComposer && navigation && navigationFind;
      if (restoreComposer && navigation && nativeClaude && claudeTranscriptViewing(terminal)) send("input", { data: "\x0f" });
      navigationVersion++;
      navigation?.abort();
      navigation = undefined;
      navigationFind = false;
      invalidateNativeQuestionNavigation(terminal);
      if (closeFind) {
        if (socket?.readyState === WebSocket.OPEN) send("input", { data: "\x1b[1;5F" });
        else restoreComposerOnConnect = true;
      }
    }

    function interactiveInput(data: string, fromWheel = false): void {
      if (!fromWheel) scrollbar?.cancel();
      if (menus && (data === "\r" || data.startsWith("\x1b"))) {
        const key = data === "\r" ? menus.enterKey() : menus.navigationKey(data);
        if (!key) return;
        data = key;
      }
      // Open the waiting view before the CLI starts its review. Only inspect
      // the current row on Enter. Never store typed text or run a command here.
      if (data === "\r" && !fromWheel && channel === "terminal" && socket?.readyState === WebSocket.OPEN) {
        const buffer = terminal.buffer.active;
        const row = buffer.getLine(buffer.baseY + buffer.cursorY);
        if (row && /^\s*[›❯┃]\s*(?:照旧|提交前检查|run pre[- ]commit checks|\$aw-check)[。.!！]?\s*$/iu.test(row.translateToString(true))) {
          setCheckNotice({ id: "request-" + Date.now(), action: "requested" });
        }
      }
      // Scrolling doesn't edit the prompt or require the typing cooldown.
      if (!fromWheel) lastInput = performance.now();
      cancelLinkRequest();
      wheel.flush();
      if (mirror && !fromWheel) followCursor();
      const restoreComposer = navigation && navigationFind;
      cancelNavigation(Boolean(nativeClaude && navigation));
      // A user can type while an automatic Find is still queued. Ctrl+End
      // safely closes it before their input reaches the original composer.
      const escape = data === "\x1b" || data === "\x1b[27u";
      send("input", { data: restoreComposer ? `\x1b[1;5F${escape ? "" : data}` : data });
    }

    let mirror = false;
    // A phone sharing a desktop PTY cannot resize it. Pan just the phone's
    // view to the cursor while typing, and yield to manual scrolling.
    let following = false, cursorFrame = 0;
    function revealCursor(): void {
      cursorFrame = 0;
      if (!mirror || !following || !container?.clientHeight) return;
      const cursor = terminal.textarea?.getBoundingClientRect();
      if (!cursor) return;
      const bounds = container.getBoundingClientRect();
      if (cursor.top < bounds.top) container.scrollTop -= bounds.top - cursor.top + cursor.height;
      else if (cursor.bottom > bounds.bottom) container.scrollTop += cursor.bottom - bounds.bottom + cursor.height;
      if (cursor.left < bounds.left) container.scrollLeft -= bounds.left - cursor.left + 16;
      else if (cursor.right > bounds.right) container.scrollLeft += cursor.right - bounds.right + 16;
    }
    function followCursor(): void {
      if (!mirror || document.activeElement !== terminal.textarea) return;
      following = true;
      if (!cursorFrame) cursorFrame = requestAnimationFrame(revealCursor);
    }
    const stopFollowing = () => { following = false; };
    const cursorMove = mobile ? terminal.onCursorMove(() => { if (following) followCursor(); }) : undefined;
    // Resizing the terminal can move the input row without a cursor-move event.
    // Keep the browser's IME anchor on the newly fitted row as well.
    const cursorResize = mobile ? terminal.onResize(() => {
      if (document.activeElement === terminal.textarea) ime.syncInputPosition();
    }) : undefined;
    if (mobile) {
      terminal.textarea?.addEventListener("focus", followCursor);
      terminal.textarea?.addEventListener("blur", stopFollowing);
      container.addEventListener("touchstart", stopFollowing, { passive: true });
    }
    const wheel = attachTerminalWheel(terminal, {
      enabled: channel === "terminal",
      codex: nativeCodex,
      mirrorViewport: mobile ? () => (mirror ? container : undefined) : undefined,
      onInput: data => interactiveInput(data, true),
      onIntent: () => { scrollbar?.cancel(); if (navigation) cancelNavigation(nativeCodex); },
      onSteps: rows => scrollbar?.native?.moved(rows),
    });
    const scrollbar = channel === "terminal" && !mobile ? attachTerminalScrollbar(terminal, {
      load: nativeCodex ? signal => readSessionQuestions(task.id, token, signal) : undefined,
      scrollRows: wheel.scrollRows,
      blocked: () => !!navigation || ime.hasPendingInput() || document.hidden || socket?.readyState !== WebSocket.OPEN,
    }) : undefined;
    const input = terminal.onData((data) => {
      if (refreshingLinkHit) return;
      if (wheel.consumeInput(data)) return;
      if (writes > 0 && isTerminalReply(data)) return;
      if (!isTerminalReply(data) && !isPassiveTerminalInput(data)) interactiveInput(data);
      else send("input", { data });
    });
    terminal.attachCustomKeyEventHandler((event) => {
      if (mobile && event.type === "keydown") wheel.reset();
      if (!ime.handleKey(event)) return false;
      if (!clipboard.handleKey(event)) return false;
      const buffer = terminal.buffer.active;
      if (event.key === "Escape" && !event.isComposing && buffer.viewportY < buffer.baseY) {
        event.preventDefault();
        if (event.type === "keydown") terminal.scrollToBottom();
        return false;
      }
      if (channel !== "terminal" || !["codex", "claude", "opencode"].includes(task.backendId) || event.key !== "Enter" ||
          !event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229) return true;
      // Legacy terminal encoding loses Shift on Enter. Codex accepts CSI-u's
      // Shift+Enter; Claude accepts Ctrl+J as an unsubmitted newline.
      event.preventDefault();
      if (event.type === "keydown") interactiveInput(task.backendId === "claude" ? "\n" : "\x1b[13;2u");
      return false;
    });

    // A PTY has one grid. Background tabs must keep parsing that grid without
    // shrinking it to their own (often split-pane) viewport on every status.
    const passiveDesktop = () => !mobile && (document.hidden || !document.hasFocus());
    const hasViewport = () => !!container!.clientWidth && !!container!.clientHeight;

    function resize(): void {
      if (passiveDesktop()) return;
      wheel.reset();
      if (mirror) { followCursor(); return; }
      if (!hasViewport()) return;
      const { cols, rows } = terminal;
      const buffer = terminal.buffer.active;
      const keepBottom = mobile && document.activeElement === terminal.textarea && buffer.type === "normal" && buffer.viewportY === buffer.baseY;
      fit.fit();
      if (keepBottom && buffer.viewportY < buffer.baseY) terminal.scrollToBottom();
      if (terminal.cols !== cols || terminal.rows !== rows) cancelNavigation(true);
      send("resize", { cols: terminal.cols, rows: terminal.rows, fitViewport: !mobile });
      questionRetries = 4;
      scheduleQuestionIndex();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    // Switching tabs does not necessarily trigger ResizeObserver. Avoid
    // disturbing selection, scrolling or menus when the grid still fits.
    function refitOnReturn(): void {
      if (disposed || passiveDesktop() || !hasViewport()) return;
      const size = fit.proposeDimensions();
      if (size && (size.cols !== terminal.cols || size.rows !== terminal.rows)) resize();
    }
    if (!mobile) {
      document.addEventListener("visibilitychange", refitOnReturn);
      window.addEventListener("focus", refitOnReturn);
    }

    function retryConnection() {
      menus?.reset();
      setStatus("reconnecting");
      reconnectTimer = window.setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, 5000);
    }

    async function connect() {
      if (disposed) return;
      connecting?.abort();
      const attempt = connecting = new AbortController();
      wheel.reset();
      scrollbar?.cancel();
      cancelNavigation(true);
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      setStatus(hasConnected ? "reconnecting" : "connecting");
      menus?.reset();
      if (hasConnected) terminal.reset();
      questionRetries = 4;
      latestQuestionLocated = !questions.length;
      const flags = new URLSearchParams();
      if (mobile) flags.set("mobile", "1");
      if (channel === "shell") flags.set("shellOnly", "1");
      let current: WebSocket;
      try {
        current = await openSocket(token, flags.toString() ? "/ws?" + flags : "/ws", attempt.signal);
      } catch (error) {
        if (attempt.signal.aborted) return;
        setError(error instanceof Error ? error.message : "Could not connect to Workbench.");
        if (error instanceof LoginError) setStatus("error");
        else retryConnection();
        return;
      }
      socket = current;
      let openingSize: { cols: number; rows: number; preserveSize?: boolean } | undefined;
      current.addEventListener("open", () => {
        if (disposed || socket !== current) return;
        hasConnected = true;
        reconnectDelay = 500;
        const passiveOpen = !mobile && (passiveDesktop() || !hasViewport());
        if (!mobile && !passiveOpen) fit.fit();
        openingSize = { cols: terminal.cols, rows: terminal.rows, preserveSize: passiveOpen || undefined };
        send("open", { ...openingSize, fitViewport: !mobile && !passiveOpen, startExited: paneId ? startExited : undefined });
        startExited = false;
        if (restoreComposerOnConnect) {
          restoreComposerOnConnect = false;
          send("input", { data: "\x1b[1;5F" });
        }
        // A background pane connecting or reconnecting must not steal keyboard input.
        if (!mobile && !container!.closest('.session-pane[data-active="false"], .shell-pane[data-active="false"], [hidden]')
          && !document.activeElement?.closest(".study-notes")) terminal.focus();
      });
      current.addEventListener("message", (event) => {
        if (disposed || socket !== current) return;
        const message = JSON.parse(String(event.data)) as ServerMessage;
        if (message.type === "task.updated" && message.task?.id === task.id) updateRef.current?.(message.task);
        if (message.taskId && message.taskId !== task.id) return;
        if (message.paneId && message.paneId !== (paneId ?? "main")) return;
        if (message.type === "shell.layout" && message.shellLayout) layoutRef.current?.(message.shellLayout);
        if (message.type === "docs.notice" && channel === "terminal") {
          if (message.doc?.action === "check" && message.doc.id) setCheckNotice({ action: "check", id: message.doc.id });
          else if (message.doc?.action === "review" && message.doc.id) {
            if (message.doc.links) notifyPullLinks(task.backendId, task.agentSessionId ?? task.id, message.doc.links);
            setReviewNotice({id:message.doc.id});
          }
          else setDocNotice(message.doc);
        }
        if (message.type === "capture.ready" && channel === "terminal") setCaptureVersion(version => version + 1);
        if (message.type === `${channel}.output` && typeof message.data === "string") {
          writes++;
          terminal.write(message.data, () => { writes--; });
        }
        if (message.type === `${channel}.status` && message.terminal) {
          const { cols, rows } = message.terminal;
          const wasMirroring = mirror;
          mirror = mobile && !!message.terminal.mirror;
          if (mirror !== wasMirroring) {
            wheel.reset();
            container!.classList.toggle("terminal-mirror", mirror);
          }
          if (mirror && cols && rows) {
            if (terminal.cols !== cols || terminal.rows !== rows) {
              wheel.reset();
              cancelNavigation(true);
            }
            terminal.resize(cols, rows);
            followCursor();
          } else if (wasMirroring) {
            resize();
          } else if (cols && rows) {
            // A delayed status or another viewer can report a wider PTY than
            // this pane. Keep it inside this viewport and resize the shared
            // process too, so native input wraps at the visible right edge.
            const capacity = !passiveDesktop() && hasViewport() ? fit.proposeDimensions() : undefined;
            // A resize during launch can arrive before the PTY exists. Reconcile
            // once on attach, including tabs that regained focus while opening.
            const refit = !mobile && capacity && openingSize && (openingSize.preserveSize ||
              openingSize.cols !== capacity.cols || openingSize.rows !== capacity.rows);
            const nextCols = refit ? capacity.cols : Math.min(cols, capacity?.cols ?? cols);
            const nextRows = refit ? capacity.rows : Math.min(rows, capacity?.rows ?? rows);
            if (terminal.cols !== nextCols || terminal.rows !== nextRows) cancelNavigation(true);
            terminal.resize(nextCols, nextRows);
            // Phones only request dimensions on local resize or desktop detach.
            // Another viewer may be in the process of attaching to this PTY.
            if (!mobile && (nextCols !== cols || nextRows !== rows)) {
              send("resize", { cols: nextCols, rows: nextRows, fitViewport: !!refit });
            }
          }
          openingSize = undefined;
          setCwd(message.terminal.cwd);
          if (message.terminal.status !== "running") menus?.reset();
          setStatus(message.terminal.status);
          setError(undefined);
        }
        if (message.type === "error" && message.error) {
          setError(message.error);
          setStatus("error");
        }
      });
      current.addEventListener("error", () => {
        if (!disposed && socket === current) setStatus("reconnecting");
      });
      current.addEventListener("close", () => {
        if (disposed || socket !== current) return;
        retryConnection();
      });
    }

    async function uploadImage(image: File, signal?: AbortSignal): Promise<string> {
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
        reader.onerror = () => reject(new Error("Could not read the selected image."));
        reader.readAsDataURL(image);
      });
      signal?.throwIfAborted();
      const response = await apiFetch(token, `/api/sessions/${encodeURIComponent(task.id)}/uploads/images`, {
        method: "POST", headers: { "content-type": "application/json" }, signal,
        body: JSON.stringify({ contentBase64, fileName: image.name, mimeType: image.type }),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        throw new Error(failure?.message || "Image upload failed. Try again.");
      }
      const upload = await response.json() as UploadSessionImageResponse;
      return upload.reference;
    }

    async function pasteImage(event: ClipboardEvent): Promise<void> {
      if (channel !== "terminal") return;
      const image = [...(event.clipboardData?.items ?? [])].find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
      if (!image) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      try {
        const reference = await uploadImage(image);
        if (!disposed) terminal.paste(reference);
      } catch (failure) {
        if (!disposed) setError(failure instanceof Error ? failure.message : String(failure));
      }
    }
    const paste = (event: ClipboardEvent) => { void pasteImage(event); };
    container.addEventListener("paste", paste, true);
    async function drainOutput() {
      // A wheel gesture can enqueue another repaint while xterm drains the
      // first batch. Only wait on explicit clicks, never on normal output.
      const deadline = performance.now() + 250;
      while (!disposed && writes > 0 && performance.now() < deadline) {
        await new Promise<void>(resolve => terminal.write("", resolve));
      }
    }
    connectionRef.current = {
      async attachImages(images, signal, progress) {
        const original = socket;
        function check() {
          signal.throwIfAborted();
          if (disposed || channel !== "terminal" || original !== socket || socket?.readyState !== WebSocket.OPEN || !hasViewport())
            throw new Error("The session changed. Select your images again.");
        }
        for (const image of images) {
          if (!SESSION_IMAGE_TYPES.includes(image.type)) throw new Error("Choose a PNG, JPEG, WebP, GIF, HEIC or HEIF image.");
          if (!image.size) throw new Error("The selected image is empty.");
          if (image.size > MAX_SESSION_IMAGE_UPLOAD_BYTES)
            throw new Error(`Choose images up to ${MAX_SESSION_IMAGE_UPLOAD_BYTES / 1024 / 1024} MB each.`);
        }
        // Encode one image at a time on phones. Keep the prompt untouched until the batch is complete.
        const references: string[] = [];
        for (const image of images) {
          check();
          progress(references.length + 1);
          references.push(await uploadImage(image, signal));
        }
        check();
        const text = references.join(" ") + " ";
        if (new RegExp(PROMPT_CONTROL_PATTERN).test(text)) throw new Error("Invalid image path.");
        terminal.paste(text);
      },
      async runCommand(command) {
        // Let xterm finish the current output batch before reading the live prompt.
        if (nativeCodex && (command === "/status" || command === "/model") && writes > 0) {
          await drainOutput();
          if (writes > 0) return "Codex is still redrawing the terminal. Try again.";
        }
        if (!menus || (command !== "dismiss-models" && performance.now() - lastInput < 180)) return "Wait for the CLI to finish processing your input.";
        if (command === "preview-models" || command === "dismiss-models") {
          // Hover must not steal focus from an editor or the project Shell.
          if (command === "preview-models" && document.activeElement !== terminal.textarea && document.activeElement !== document.body) return;
          return menus.run(command);
        }
        wheel.reset();
        if (!mobile) terminal.focus();
        return menus.run(command);
      },
      sendKey: key => {
        if (disposed || socket?.readyState !== WebSocket.OPEN) return;
        wheel.reset();
        // Match the hardware Escape key when reading local scrollback.
        const buffer = terminal.buffer.active;
        if (key === "Escape" && buffer.viewportY < buffer.baseY) {
          terminal.scrollToBottom();
          return;
        }
        const cursor = terminal.modes.applicationCursorKeysMode ? "\x1bO" : "\x1b[";
        const arrow = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D" };
        ime.forgetWord();
        interactiveInput(key === "Enter" ? "\r" : key === "Escape" ? "\x1b" : cursor + arrow[key]);
      },
      startCommandSelection: (x, y) => selectionReader?.start(x, y),
      moveCommandSelection: (x, y) => selectionReader?.move(x, y),
      finishCommandSelection: (x, y) => selectionReader?.finish(x, y) ?? false,
      cancelCommandSelection: () => selectionReader?.cancel(),
      copyClipboard: clipboard.copy,
      dismissClipboard: clipboard.dismiss,
      readInputTrace: () => inputTrace?.read(),
      focus: () => terminal.focus(),
      initialPromptReady: () => lastInput === -Infinity && !writes && !navigation && !ime.hasPendingInput()
        && terminal.modes.bracketedPasteMode && matchesComposer(terminal, task.backendId),
      async sendCheckedPrompt(content, signal) {
        const original = socket, input = lastInput;
        function check() {
          if (signal.aborted || disposed || socket !== original || socket?.readyState !== WebSocket.OPEN || document.hidden)
            throw new Error("The session changed. Reopen it and try again.");
          if (working({ backendId: task.backendId, id: task.agentSessionId ?? task.id, taskId: task.id }))
            throw new Error("The agent is still working. Wait for its reply, then try again.");
          if (navigation || writes || !terminal.modes.bracketedPasteMode)
            throw new Error("The CLI is still updating. Try again when the prompt appears.");
          if (input !== lastInput || ime.hasPendingInput() || performance.now() - lastInput < 180)
            throw new Error("CLI input changed. Check your draft before trying again.");
        }
        if (!menus || new RegExp(PROMPT_CONTROL_PATTERN).test(content)) throw new Error("Invalid prompt request.");
        wheel.reset();
        if (writes) await drainOutput();
        check();
        await menus.prepareLesson();
        check();
        if (!matchesComposer(terminal, task.backendId)) throw new Error("The CLI prompt changed. Check it before trying again.");
        lastInput = performance.now();
        terminal.paste(content);
        send("input", { data: "\r" });
      },
      insertPrompt: (content, submit = false, inline = false) => {
        if (disposed || socket?.readyState !== WebSocket.OPEN) throw new Error("The terminal is not connected. Reconnect and try again.");
        if (new RegExp(PROMPT_CONTROL_PATTERN).test(content)) throw new Error("Prompts cannot contain terminal control characters.");
        // Without bracketed paste, a newline or tab could execute a shell
        // command or trigger completion instead of entering a literal draft.
        if (!terminal.modes.bracketedPasteMode) throw new Error("Safe multiline paste is not available. Try again when the terminal input is ready.");
        wheel.reset();
        lastInput = performance.now();
        const restoringFind = Boolean(navigation && navigationFind);
        const restoringClaude = Boolean(nativeClaude && navigation);
        cancelNavigation(true);
        if (!restoringClaude && nativeClaude && claudeTranscriptViewing(terminal)) send("input", { data: "\x0f" });
        if (!restoringFind && nativeCodex && (nativeFindEditing(terminal) || nativeTranscriptReading(terminal))) send("input", { data: "\x1b[1;5F" });
        terminal.scrollToBottom();
        terminal.focus();
        // Always add an extra blank first/last line, even if the saved prompt
        // already contains leading or trailing newlines. Submit only when the
        // user explicitly checked the prompt's Send with Enter option.
        terminal.paste(inline ? content : `\n${content}\n`);
        if (submit) send("input", { data: "\r" });
      },
      scrollToBottom: () => {
        wheel.reset();
        cancelNavigation();
        terminal.scrollToBottom();
        terminal.focus();
      },
      setFontSize: (size) => {
        if (terminal.options.fontSize === size) return;
        terminal.options.fontSize = size;
        resize();
        if (fontFrame !== undefined) window.cancelAnimationFrame(fontFrame);
        fontFrame = window.requestAnimationFrame(() => { if (!disposed) resize(); });
      },
      updateQuestions: (updated) => {
        const signature = JSON.stringify(updated);
        if (signature === questionSignature && latestQuestionLocated && [...questionMarkers.values()].every((marker) => !marker.isDisposed)) return;
        if (signature !== questionSignature) {
          scrollbar?.native?.index(updated);
          questionSignature = signature;
          questionRetries = 4;
          invalidateNativeQuestionNavigation(terminal);
        }
        questions = updated;
        if (!questions.length) {
          buildingIndex = true;
          for (const marker of questionMarkers.values()) marker.dispose();
          questionMarkers.clear();
          buildingIndex = false;
          setQuestionEntries([]);
          return;
        }
        rebuildQuestionIndex();
      },
      jumpToQuestion: (id) => {
        menus?.cancel();
        wheel.reset();
        if (nativeClaude && (terminal.buffer.active.type === "alternate" || !questionMarkers.has(id) || questionMarkers.get(id)?.isDisposed)) {
          navigation?.abort();
          const controller = new AbortController(); navigation = controller;
          const version = ++navigationVersion;
          terminal.focus();
          return jumpToClaudeQuestion(terminal, questions, id, (data) => send("input", { data }),
            () => !disposed && version === navigationVersion && socket?.readyState === WebSocket.OPEN, controller.signal)
            .finally(() => { if (navigation === controller) navigation = undefined; rebuildQuestionIndex(); });
        }
        if (nativeCodex && terminal.buffer.active.type === "alternate") {
          const restart = Boolean(navigation);
          navigation?.abort();
          const controller = new AbortController();
          navigation = controller;
          const version = ++navigationVersion;
          terminal.focus();
          return jumpToNativeQuestion(terminal, questions, id, (data) => {
            if (data.includes("\x1bOR")) navigationFind = true;
            else if (data === "\r" || data === "\x1b" || data.includes("\x1b[27u") || data.includes("\x1b[1;5F")) navigationFind = false;
            send("input", { data });
          }, () => !disposed && version === navigationVersion && socket?.readyState === WebSocket.OPEN, controller.signal, restart)
            .finally(() => { if (navigation === controller) { navigation = undefined; navigationFind = false; } });
        }
        if (terminal.buffer.active.type !== "normal") return false;
        if (!questionMarkers.has(id) || questionMarkers.get(id)?.isDisposed) rebuildQuestionIndex();
        const marker = questionMarkers.get(id);
        if (!marker || marker.isDisposed || marker.line < 0) return false;
        terminal.scrollToLine(Math.max(0, marker.line - 1));
        terminal.focus();
        return true;
      },
      reconnect: () => {
        startExited = true;
        wheel.reset();
        cancelNavigation(true);
        setError(undefined);
        if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) socket.close();
        else connect();
        terminal.focus();
      },
      clear: () => { wheel.reset(); cancelNavigation(true); terminal.clear(); send("clear"); terminal.focus(); },
      stop: () => { wheel.reset(); cancelNavigation(); send("stop"); },
    };
    // Reveal existing local scrollback without typing or sending keys to the CLI.
    const revealActivity = () => {
      wheel.reset();
      terminal.scrollToBottom();
      if (!mobile) terminal.focus();
    };
    if (channel === "terminal") container.addEventListener("aw-show-activity", revealActivity);
    connect();
    return () => {
      container.removeEventListener("aw-show-activity", revealActivity);
      cancelLinkRequest();
      cancelNavigation(true);
      menus?.reset();
      disposed = true;
      connecting?.abort();
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      if (fontFrame !== undefined) window.cancelAnimationFrame(fontFrame);
      if (scrollFrame !== undefined) window.cancelAnimationFrame(scrollFrame);
      if (questionTimer !== undefined) window.clearTimeout(questionTimer);
      for (const marker of questionMarkers.values()) marker.dispose();
      observer.disconnect();
      document.removeEventListener("visibilitychange", refitOnReturn);
      window.removeEventListener("focus", refitOnReturn);
      cursorMove?.dispose();
      cursorResize?.dispose();
      if (cursorFrame) cancelAnimationFrame(cursorFrame);
      terminal.textarea?.removeEventListener("focus", followCursor);
      terminal.textarea?.removeEventListener("blur", stopFollowing);
      container.removeEventListener("touchstart", stopFollowing);
      if (mirror) container.classList.remove("terminal-mirror");
      socket?.close();
      input.dispose();
      scroll?.dispose();
      parsed.dispose();
      bufferChange.dispose();
      for (const handler of modeQueryHandlers) handler.dispose();
      container.removeEventListener("paste", paste, true);
      clipboard.dispose();
      selectionReader?.dispose();
      ime.dispose();
      inputTrace?.dispose();
      links?.dispose();
      terminal.element?.removeEventListener("mousedown", refreshLinkHit, true);
      scrollbar?.dispose();
      wheel.dispose();
      terminalRef.current = undefined;
      terminal.dispose();
      connectionRef.current = undefined;
    };
  }, [task.id, task.backendId, token, channel, paneId, linkHandler, selectionActions, working]);

  useEffect(() => { connectionRef.current?.setFontSize(fontSize); }, [fontSize]);

  return { containerRef, terminalRef, connectionRef, status, agentMenu, captureVersion, checkNotice, reviewNotice, docNotice, setDocNotice, cwd, error, isAtBottom, questionEntries, clipboardState, selection, textSelection, setTextSelection, selectionBox, selectionError };
}

function isTerminalReply(data: string): boolean {
  return /^\x1b(?:\[[?>=]?[\d;:]*(?:[cnRt]|\$y)|\][^\x07]*(?:\x07|\x1b\\)|P[\s\S]*\x1b\\)$/.test(data);
}
