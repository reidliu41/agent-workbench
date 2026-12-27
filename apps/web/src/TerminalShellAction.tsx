import { apiFetch } from "./gatewayAuth";
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SHELL_SELECTION_LIMIT, type ShellSelectionTarget, type ShellPane } from "@agent-workbench/protocol";
import { lastShell } from "./shellFocus";
import type { TerminalTextSelection } from "./terminalSelection";

export function TerminalShellAction({ sessionId, sessionTitle, token, selection, onOpenShell, onFocusTerminal, onDismissSelection }: {
  sessionId: string; sessionTitle: string; token: string; selection?: TerminalTextSelection;
  onOpenShell: (id?: string) => void; onFocusTerminal: () => void; onDismissSelection: () => void;
}): React.JSX.Element | null {
  if (!selection) return null;
  return <ShellSelectionDialog key={sessionId} sessionId={sessionId} sessionTitle={sessionTitle} token={token}
    initialContent={selection.text} onClose={() => { onDismissSelection(); onFocusTerminal(); }}
    onSent={id => { onDismissSelection(); onOpenShell(id); }} />;
}

export function ShellSelectionDialog({ sessionId, sessionTitle, token, initialContent, onClose, onSent, commandTitle }: {
  sessionId: string; sessionTitle: string; token: string; initialContent: string; onClose: () => void; onSent: (id?: string) => void;
  commandTitle?: string;
}): React.JSX.Element {
  const titleId = useId(), hintId = useId();
  const panel = useRef<HTMLDivElement>(null), editor = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false), mounted = useRef(true);
  const attempt = useRef<{ signature: string; requestId: string } | undefined>(undefined);
  const [content, setContent] = useState(initialContent);
  const [panes, setPanes] = useState<ShellPane[]>([]);
  const [pane, setPane] = useState(() => lastShell(sessionId));
  const [target, setTarget] = useState<ShellSelectionTarget>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true), [running, setRunning] = useState(false);
  const endpoint = `/api/sessions/${encodeURIComponent(sessionId)}/shell/selection?choose=1${pane ? "&paneId=" + encodeURIComponent(pane) : ""}`;

  async function destination(signal?: AbortSignal): Promise<void> {
    setLoading(true);
    try {
      const response = await apiFetch(token, endpoint, { signal, cache: "no-store" });
      if (response.status === 404) throw new Error("Run in Shell requires the updated gateway. Restart Workbench when active CLI and Shell tasks can be interrupted.");
      const body = await response.json();
      if (!response.ok) throw new Error(body.message ?? "Could not check Shell.");
      if (mounted.current && !signal?.aborted) {
        const { panes: choices, ...preview } = body;
        setPanes(choices ?? []);
        if (pane && preview.paneId !== pane && preview.state !== "blocked")
          throw new Error("Could not verify this Shell. Reopen Shell and try again.");
        setTarget(preview);
        setError(undefined);
      }
    } catch (failure) {
      if (mounted.current && !signal?.aborted) { setTarget(undefined); setError(failure instanceof Error ? failure.message : String(failure)); }
    } finally { if (mounted.current && !signal?.aborted) setLoading(false); }
  }

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void destination(controller.signal);
    return () => { mounted.current = false; controller.abort(); };
  }, [endpoint, token]);
  useLayoutEffect(() => { editor.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault(); event.stopPropagation();
        if (!submitting.current) onClose();
      }
    };
    document.addEventListener("keydown", keys, true);
    return () => document.removeEventListener("keydown", keys, true);
  }, [onClose]);

  async function run(): Promise<void> {
    if (loading || !target || target.state === "blocked" || submitting.current || !content.trim() || content.length > SHELL_SELECTION_LIMIT) return;
    submitting.current = true; setRunning(true); setError(undefined);
    try {
      const signature = JSON.stringify([content, target]);
      if (attempt.current?.signature !== signature) attempt.current = { signature, requestId: globalThis.crypto?.randomUUID?.() ?? `selection-${Date.now()}-${Math.random().toString(36).slice(2)}` };
      const { requestId } = attempt.current;
      const response = await apiFetch(token, endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId, content, target }) });
      const body = await response.json();
      if (!response.ok) {
        // A changed destination requires another explicit review/click. Never
        // silently send to a new directory or automatically retry a command.
        if (response.status === 409) await destination();
        throw new Error(body.message ?? "Could not send the selection to Shell.");
      }
      if (mounted.current) onSent(target.paneId);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : "Could not confirm delivery. Check Shell before trying again.");
    } finally { submitting.current = false; if (mounted.current) { setRunning(false); onOpenEditor(); } }
  }

  function onOpenEditor(): void { editor.current?.focus({ preventScroll: true }); }
  const lines = content.split(/\r\n?|\n/).length;
  return createPortal(<div className="modal-backdrop shell-selection-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !submitting.current) onClose(); }}>
    <div aria-labelledby={titleId} aria-describedby={hintId} aria-modal="true" role="dialog" className="modal shell-selection-dialog" ref={panel}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), textarea:not(:disabled)')];
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
      <header><span className="shell-selection-mark" aria-hidden="true">›_</span><div><h2 id={titleId}>Run in Shell</h2><p id={hintId}>{commandTitle ? `Review “${commandTitle}”.` : "Review the selected text."} Run sends it to Shell and presses Enter.</p></div></header>
      <div className="shell-selection-destination"><span>DESTINATION</span><strong title={sessionTitle}>{sessionTitle}</strong>
        {panes.length > 0 && (panes.length > 1 || !target?.paneId ?
          <select aria-label="Destination Shell" disabled={running || loading} value={target?.paneId ?? ""}
            onChange={event => { setTarget(undefined); setLoading(true); setPane(event.target.value); }}>
            {!target?.paneId && <option value="" disabled>{loading ? "Checking…" : "Choose a Shell"}</option>}
            {panes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select> : <strong>{panes[0]?.name}</strong>)}
        <code title={target?.cwd}>{loading ? "Checking Shell…" : target?.cwd ?? "Destination unavailable"}</code>
        <small id={`${hintId}-destination`}>{target?.state === "new" ? "A new Shell will open in this directory." : target?.state === "ready" ? "Existing Shell · empty prompt" : target?.reason}</small>
      </div>
      <label className="shell-selection-editor"><span>{commandTitle ? "Command" : "Selected commands"} <small>{lines} {lines === 1 ? "line" : "lines"} · editable</small></span>
        <textarea aria-label={commandTitle ? "Shell command to run" : "Selected commands"} autoCapitalize="off" autoCorrect="off" spellCheck={false} wrap="soft" rows={Math.min(14, Math.max(6, lines))} value={content} ref={editor} disabled={running}
          onChange={(event) => setContent(event.target.value)} />
      </label>
      {content.length > SHELL_SELECTION_LIMIT ? <p role="alert" className="error">Selection exceeds 65,536 characters. Select a smaller block.</p> : null}
      {error ? <p role="alert" className="error">{error}</p> : null}
      <footer><button className="secondary compact-button" disabled={loading || running} onClick={() => void destination()} type="button">Recheck Shell</button>
        <div><button className="secondary" disabled={running} onClick={onClose} type="button">Cancel</button>
          <button aria-describedby={`${hintId}-destination`} disabled={running || loading || !target || target.state === "blocked" || !content.trim() || content.length > SHELL_SELECTION_LIMIT} title={target?.state === "blocked" ? target.reason : undefined} onClick={() => void run()} type="button">{running ? "Sending…" : "Run in Shell"} <span aria-hidden="true">↵</span></button></div>
      </footer>
    </div>
  </div>, document.body);
}
