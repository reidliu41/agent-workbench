import { apiFetch } from "./gatewayAuth";
import React, { useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { matchesSearch, pinnedFirst, PROMPT_TITLE_LIMIT, SEARCH_QUERY_LIMIT, SHELL_SELECTION_LIMIT, searchTerms, type SavedShellCommand, type SaveShellCommandRequest, type Task } from "@agent-workbench/protocol";
import { LibraryContentPreview } from "./LibraryContentPreview";
import { LibraryDeleteDialog } from "./LibraryDeleteDialog";
import { ShellSelectionDialog } from "./TerminalShellAction";
import { LibraryPinButton } from "./LibraryPinButton";
import { mobile } from "./mobile";

type Draft = SaveShellCommandRequest & { id?: string };

export function ShellCommandLibrary({ task, token, selecting, onSelect, onOpenShell }: {
  task: Task; token: string; selecting: boolean; onSelect: () => void; onOpenShell: (id?: string) => void;
}): React.JSX.Element {
  const id = useId(), previewId = useId(), trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), previewRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | undefined>(undefined), previewTimer = useRef<number | undefined>(undefined), hoveredOpen = useRef(false), keyboardOpen = useRef(false), busyRef = useRef(false), alive = useRef(true);
  const [open, setOpen] = useState(false), [commands, setCommands] = useState<SavedShellCommand[]>([]), [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false), [loaded, setLoaded] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  const [draft, setDraft] = useState<Draft>(), [deleting, setDeleting] = useState<SavedShellCommand>(), [running, setRunning] = useState<SavedShellCommand>();
  const [preview, setPreview] = useState<{ command: SavedShellCommand; anchor: HTMLElement }>();
  const [position, setPosition] = useState({ left: 12, top: 12, maxHeight: 500 });

  async function request<T>(path = "", method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await apiFetch(token, `/api/shell-commands${path}`, { method, signal, cache: "no-store",
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
    const result = await response.json().catch(() => ({})) as T & { message?: string };
    if (!response.ok) throw new Error(response.status === 404 && !path
      ? "Saved commands need the updated Workbench gateway. Restart Workbench when running tasks can be interrupted."
      : result.message || "Could not save the command. Please try again.");
    return result;
  }
  function keepOpen(): void { if (closeTimer.current !== undefined) clearTimeout(closeTimer.current); closeTimer.current = undefined; }
  function keepPreview(): void { if (previewTimer.current !== undefined) clearTimeout(previewTimer.current); previewTimer.current = undefined; }
  function hidePreview(): void { keepPreview(); previewTimer.current = window.setTimeout(() => setPreview(undefined), 160); }
  function close(): void { if (!busyRef.current) { keepOpen(); keepPreview(); setOpen(false); setPreview(undefined); } }
  useEffect(() => { alive.current = true; return () => { alive.current = false; keepOpen(); keepPreview(); }; }, []);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController(); setLoading(true); setLoaded(false); setError(undefined);
    void request<SavedShellCommand[]>("", "GET", undefined, controller.signal).then((items) => {
      if (!controller.signal.aborted) { setCommands(items); setLoaded(true); }
    }).catch((failure) => { if (!controller.signal.aborted) { setCommands([]); setError(message(failure)); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, token]);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect(); if (!anchor) return;
      const width = Math.min(460, innerWidth - 24), top = Math.max(12, Math.min(anchor.bottom + 8, innerHeight - 260));
      const next = { left: Math.max(12, Math.min(anchor.right - width, innerWidth - width - 12)), top, maxHeight: innerHeight - top - 12 };
      setPosition((current) => current.left === next.left && current.top === next.top && current.maxHeight === next.maxHeight ? current : next);
    };
    place(); window.addEventListener("resize", place); window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open]);
  useEffect(() => {
    if (open && (draft || keyboardOpen.current || !hoveredOpen.current)) panel.current?.querySelector<HTMLInputElement>(draft ? '[name="command-title"]' : '[aria-label="Search commands"]')?.focus();
  }, [open, Boolean(draft)]);
  useEffect(() => { keepPreview(); setPreview(undefined); }, [open, Boolean(draft), deleting, query]);
  useEffect(() => {
    keepOpen(); if (!open || draft || deleting || busy) return;
    const inside = (target: EventTarget | null) => target instanceof Node && [trigger, panel, previewRef].some((ref) => ref.current?.contains(target));
    const collapse = () => { if (closeTimer.current === undefined) closeTimer.current = window.setTimeout(close, 160); };
    const enter = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      if (!inside(event.target)) { collapse(); return; }
      keepOpen();
      if (!previewRef.current?.contains(event.target as Node) && !(event.target instanceof Element && event.target.closest('.shell-command-row'))) hidePreview();
    };
    const leave = (event: PointerEvent) => { if (event.pointerType === "mouse" && inside(event.target) && !inside(event.relatedTarget)) collapse(); };
    const outside = (event: PointerEvent) => { if (!inside(event.target)) close(); };
    document.addEventListener("pointerover", enter); document.addEventListener("pointerout", leave); document.addEventListener("pointerdown", outside);
    return () => { keepOpen(); document.removeEventListener("pointerover", enter); document.removeEventListener("pointerout", leave); document.removeEventListener("pointerdown", outside); };
  }, [open, Boolean(draft), deleting, busy]);
  function edit(command?: SavedShellCommand): void { hoveredOpen.current = false; keepOpen(); setPreview(undefined); setError(undefined); setDraft(command ? { ...command } : { title: "", content: "" }); }
  async function save(): Promise<void> {
    if (!draft || busyRef.current) return; busyRef.current = true; setBusy(true); setError(undefined);
    try {
      const saved = await request<SavedShellCommand>(draft.id ? `/${encodeURIComponent(draft.id)}` : "", draft.id ? "PUT" : "POST", { title: draft.title.trim(), content: draft.content });
      if (alive.current) { setCommands((items) => items.some((item) => item.id === saved.id) ? items.map((item) => item.id === saved.id ? saved : item) : [...items, saved]); setDraft(undefined); setQuery(""); }
    } catch (failure) { if (alive.current) setError(message(failure)); }
    finally { busyRef.current = false; if (alive.current) setBusy(false); }
  }
  async function remove(): Promise<void> {
    if (!deleting || busyRef.current) return; busyRef.current = true; setBusy(true); setError(undefined);
    try { await request(`/${encodeURIComponent(deleting.id)}`, "DELETE"); if (alive.current) { setCommands((items) => items.filter((item) => item.id !== deleting.id)); setDeleting(undefined); } }
    catch (failure) { if (alive.current) setError(message(failure)); }
    finally { busyRef.current = false; if (alive.current) setBusy(false); }
  }
  async function togglePin(command: SavedShellCommand): Promise<void> {
    if (busyRef.current) return; busyRef.current = true; keepPreview(); setPreview(undefined); setBusy(true); setError(undefined);
    try {
      const saved = await request<SavedShellCommand>(`/${encodeURIComponent(command.id)}/pin`, "PATCH", { pinned: !command.pinned });
      if (alive.current) setCommands((items) => items.map((item) => item.id === saved.id ? saved : item));
    } catch (failure) { if (alive.current) setError(message(failure)); }
    finally { busyRef.current = false; if (alive.current) setBusy(false); }
  }
  const terms = useMemo(() => searchTerms(query), [query]), deferredTerms = useDeferredValue(terms);
  const index = useMemo(() => pinnedFirst(commands).map((command) => ({ command, text: `${command.title}\n${command.content}`.toLowerCase() })), [commands]);
  const filtered = index.filter((entry) => matchesSearch(entry.text, deferredTerms)).map((entry) => entry.command);
  return <>
    {mobile && <button className="secondary compact-button" type="button" aria-haspopup="dialog" aria-expanded={open}
      onClick={() => { if (open) close(); else setOpen(true); }}>Commands</button>}
    <button aria-label="Select commands for Shell" aria-pressed={selecting} aria-expanded={open} aria-controls={open ? id : undefined} aria-haspopup="dialog"
      className="secondary compact-button terminal-command-select-toggle" ref={trigger} disabled={busy}
      title="Click to select commands · Hover for saved Shell commands" onPointerEnter={(event) => {
        if (event.pointerType === "mouse" && !selecting && !running) { keepOpen(); if (!open) { hoveredOpen.current = true; keyboardOpen.current = false; setOpen(true); } }
      }} onKeyDown={(event) => { if (event.key === "ArrowDown" && !selecting) { event.preventDefault(); keyboardOpen.current = true; hoveredOpen.current = false; setOpen(true); } }}
      onClick={() => { close(); onSelect(); }} type="button"><svg aria-hidden="true" viewBox="0 0 20 20" fill="none"><path d="M7 3H3v4m10-4h4v4M3 13v4h4m10-4v4h-4M7 10h6m-3-3v6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>Select commands</button>
    {open ? createPortal(<div aria-label="Shell commands" className="prompt-library-panel shell-command-library" id={id} ref={panel} role="dialog" style={position}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); close(); trigger.current?.focus(); } }}>
      <header><h3>{draft ? draft.id ? "Edit command" : "New command" : "Shell commands"}</h3>
        {!draft ? <button className="secondary compact-button" disabled={loading || !loaded || busy} onClick={() => edit()} type="button">+ New command</button> : null}
        <button aria-label="Close command library" className="secondary compact-button" disabled={busy} onClick={close} type="button">×</button></header>
      {error ? <p className="prompt-library-error" role="alert">{error}</p> : null}
      {draft ? <form className="prompt-library-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label>Name / alias<input aria-label="Command name" autoComplete="off" disabled={busy} maxLength={PROMPT_TITLE_LIMIT} name="command-title" onChange={(event) => setDraft({ ...draft, title: event.target.value })} required value={draft.title} /></label>
        <label>Command<textarea aria-label="Shell command" autoCapitalize="off" autoCorrect="off" disabled={busy} maxLength={SHELL_SELECTION_LIMIT} onChange={(event) => setDraft({ ...draft, content: event.target.value })} required rows={8} spellCheck={false} value={draft.content} wrap="soft" /></label>
        <footer><button className="secondary compact-button" disabled={busy} onClick={() => { setDraft(undefined); setError(undefined); }} type="button">Cancel</button><button className="compact-button" disabled={busy || !draft.title.trim() || !draft.content.trim()} type="submit">{busy ? "Saving…" : "Save command"}</button></footer>
      </form> : <>
        <input aria-label="Search commands" className="prompt-library-search" maxLength={SEARCH_QUERY_LIMIT} onChange={(event) => setQuery(event.target.value)} placeholder="Search commands…" type="search" value={query} />
        <div aria-label="Saved Shell commands" aria-busy={loading} className="prompt-library-list" onScroll={() => setPreview(undefined)}>
          {loading ? <p className="prompt-library-hint">Loading commands…</p> : filtered.length ? filtered.map((command) => <article className="prompt-library-row shell-command-row" key={command.id}
            onMouseEnter={(event) => { keepPreview(); setPreview({ command, anchor: event.currentTarget }); }} onMouseLeave={hidePreview}>
            <LibraryPinButton title={command.title} pinned={command.pinned} disabled={busy} onToggle={() => void togglePin(command)} />
            <button aria-label={`Run command ${command.title}`} className="prompt-library-insert shell-command-open" disabled={busy} type="button"
              onFocus={(event) => { keepPreview(); setPreview({ command, anchor: event.currentTarget }); }} onClick={() => { close(); setRunning(command); }}><strong>{command.title}</strong><span>{command.content}</span></button>
            <div className="prompt-library-row-actions"><button aria-label={`Edit command ${command.title}`} className="secondary compact-button" disabled={busy} onClick={() => edit(command)} type="button">Edit</button>
              <button aria-label={`Delete command ${command.title}`} className="secondary compact-button" disabled={busy} onClick={() => { setPreview(undefined); setError(undefined); setDeleting(command); }} type="button">Del</button></div>
          </article>) : <p className="prompt-library-hint">{query.trim() ? "No matching commands." : "No saved commands. Add a name and a command to get started."}</p>}
        </div><footer className="prompt-library-hint">Click a command to review it in Run in Shell. Commands are saved privately and can contain multiple lines.</footer>
      </>}
    </div>, document.body) : null}
    {open && preview && !draft && !deleting ? <LibraryContentPreview anchor={preview.anchor} id={previewId} layout={position} panelRef={previewRef}
      label={`Command preview: ${preview.command.title}`} heading={preview.command.title} content={preview.command.content} onEnter={keepPreview} onLeave={hidePreview} onDismiss={() => setPreview(undefined)} /> : null}
    {deleting ? <LibraryDeleteDialog kind="command" title={deleting.title} busy={busy} error={error} onCancel={() => { if (!busyRef.current) { setDeleting(undefined); setError(undefined); } }} onDelete={() => void remove()}><p>Remove this shortcut from your private command library?</p></LibraryDeleteDialog> : null}
    {running ? <ShellSelectionDialog key={running.id} sessionId={task.id} sessionTitle={task.title} token={token} commandTitle={running.title} initialContent={running.content}
      onClose={() => { setRunning(undefined); trigger.current?.focus({ preventScroll: true }); }} onSent={id => { setRunning(undefined); onOpenShell(id); }} /> : null}
  </>;
}
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
