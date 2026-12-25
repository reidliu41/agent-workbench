import {
  SHELL_SELECTION_LIMIT,
  type ShellPane,
  type ShellSelectionTarget,
} from "@agent-workbench/protocol";
import { Alert, Button, Textarea } from "@madronis/react";
import type React from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "./auth";
import { lastShell } from "./shellFocus";
import type { TerminalTextSelection } from "./terminalSelection";

export function TerminalShellAction({
  sessionId,
  sessionTitle,
  token,
  selection,
  onOpenShell,
  onFocusTerminal,
  onDismissSelection,
}: {
  sessionId: string;
  sessionTitle: string;
  token: string;
  selection?: TerminalTextSelection;
  onOpenShell: (id?: string) => void;
  onFocusTerminal: () => void;
  onDismissSelection: () => void;
}): React.JSX.Element | null {
  if (!selection) return null;
  return (
    <ShellSelectionDialog
      initialContent={selection.text}
      key={sessionId}
      onClose={() => {
        onDismissSelection();
        onFocusTerminal();
      }}
      onSent={(id) => {
        onDismissSelection();
        onOpenShell(id);
      }}
      sessionId={sessionId}
      sessionTitle={sessionTitle}
      token={token}
    />
  );
}

export function ShellSelectionDialog({
  sessionId,
  sessionTitle,
  token,
  initialContent,
  onClose,
  onSent,
  commandTitle,
}: {
  sessionId: string;
  sessionTitle: string;
  token: string;
  initialContent: string;
  onClose: () => void;
  onSent: (id?: string) => void;
  commandTitle?: string;
}): React.JSX.Element {
  const titleId = useId();
  const hintId = useId();
  const backdrop = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const mounted = useRef(true);
  const attempt = useRef<{ signature: string; requestId: string } | undefined>(undefined);
  const [content, setContent] = useState(initialContent);
  const [panes, setPanes] = useState<ShellPane[]>([]);
  const [pane, setPane] = useState(() => lastShell(sessionId));
  const [target, setTarget] = useState<ShellSelectionTarget>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const endpoint = `/api/sessions/${encodeURIComponent(sessionId)}/shell/selection?choose=1${pane ? `&paneId=${encodeURIComponent(pane)}` : ""}`;

  const destination = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      try {
        const response = await apiFetch(endpoint, { signal, cache: "no-store" }, token);
        if (response.status === 404) {
          throw new Error(
            "Run in Shell requires the updated gateway. Restart Workbench when active CLI and Shell tasks can be interrupted.",
          );
        }
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body?.message ?? "Could not check Shell.");
        if (mounted.current && !signal?.aborted) {
          const { panes: choices, ...preview } = body as {
            panes?: ShellPane[];
            paneId?: string;
            state?: string;
          };
          setPanes(choices ?? []);
          if (pane && preview.paneId !== pane && preview.state !== "blocked")
            throw new Error("Could not verify this Shell. Reopen Shell and try again.");
          setTarget(preview as ShellSelectionTarget);
          setError(undefined);
        }
      } catch (failure) {
        if (mounted.current && !signal?.aborted) {
          setTarget(undefined);
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      } finally {
        if (mounted.current && !signal?.aborted) setLoading(false);
      }
    },
    [endpoint, token, pane],
  );

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void destination(controller.signal);
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [destination]);
  useLayoutEffect(() => {
    editor.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const backdropEl = backdrop.current;
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        if (!submitting.current) onClose();
      }
    };
    const handleBackdropMouseDown = (event: MouseEvent) => {
      if (event.target === backdropEl && !submitting.current) onClose();
    };
    document.addEventListener("keydown", keys, true);
    backdropEl?.addEventListener("mousedown", handleBackdropMouseDown);
    return () => {
      document.removeEventListener("keydown", keys, true);
      backdropEl?.removeEventListener("mousedown", handleBackdropMouseDown);
    };
  }, [onClose]);

  async function run(): Promise<void> {
    if (
      loading ||
      !target ||
      target.state === "blocked" ||
      submitting.current ||
      !content.trim() ||
      content.length > SHELL_SELECTION_LIMIT
    ) {
      return;
    }
    submitting.current = true;
    setRunning(true);
    setError(undefined);
    try {
      const signature = JSON.stringify([content, target]);
      if (attempt.current?.signature !== signature) {
        attempt.current = {
          signature,
          requestId:
            globalThis.crypto?.randomUUID?.() ??
            `selection-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        };
      }
      const { requestId } = attempt.current;
      const response = await apiFetch(
        endpoint,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestId, content, target }),
        },
        token,
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        // A changed destination requires another explicit review/click. Never
        // silently send to a new directory or automatically retry a command.
        if (response.status === 409) await destination();
        throw new Error(body?.message ?? "Could not send the selection to Shell.");
      }
      if (mounted.current) onSent(target.paneId);
    } catch (failure) {
      if (mounted.current) {
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not confirm delivery. Check Shell before trying again.",
        );
      }
    } finally {
      submitting.current = false;
      if (mounted.current) {
        setRunning(false);
        onOpenEditor();
      }
    }
  }

  function onOpenEditor(): void {
    editor.current?.focus({ preventScroll: true });
  }
  const lines = content.split(/\r\n?|\n/).length;
  return createPortal(
    <div className="modal-backdrop shell-selection-backdrop" ref={backdrop}>
      <div
        aria-describedby={hintId}
        aria-labelledby={titleId}
        aria-modal="true"
        className="modal shell-selection-dialog"
        onKeyDown={(event) => {
          if (event.key !== "Tab" || !panel.current) return;
          const controls = [
            ...panel.current.querySelectorAll<HTMLElement>(
              "button:not(:disabled), select:not(:disabled), textarea:not(:disabled)",
            ),
          ];
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
        ref={panel}
        role="dialog"
      >
        <header>
          <span aria-hidden="true" className="shell-selection-mark">
            ›_
          </span>
          <div>
            <h2 id={titleId}>Run in Shell</h2>
            <p id={hintId}>
              {commandTitle ? `Review “${commandTitle}”.` : "Review the selected text."} Run sends
              it to Shell and presses Enter.
            </p>
          </div>
        </header>
        <div className="shell-selection-destination">
          <span>DESTINATION</span>
          <strong title={sessionTitle}>{sessionTitle}</strong>
          {panes.length > 0 &&
            (panes.length > 1 || !target?.paneId ? (
              <select
                aria-label="Destination Shell"
                disabled={running || loading}
                value={target?.paneId ?? ""}
                onChange={(event) => {
                  setTarget(undefined);
                  setLoading(true);
                  setPane(event.target.value);
                }}
              >
                {!target?.paneId && (
                  <option value="" disabled>
                    {loading ? "Checking…" : "Choose a Shell"}
                  </option>
                )}
                {panes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            ) : (
              <strong>{panes[0]?.name}</strong>
            ))}
          <code title={target?.cwd}>
            {loading ? "Checking Shell…" : (target?.cwd ?? "Destination unavailable")}
          </code>
          <small id={`${hintId}-destination`}>
            {target?.state === "new"
              ? "A new Shell will open in this directory."
              : target?.state === "ready"
                ? "Existing Shell · empty prompt"
                : target?.reason}
          </small>
        </div>
        <label className="shell-selection-editor" htmlFor={`${hintId}-commands`}>
          <span>
            {commandTitle ? "Command" : "Selected commands"}{" "}
            <small>
              {lines} {lines === 1 ? "line" : "lines"} · editable
            </small>
          </span>
          <Textarea
            aria-label={commandTitle ? "Shell command to run" : "Selected commands"}
            autoCapitalize="off"
            autoCorrect="off"
            className="min-h-[150px] max-h-[40dvh] flex-1 whitespace-pre-wrap font-mono text-[13px] leading-[1.6]"
            disabled={running}
            id={`${hintId}-commands`}
            onChange={(event) => setContent(event.target.value)}
            ref={editor}
            rows={Math.min(14, Math.max(6, lines))}
            spellCheck={false}
            value={content}
            wrap="soft"
          />
        </label>
        {content.length > SHELL_SELECTION_LIMIT ? (
          <Alert
            className="py-2.5 text-[13px]"
            description="Selection exceeds 65,536 characters. Select a smaller block."
            tone="danger"
          />
        ) : null}
        {error ? <Alert className="py-2.5 text-[13px]" description={error} tone="danger" /> : null}
        <footer>
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
            disabled={loading || running}
            onClick={() => void destination()}
            size="sm"
            variant="secondary"
          >
            Recheck Shell
          </Button>
          <div>
            <Button
              className="secondary h-auto min-h-[34px] px-3 py-1.5"
              disabled={running}
              onClick={onClose}
              size="sm"
              variant="secondary"
            >
              Cancel
            </Button>
            <Button
              aria-describedby={`${hintId}-destination`}
              className="h-auto min-h-[34px] px-3 py-1.5"
              disabled={
                running ||
                loading ||
                !target ||
                target.state === "blocked" ||
                !content.trim() ||
                content.length > SHELL_SELECTION_LIMIT
              }
              onClick={() => void run()}
              size="sm"
              title={target?.state === "blocked" ? target.reason : undefined}
              variant="primary"
            >
              {running ? "Sending…" : "Run in Shell"} <span aria-hidden="true">↵</span>
            </Button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
