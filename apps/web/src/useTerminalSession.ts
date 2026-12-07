import { useEffect, useRef, useState } from "react";
import { Terminal, type IMarker } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { TERMINAL_SCROLLBACK, TERMINAL_THEME } from "@agent-workbench/protocol";
import type { ServerMessage, SessionQuestion, Task, UploadSessionImageResponse } from "@agent-workbench/protocol";
import { locateTerminalQuestions, type TerminalQuestionEntry } from "./terminalQuestions";
import "@xterm/xterm/css/xterm.css";

interface TerminalConnection {
  reconnect: () => void;
  clear: () => void;
  stop: () => void;
  focus: () => void;
  scrollToBottom: () => void;
  updateQuestions: (questions: SessionQuestion[]) => void;
  jumpToQuestion: (id: string) => boolean;
  setFontSize: (size: number) => void;
}

export function useTerminalSession({ task, token, channel, onTaskUpdated, fontSize = 13 }: {
  task: Task;
  token: string;
  channel: "terminal" | "shell";
  onTaskUpdated?: (task: Task) => void;
  fontSize?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const connectionRef = useRef<TerminalConnection | undefined>(undefined);
  const updateRef = useRef(onTaskUpdated);
  const fontSizeRef = useRef(fontSize);
  const [status, setStatus] = useState("connecting");
  const [cwd, setCwd] = useState(task.worktreePath);
  const [error, setError] = useState<string>();
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [questionEntries, setQuestionEntries] = useState<TerminalQuestionEntry[]>([]);
  updateRef.current = onTaskUpdated;
  fontSizeRef.current = fontSize;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    let socket: WebSocket | undefined;
    let reconnectTimer: number | undefined;
    let fontFrame: number | undefined;
    let writes = 0;
    let hasConnected = false;
    let reconnectDelay = 500;
    let questionTimer: number | undefined;
    let questions: SessionQuestion[] = [];
    let buildingIndex = false;
    let questionRetries = 0;
    let latestQuestionLocated = true;
    let questionSignature = "";
    const questionMarkers = new Map<string, IMarker>();
    const terminal = new Terminal({
      allowProposedApi: true,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize: fontSizeRef.current,
      scrollback: TERMINAL_SCROLLBACK,
      cursorBlink: true,
      theme: TERMINAL_THEME,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(container);
    fit.fit();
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

    function rebuildQuestionIndex(): void {
      if (questionTimer !== undefined) window.clearTimeout(questionTimer);
      questionTimer = undefined;
      if (disposed || !questions.length || terminal.buffer.active.type !== "normal") return;
      buildingIndex = true;
      for (const marker of questionMarkers.values()) marker.dispose();
      questionMarkers.clear();
      const buffer = terminal.buffer.normal;
      const locations = locateTerminalQuestions(buffer, questions);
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
      if (disposed) return;
      const buffer = terminal.buffer.active;
      setIsAtBottom(buffer.viewportY >= buffer.baseY);
    }
    const scroll = terminal.onScroll(updateScrollPosition);
    const parsed = terminal.onWriteParsed(() => {
      updateScrollPosition();
      if (!latestQuestionLocated && questionRetries > 0 && questionTimer === undefined) {
        questionRetries--;
        scheduleQuestionIndex();
      }
    });
    const bufferChange = terminal.buffer.onBufferChange(() => { updateScrollPosition(); scheduleQuestionIndex(); });

    function send(action: string, fields: object = {}): void {
      if (!disposed && socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: `${channel}.${action}`, taskId: task.id, ...fields }));
      }
    }

    const input = terminal.onData((data) => {
      if (writes > 0 && isTerminalReply(data)) return;
      send("input", { data });
    });
    terminal.attachCustomKeyEventHandler((event) => {
      const buffer = terminal.buffer.active;
      if (event.key === "Escape" && !event.isComposing && buffer.viewportY < buffer.baseY) {
        event.preventDefault();
        if (event.type === "keydown") terminal.scrollToBottom();
        return false;
      }
      if (channel !== "terminal" || task.backendId !== "codex" || event.key !== "Enter" ||
          !event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229) return true;
      // Legacy terminal encoding loses Shift on Enter. Codex understands CSI-u's
      // explicit Shift+Enter, so this inserts a newline rather than submitting.
      event.preventDefault();
      if (event.type === "keydown") send("input", { data: "\x1b[13;2u" });
      return false;
    });

    function resize(): void {
      if (container!.clientWidth === 0 || container!.clientHeight === 0) return;
      fit.fit();
      send("resize", { cols: terminal.cols, rows: terminal.rows });
      questionRetries = 4;
      scheduleQuestionIndex();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    function connect(): void {
      if (disposed) return;
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      setStatus(hasConnected ? "reconnecting" : "connecting");
      if (hasConnected) terminal.reset();
      questionRetries = 4;
      latestQuestionLocated = !questions.length;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const current = new WebSocket(`${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`);
      socket = current;
      current.addEventListener("open", () => {
        if (disposed || socket !== current) return;
        hasConnected = true;
        reconnectDelay = 500;
        send("open", { cols: terminal.cols, rows: terminal.rows });
        terminal.focus();
      });
      current.addEventListener("message", (event) => {
        if (disposed || socket !== current) return;
        const message = JSON.parse(String(event.data)) as ServerMessage;
        if (message.type === "task.updated" && message.task?.id === task.id) updateRef.current?.(message.task);
        if (message.taskId && message.taskId !== task.id) return;
        if (message.type === `${channel}.output` && typeof message.data === "string") {
          writes++;
          terminal.write(message.data, () => { writes--; });
        }
        if (message.type === `${channel}.status` && message.terminal) {
          const { cols, rows } = message.terminal;
          if (cols && rows) terminal.resize(cols, rows);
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
        if (!disposed && socket === current) setStatus("reconnecting");
      });
      current.addEventListener("close", () => {
        if (disposed || socket !== current) return;
        setStatus("reconnecting");
        reconnectTimer = window.setTimeout(connect, reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 2, 5000);
      });
    }

    async function pasteImage(event: ClipboardEvent): Promise<void> {
      if (channel !== "terminal") return;
      const image = [...(event.clipboardData?.items ?? [])].find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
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
        const response = await fetch(`/api/sessions/${task.id}/uploads/images?token=${encodeURIComponent(token)}`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ contentBase64, fileName: image.name, mimeType: image.type }),
        });
        if (!response.ok) throw new Error(await response.text());
        const upload = await response.json() as UploadSessionImageResponse;
        if (!disposed) terminal.paste(upload.reference);
      } catch (failure) {
        if (!disposed) setError(failure instanceof Error ? failure.message : String(failure));
      }
    }
    const paste = (event: ClipboardEvent) => { void pasteImage(event); };
    container.addEventListener("paste", paste, true);
    connectionRef.current = {
      focus: () => terminal.focus(),
      scrollToBottom: () => { terminal.scrollToBottom(); terminal.focus(); },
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
        if (signature !== questionSignature) { questionSignature = signature; questionRetries = 4; }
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
        if (terminal.buffer.active.type !== "normal") return false;
        if (!questionMarkers.has(id) || questionMarkers.get(id)?.isDisposed) rebuildQuestionIndex();
        const marker = questionMarkers.get(id);
        if (!marker || marker.isDisposed || marker.line < 0) return false;
        terminal.scrollToLine(Math.max(0, marker.line - 1));
        terminal.focus();
        return true;
      },
      reconnect: () => {
        setError(undefined);
        if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) socket.close();
        else connect();
        terminal.focus();
      },
      clear: () => { terminal.clear(); send("clear"); terminal.focus(); },
      stop: () => send("stop"),
    };
    connect();
    return () => {
      disposed = true;
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      if (fontFrame !== undefined) window.cancelAnimationFrame(fontFrame);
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
      terminal.dispose();
      connectionRef.current = undefined;
    };
  }, [task.id, task.backendId, token, channel]);

  useEffect(() => { connectionRef.current?.setFontSize(fontSize); }, [fontSize]);

  return { containerRef, connectionRef, status, cwd, error, isAtBottom, questionEntries };
}

function isTerminalReply(data: string): boolean {
  return /^\x1b(?:\[[?>=]?[\d;:]*(?:[cnRt]|\$y)|\][^\x07]*(?:\x07|\x1b\\)|P[\s\S]*\x1b\\)$/.test(data);
}
