import type {
  ServerMessage,
  SessionQuestion,
  ShellLayout,
  Task,
  UploadSessionImageResponse,
} from "@agent-workbench/protocol";
import {
  PROMPT_CONTROL_PATTERN,
  TERMINAL_SCROLLBACK,
  TERMINAL_THEME,
} from "@agent-workbench/protocol";
import { FitAddon } from "@xterm/addon-fit";
import { type ILinkHandler, type IMarker, Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "./auth";
import { matchesComposer } from "./composerDetection";
import { LoginError, openSocket } from "./gatewayAuth";
import { claudeTranscriptViewing, jumpToClaudeQuestion } from "./nativeClaudeNavigation";
import {
  invalidateNativeQuestionNavigation,
  isPassiveTerminalInput,
  jumpToNativeQuestion,
  nativeFindEditing,
  nativeTranscriptReading,
} from "./nativeTranscriptNavigation";
import { useActivityLookup } from "./SessionActivity";
import { attachTerminalClipboard, type TerminalClipboardState } from "./terminalClipboard";
import { createTerminalImeGuard } from "./terminalIme";
import { attachTerminalInputTrace } from "./terminalInputDiagnostics";
import { attachTerminalWebLinks } from "./terminalLinks";
import { locateTerminalQuestions, type TerminalQuestionEntry } from "./terminalQuestions";
import {
  attachTerminalSelection,
  type TerminalSelectionBox,
  type TerminalTextSelection,
} from "./terminalSelection";
import { attachTerminalWheel } from "./terminalWheel";
import "@xterm/xterm/css/xterm.css";

interface TerminalConnection {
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

export function useTerminalSession({
  task,
  token,
  channel,
  paneId,
  onLayout,
  onTaskUpdated,
  fontSize = 13,
  linkHandler,
  selectionActions = false,
}: {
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
  const worktreePathRef = useRef(task.worktreePath);
  const agentSessionIdRef = useRef(task.agentSessionId);
  const [status, setStatus] = useState("connecting");
  const [cwd, setCwd] = useState(task.worktreePath);
  const [error, setError] = useState<string>();
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [questionEntries, setQuestionEntries] = useState<TerminalQuestionEntry[]>([]);
  const [clipboardState, setClipboardState] = useState<TerminalClipboardState>();
  const [selection, setSelection] = useState<TerminalTextSelection>();
  const [selectionBox, setSelectionBox] = useState<TerminalSelectionBox>();
  const [selectionError, setSelectionError] = useState<string>();
  const [captureVersion, setCaptureVersion] = useState(0);
  updateRef.current = onTaskUpdated;
  fontSizeRef.current = fontSize;
  worktreePathRef.current = task.worktreePath;
  agentSessionIdRef.current = task.agentSessionId;

  useEffect(() => {
    const currentContainer = containerRef.current;
    if (!currentContainer) return;
    const container: HTMLDivElement = currentContainer;
    let disposed = false;
    let socket: WebSocket | undefined;
    let connecting: AbortController | undefined;
    let reconnectTimer: number | undefined;
    let fontFrame: number | undefined;
    let scrollFrame: number | undefined;
    let lastAtBottom = true;
    let writes = 0;
    let lastInput = -Infinity;
    let hasConnected = false;
    let startExited = false;
    let reconnectDelay = 500;
    let reconnectBlocked = false;
    let questionTimer: number | undefined;
    let questions: SessionQuestion[] = [];
    let buildingIndex = false;
    let questionRetries = 0;
    let latestQuestionLocated = true;
    let questionSignature = "";
    let navigationVersion = 0;
    let navigation: AbortController | undefined;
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
    const previewLinks: ILinkHandler | undefined = linkHandler
      ? {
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
            if (
              Math.abs(event.clientX - click.clientX) <= 2 &&
              Math.abs(event.clientY - click.clientY) <= 2
            )
              linkHandler.activate(click, uri, range);
          },
        }
      : undefined;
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
    const clipboard = attachTerminalClipboard(terminal, setClipboardState);
    const selectionReader = selectionActions
      ? attachTerminalSelection(
          terminal,
          setSelection,
          setSelectionBox,
          setSelectionError,
          clipboard.copySelection,
        )
      : undefined;
    const inputTrace = attachTerminalInputTrace(terminal, channel);
    const ime = createTerminalImeGuard(terminal, inputTrace?.record);
    const links = previewLinks ? attachTerminalWebLinks(terminal, previewLinks) : undefined;
    function refreshLinkHit(event: MouseEvent): void {
      if (!previewLinks || event.button !== 0 || terminal.rows < 2) return;
      const screen = terminal.element?.querySelector<HTMLElement>(".xterm-screen");
      const bounds = screen?.getBoundingClientRect();
      if (
        !bounds ||
        event.clientX < bounds.left ||
        event.clientX >= bounds.right ||
        event.clientY < bounds.top ||
        event.clientY >= bounds.bottom
      )
        return;
      cancelLinkRequest();
      // xterm also caches misses on a row after output changes. Re-enter its
      // public pointer lookup from another row before this real mouse press.
      // Synthetic lookup events must never become native mouse-protocol input.
      const height = bounds.height / terminal.rows;
      const otherRow = Math.floor((event.clientY - bounds.top) / height) === 0 ? 1 : 0;
      refreshingLinkHit = true;
      try {
        for (const y of [bounds.top + (otherRow + 0.5) * height, event.clientY])
          screen?.dispatchEvent(
            new MouseEvent("mousemove", {
              bubbles: true,
              clientX: event.clientX,
              clientY: y,
              buttons: 0,
              ctrlKey: event.ctrlKey,
              altKey: event.altKey,
              shiftKey: event.shiftKey,
              metaKey: event.metaKey,
            }),
          );
      } finally {
        refreshingLinkHit = false;
      }
    }
    if (previewLinks) terminal.element?.addEventListener("mousedown", refreshLinkHit, true);
    // The server answers mode queries once. The browser only renders the screen.
    // Handling these also avoids xterm 6's broken ESM requestMode path.
    const modeQueryHandlers = [
      terminal.parser.registerCsiHandler({ intermediates: "$", final: "p" }, () => true),
      terminal.parser.registerCsiHandler(
        { prefix: "?", intermediates: "$", final: "p" },
        () => true,
      ),
      terminal.parser.registerOscHandler(10, (data) => data === "?"),
      terminal.parser.registerOscHandler(11, (data) => data === "?"),
    ];
    setStatus("connecting");
    setCwd(worktreePathRef.current);
    setError(undefined);
    setIsAtBottom(true);
    setQuestionEntries([]);
    setClipboardState(undefined);
    setSelection(undefined);
    setSelectionBox(undefined);
    setSelectionError(undefined);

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
      const locations = locateTerminalQuestions(
        buffer,
        questions,
        nativeClaude ? { preferShaded: false } : {},
      );
      for (const [id, line] of locations) {
        const marker = terminal.registerMarker(line - buffer.baseY - buffer.cursorY);
        if (!marker) continue;
        questionMarkers.set(id, marker);
        marker.onDispose(() => {
          if (!buildingIndex && !disposed) scheduleQuestionIndex();
        });
      }
      buildingIndex = false;
      const lastQuestion = questions.at(-1);
      latestQuestionLocated = lastQuestion ? questionMarkers.has(lastQuestion.id) : true;
      setQuestionEntries(
        questions.map((question) => ({ ...question, available: questionMarkers.has(question.id) })),
      );
    }

    function scheduleQuestionIndex(): void {
      if (!disposed && questions.length && questionTimer === undefined)
        questionTimer = window.setTimeout(rebuildQuestionIndex, 180);
    }

    function updateScrollPosition(): void {
      scrollFrame = undefined;
      if (disposed) return;
      const buffer = terminal.buffer.active;
      let atBottom = buffer.viewportY >= buffer.baseY;
      if (nativeCodex && buffer.type === "alternate") {
        atBottom = !nativeTranscriptReading(terminal);
        // Most output is produced while following the latest response. Avoid a
        // whole-screen text allocation for every parsed chunk in that case.
        if (!atBottom)
          for (let row = terminal.rows - 1; row >= 0; row--) {
            if (buffer.getLine(row)?.translateToString(true).includes("↓ Back to bottom")) {
              atBottom = true;
              break;
            }
          }
      }
      if (nativeClaude && buffer.type === "alternate")
        atBottom = !claudeTranscriptViewing(terminal);
      if (atBottom !== lastAtBottom) {
        lastAtBottom = atBottom;
        setIsAtBottom(atBottom);
      }
    }
    function scheduleScrollPosition(): void {
      if (!disposed && scrollFrame === undefined)
        scrollFrame = window.requestAnimationFrame(updateScrollPosition);
    }
    const scroll = terminal.onScroll(scheduleScrollPosition);
    const parsed = terminal.onWriteParsed(() => {
      scheduleScrollPosition();
      if (!latestQuestionLocated && questionRetries > 0 && questionTimer === undefined) {
        questionRetries--;
        scheduleQuestionIndex();
      }
    });
    const bufferChange = terminal.buffer.onBufferChange(() => {
      scheduleScrollPosition();
      scheduleQuestionIndex();
    });

    function send(action: string, fields: object = {}): void {
      if (!disposed && socket?.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({ type: `${channel}.${action}`, taskId: task.id, paneId, ...fields }),
        );
      }
    }

    function cancelNavigation(restoreComposer = false): void {
      const closeFind = restoreComposer && navigation && navigationFind;
      if (restoreComposer && navigation && nativeClaude && claudeTranscriptViewing(terminal))
        send("input", { data: "\x0f" });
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

    function interactiveInput(data: string): void {
      cancelLinkRequest();
      wheel.flush();
      const restoreComposer = navigation && navigationFind;
      cancelNavigation(Boolean(nativeClaude && navigation));
      // A user can type while an automatic Find is still queued. Ctrl+End
      // safely closes it before their input reaches the original composer.
      const isEscape = data === "\x1b" || data === "\x1b[27u";
      send("input", { data: restoreComposer ? `\x1b[1;5F${isEscape ? "" : data}` : data });
    }

    const wheel = attachTerminalWheel(terminal, {
      enabled: channel === "terminal",
      onInput: interactiveInput,
      onIntent: () => {
        if (navigation) cancelNavigation(nativeCodex);
      },
    });
    const input = terminal.onData((data) => {
      if (refreshingLinkHit) return;
      if (wheel.consumeInput(data)) return;
      if (writes > 0 && isTerminalReply(data)) return;
      if (!isTerminalReply(data) && !isPassiveTerminalInput(data)) interactiveInput(data);
      else send("input", { data });
    });
    terminal.attachCustomKeyEventHandler((event) => {
      if (!ime.handleKey(event)) return false;
      if (!clipboard.handleKey(event)) return false;
      const buffer = terminal.buffer.active;
      if (event.key === "Escape" && !event.isComposing && buffer.viewportY < buffer.baseY) {
        event.preventDefault();
        if (event.type === "keydown") terminal.scrollToBottom();
        return false;
      }
      if (
        channel !== "terminal" ||
        !["codex", "claude", "opencode", "hermes"].includes(task.backendId) ||
        event.key !== "Enter" ||
        !event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        event.keyCode === 229
      )
        return true;
      // Legacy terminal encoding loses Shift on Enter. Codex, OpenCode and Mad Hermes
      // accept CSI-u's Shift+Enter; Claude accepts Ctrl+J as an unsubmitted newline.
      event.preventDefault();
      if (event.type === "keydown")
        interactiveInput(task.backendId === "claude" ? "\n" : "\x1b[13;2u");
      return false;
    });

    function resize(): void {
      if (container.clientWidth === 0 || container.clientHeight === 0) return;
      wheel.reset();
      const { cols, rows } = terminal;
      fit.fit();
      if (terminal.cols !== cols || terminal.rows !== rows) cancelNavigation(true);
      send("resize", { cols: terminal.cols, rows: terminal.rows });
      questionRetries = 4;
      scheduleQuestionIndex();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    async function drainOutput(): Promise<void> {
      // A wheel gesture can enqueue another repaint while xterm drains the
      // first batch. Only wait on explicit clicks, never on normal output.
      const deadline = performance.now() + 250;
      while (!disposed && writes > 0 && performance.now() < deadline) {
        await new Promise<void>((resolve) => terminal.write("", resolve));
      }
    }

    function retryConnection(): void {
      setStatus("reconnecting");
      reconnectTimer = window.setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, 5000);
    }

    async function connect(): Promise<void> {
      if (disposed || reconnectBlocked) return;
      connecting?.abort();
      const attempt = new AbortController();
      connecting = attempt;
      wheel.reset();
      cancelNavigation(true);
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      setStatus(hasConnected ? "reconnecting" : "connecting");
      if (hasConnected) terminal.reset();
      questionRetries = 4;
      latestQuestionLocated = !questions.length;
      // Exchange the bearer for a single-use WebSocket ticket so the gateway
      // token never appears in a connection URL.
      const flags = new URLSearchParams();
      if (channel === "shell") flags.set("shellOnly", "1");
      let current: WebSocket;
      try {
        current = await openSocket(
          token,
          flags.toString() ? `/ws?${flags}` : "/ws",
          attempt.signal,
        );
      } catch (error) {
        if (attempt.signal.aborted) return;
        setError(error instanceof Error ? error.message : "Could not connect to Workbench.");
        if (error instanceof LoginError) setStatus("error");
        else retryConnection();
        return;
      }
      socket = current;
      current.addEventListener("open", () => {
        if (disposed || socket !== current) return;
        hasConnected = true;
        reconnectDelay = 500;
        send("open", {
          cols: terminal.cols,
          rows: terminal.rows,
          startExited: paneId ? startExited : undefined,
        });
        startExited = false;
        if (restoreComposerOnConnect) {
          restoreComposerOnConnect = false;
          send("input", { data: "\x1b[1;5F" });
        }
        // A background pane connecting or reconnecting must not steal keyboard input.
        if (
          !container.closest(
            '.session-pane[data-active="false"], .shell-pane[data-active="false"], [hidden]',
          )
        )
          terminal.focus();
      });
      current.addEventListener("message", (event) => {
        if (disposed || socket !== current) return;
        let message: ServerMessage;
        try {
          message = JSON.parse(String(event.data)) as ServerMessage;
        } catch {
          return;
        }
        if (message.type === "task.updated" && message.task?.id === task.id)
          updateRef.current?.(message.task);
        if (message.taskId && message.taskId !== task.id) return;
        if (message.paneId && message.paneId !== (paneId ?? "main")) return;
        if (message.type === "shell.layout" && message.shellLayout)
          layoutRef.current?.(message.shellLayout);
        if (message.type === "capture.ready") setCaptureVersion((value) => value + 1);
        if (message.type === `${channel}.output` && typeof message.data === "string") {
          writes++;
          terminal.write(message.data, () => {
            writes--;
          });
        }
        if (message.type === `${channel}.status` && message.terminal) {
          const { cols, rows } = message.terminal;
          if (cols && rows) {
            // A delayed status or another viewer can report a wider PTY than
            // this pane. Keep it inside this viewport and resize the shared
            // process too, so native input wraps at the visible right edge.
            const capacity =
              container.clientWidth > 0 && container.clientHeight > 0
                ? fit.proposeDimensions()
                : undefined;
            const nextCols = Math.min(cols, capacity?.cols ?? cols);
            const nextRows = Math.min(rows, capacity?.rows ?? rows);
            if (terminal.cols !== nextCols || terminal.rows !== nextRows) cancelNavigation(true);
            terminal.resize(nextCols, nextRows);
            if (nextCols !== cols || nextRows !== rows)
              send("resize", { cols: nextCols, rows: nextRows });
          }
          setCwd(message.terminal.cwd);
          setStatus(message.terminal.status);
          setError(undefined);
        }
        if (message.type === "error" && message.error) {
          setError(message.error);
          setStatus("error");
        }
      });
      current.addEventListener("error", () => {
        if (!disposed && socket === current && !reconnectBlocked) setStatus("reconnecting");
      });
      current.addEventListener("close", (event) => {
        if (disposed || socket !== current) return;
        if (event.code === 1008) {
          reconnectBlocked = true;
          if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
          setStatus("error");
          setError(
            `Terminal connection rejected: ${event.reason || "Unauthorized access token, host, or origin"}. Correct access and select Reconnect.`,
          );
          return;
        }
        retryConnection();
      });
    }

    async function pasteImage(event: ClipboardEvent): Promise<void> {
      if (channel !== "terminal") return;
      const image = [...(event.clipboardData?.items ?? [])]
        .find((item) => item.kind === "file" && item.type.startsWith("image/"))
        ?.getAsFile();
      if (!image) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      try {
        const contentBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
          reader.onerror = reject;
          reader.readAsDataURL(image);
        });
        const response = await apiFetch(
          `/api/sessions/${task.id}/uploads/images`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ contentBase64, fileName: image.name, mimeType: image.type }),
          },
          token,
        );
        if (!response.ok) throw new Error(await response.text());
        const upload = (await response.json()) as UploadSessionImageResponse;
        if (!disposed) terminal.paste(upload.reference);
      } catch (failure) {
        if (!disposed) setError(failure instanceof Error ? failure.message : String(failure));
      }
    }
    const paste = (event: ClipboardEvent) => {
      void pasteImage(event);
    };
    container.addEventListener("paste", paste, true);
    connectionRef.current = {
      startCommandSelection: (x, y) => selectionReader?.start(x, y),
      moveCommandSelection: (x, y) => selectionReader?.move(x, y),
      finishCommandSelection: (x, y) => selectionReader?.finish(x, y) ?? false,
      cancelCommandSelection: () => selectionReader?.cancel(),
      copyClipboard: clipboard.copy,
      dismissClipboard: clipboard.dismiss,
      readInputTrace: () => inputTrace?.read(),
      focus: () => terminal.focus(),
      initialPromptReady: () =>
        lastInput === -Infinity &&
        !writes &&
        !navigation &&
        !ime.hasPendingInput() &&
        terminal.modes.bracketedPasteMode &&
        matchesComposer(terminal, task.backendId),
      async sendCheckedPrompt(content, signal) {
        const original = socket,
          input = lastInput;
        function check() {
          if (
            signal.aborted ||
            disposed ||
            socket !== original ||
            socket?.readyState !== WebSocket.OPEN ||
            document.hidden
          )
            throw new Error("The session changed. Reopen it and try again.");
          if (
            working({
              backendId: task.backendId,
              id: agentSessionIdRef.current ?? task.id,
              taskId: task.id,
            })
          )
            throw new Error("The agent is still working. Wait for its reply, then try again.");
          if (navigation || writes || !terminal.modes.bracketedPasteMode)
            throw new Error("The CLI is still updating. Try again when the prompt appears.");
          if (input !== lastInput || ime.hasPendingInput() || performance.now() - lastInput < 180)
            throw new Error("CLI input changed. Check your draft before trying again.");
        }
        if (new RegExp(PROMPT_CONTROL_PATTERN).test(content))
          throw new Error("Invalid prompt request.");
        wheel.reset();
        if (writes) await drainOutput();
        check();
        if (!matchesComposer(terminal, task.backendId))
          throw new Error("The CLI prompt changed. Check it before trying again.");
        lastInput = performance.now();
        terminal.paste(content);
        send("input", { data: "\r" });
      },
      insertPrompt: (content, submit = false, inline = false) => {
        if (disposed || socket?.readyState !== WebSocket.OPEN)
          throw new Error("The terminal is not connected. Reconnect and try again.");
        if (new RegExp(PROMPT_CONTROL_PATTERN).test(content))
          throw new Error("Prompts cannot contain terminal control characters.");
        // Without bracketed paste, a newline or tab could execute a shell
        // command or trigger completion instead of entering a literal draft.
        if (!terminal.modes.bracketedPasteMode)
          throw new Error(
            "Safe multiline paste is not available. Try again when the terminal input is ready.",
          );
        wheel.reset();
        lastInput = performance.now();
        const restoringFind = Boolean(navigation && navigationFind);
        const restoringClaude = Boolean(nativeClaude && navigation);
        cancelNavigation(true);
        if (!restoringClaude && nativeClaude && claudeTranscriptViewing(terminal))
          send("input", { data: "\x0f" });
        if (
          !restoringFind &&
          nativeCodex &&
          (nativeFindEditing(terminal) || nativeTranscriptReading(terminal))
        )
          send("input", { data: "\x1b[1;5F" });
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
        if (nativeClaude && claudeTranscriptViewing(terminal)) send("input", { data: "\x0f" });
        else if ((nativeCodex || nativeClaude) && terminal.buffer.active.type === "alternate")
          send("input", { data: "\x1b[1;5F" });
        else terminal.scrollToBottom();
        terminal.focus();
      },
      setFontSize: (size) => {
        if (terminal.options.fontSize === size) return;
        terminal.options.fontSize = size;
        resize();
        if (fontFrame !== undefined) window.cancelAnimationFrame(fontFrame);
        fontFrame = window.requestAnimationFrame(() => {
          if (!disposed) resize();
        });
      },
      updateQuestions: (updated) => {
        const signature = JSON.stringify(updated);
        if (
          signature === questionSignature &&
          latestQuestionLocated &&
          [...questionMarkers.values()].every((marker) => !marker.isDisposed)
        )
          return;
        if (signature !== questionSignature) {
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
        wheel.reset();
        if (
          nativeClaude &&
          (terminal.buffer.active.type === "alternate" ||
            !questionMarkers.has(id) ||
            questionMarkers.get(id)?.isDisposed)
        ) {
          navigation?.abort();
          const controller = new AbortController();
          navigation = controller;
          const version = ++navigationVersion;
          terminal.focus();
          return jumpToClaudeQuestion(
            terminal,
            questions,
            id,
            (data) => send("input", { data }),
            () =>
              !disposed && version === navigationVersion && socket?.readyState === WebSocket.OPEN,
            controller.signal,
          ).finally(() => {
            if (navigation === controller) navigation = undefined;
            rebuildQuestionIndex();
          });
        }
        if (nativeCodex && terminal.buffer.active.type === "alternate") {
          const restart = Boolean(navigation);
          navigation?.abort();
          const controller = new AbortController();
          navigation = controller;
          const version = ++navigationVersion;
          terminal.focus();
          return jumpToNativeQuestion(
            terminal,
            questions,
            id,
            (data) => {
              if (data.includes("\x1bOR")) navigationFind = true;
              else if (
                data === "\r" ||
                data === "\x1b" ||
                data.includes("\x1b[27u") ||
                data.includes("\x1b[1;5F")
              )
                navigationFind = false;
              send("input", { data });
            },
            () =>
              !disposed && version === navigationVersion && socket?.readyState === WebSocket.OPEN,
            controller.signal,
            restart,
          ).finally(() => {
            if (navigation === controller) {
              navigation = undefined;
              navigationFind = false;
            }
          });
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
        reconnectBlocked = false;
        reconnectDelay = 500;
        setError(undefined);
        if (
          socket &&
          (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
        )
          socket.close();
        else connect();
        terminal.focus();
      },
      clear: () => {
        wheel.reset();
        cancelNavigation(true);
        terminal.clear();
        send("clear");
        terminal.focus();
      },
      stop: () => {
        wheel.reset();
        cancelNavigation();
        send("stop");
      },
    };
    // Reveal existing local scrollback without typing or sending keys to the CLI.
    const revealActivity = () => {
      wheel.reset();
      terminal.scrollToBottom();
      if (!window.matchMedia("(max-width: 720px)").matches) terminal.focus();
    };
    if (channel === "terminal") container.addEventListener("aw-show-activity", revealActivity);
    void connect();
    return () => {
      container.removeEventListener("aw-show-activity", revealActivity);
      cancelLinkRequest();
      cancelNavigation(true);
      disposed = true;
      connecting?.abort();
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      if (fontFrame !== undefined) window.cancelAnimationFrame(fontFrame);
      if (scrollFrame !== undefined) window.cancelAnimationFrame(scrollFrame);
      if (questionTimer !== undefined) window.clearTimeout(questionTimer);
      for (const marker of questionMarkers.values()) marker.dispose();
      observer.disconnect();
      socket?.close();
      input.dispose();
      scroll.dispose();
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
      wheel.dispose();
      terminalRef.current = undefined;
      terminal.dispose();
      connectionRef.current = undefined;
    };
  }, [task.id, task.backendId, token, channel, paneId, linkHandler, selectionActions, working]);

  useEffect(() => {
    connectionRef.current?.setFontSize(fontSize);
  }, [fontSize]);

  return {
    containerRef,
    terminalRef,
    connectionRef,
    status,
    cwd,
    error,
    isAtBottom,
    questionEntries,
    clipboardState,
    selection,
    selectionBox,
    selectionError,
    captureVersion,
  };
}

function isTerminalReply(data: string): boolean {
  if (!data.startsWith("\x1b")) return false;
  const body = data.slice(1);
  if (body.startsWith("[")) {
    return /^[?>=]?[\d;:]*(?:[cnRt]|\$y)$/.test(body.slice(1));
  }
  if (body.startsWith("]")) {
    const osc = body.slice(1);
    if (osc.endsWith("\x07")) return !osc.slice(0, -1).includes("\x07");
    if (osc.endsWith("\x1b\\")) return !osc.slice(0, -2).includes("\x07");
    return false;
  }
  if (body.startsWith("P")) {
    return body.slice(1).endsWith("\x1b\\");
  }
  return false;
}
