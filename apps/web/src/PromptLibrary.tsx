import { apiFetch } from "./gatewayAuth";
import React, { useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PROMPT_CONTENT_LIMIT, PROMPT_TITLE_LIMIT, pinnedFirst } from "@agent-workbench/protocol";
import { matchesSearch, SEARCH_QUERY_LIMIT, searchTerms } from "@agent-workbench/protocol";
import type { SavedPrompt, SavePromptRequest } from "@agent-workbench/protocol";
import { copyText } from "./clipboard";
import { LibraryContentPreview } from "./LibraryContentPreview";
import { LibraryDeleteDialog } from "./LibraryDeleteDialog";
import { LibraryPinButton } from "./LibraryPinButton";

type PromptDraft = SavePromptRequest & { id?: string };

export function PromptLibrary({ token, canInsert, onInsert }: {
  token: string;
  canInsert: boolean;
  onInsert: (content: string, submit: boolean) => void;
}): React.JSX.Element {
  const panelId = useId();
  const temporaryId = useId();
  const previewId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const temporaryPanelRef = useRef<HTMLDivElement>(null);
  const temporaryTriggerRef = useRef<HTMLButtonElement | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const previewTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const openedOnHover = useRef(false);
  const busyRef = useRef(false);
  const copyingRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [submitPromptIds, setSubmitPromptIds] = useState<Set<string>>(() => new Set());
  const [temporaryContent, setTemporaryContent] = useState<Record<string, string>>({});
  const [temporaryPromptId, setTemporaryPromptId] = useState<string>();
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<PromptDraft>();
  const [deleting, setDeleting] = useState<SavedPrompt>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copying, setCopying] = useState<string>();
  const [copied, setCopied] = useState<{ id: string }>();
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 500 });
  const [preview, setPreview] = useState<{ prompt: SavedPrompt; anchor: HTMLElement }>();

  function keepOpen(): void {
    if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }
  function keepPreview(): void {
    if (previewTimer.current !== undefined) window.clearTimeout(previewTimer.current);
    previewTimer.current = undefined;
  }
  function hidePreview(): void {
    keepPreview();
    previewTimer.current = window.setTimeout(() => setPreview(undefined), 160);
  }
  function showPreview(prompt: SavedPrompt, anchor: HTMLElement): void {
    if (draft || temporaryPromptId || deleting) return;
    keepPreview();
    setPreview({ prompt, anchor });
  }
  useEffect(() => { keepPreview(); setPreview(undefined); }, [open, Boolean(draft), temporaryPromptId, query, deleting]);
  useEffect(() => () => { if (previewTimer.current !== undefined) window.clearTimeout(previewTimer.current); }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    void apiFetch(token, "/api/prompts", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load prompts. Close and reopen to retry.");
        const result = await response.json() as SavedPrompt[];
        if (!controller.signal.aborted) setPrompts(result);
      })
      .catch((failure: unknown) => { if (!controller.signal.aborted) setError(message(failure)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, token]);

  useLayoutEffect(() => {
    if (!open) return;
    function positionPanel(): void {
      const anchor = triggerRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(420, window.innerWidth - 24);
      const top = Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - 260));
      setPosition({ left: Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12)), top, maxHeight: window.innerHeight - top - 12 });
    }
    positionPanel();
    window.addEventListener("resize", positionPanel);
    window.addEventListener("scroll", positionPanel, true);
    return () => {
      window.removeEventListener("resize", positionPanel);
      window.removeEventListener("scroll", positionPanel, true);
    };
  }, [open]);

  useEffect(() => {
    if (open && (draft || !openedOnHover.current)) panelRef.current?.querySelector<HTMLInputElement>(draft ? '[name="prompt-title"]' : 'input[type="search"]')?.focus();
  }, [open, draft?.id, Boolean(draft)]);

  useEffect(() => {
    keepOpen();
    if (!open) { openedOnHover.current = false; return; }
    // Keep saved-prompt edits and pending saves open even if the mouse leaves.
    if (draft || busy || deleting) return;
    const inside = (target: EventTarget | null) => target instanceof Node && [triggerRef, panelRef, previewRef, temporaryPanelRef].some((ref) => ref.current?.contains(target));
    const collapse = () => { if (closeTimer.current === undefined) closeTimer.current = window.setTimeout(() => { setTemporaryPromptId(undefined); setOpen(false); }, 160); };
    const enter = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      if (!inside(event.target)) { collapse(); return; }
      keepOpen();
      // Resizing can move a row away without its original mouse-leave event.
      if (!previewRef.current?.contains(event.target as Node) && !(event.target instanceof Element && event.target.closest('.prompt-library-row'))) hidePreview();
    };
    const leave = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || !inside(event.target) || inside(event.relatedTarget)) return;
      keepOpen();
      // Both popovers are portals. Treat them and the trigger as one region.
      collapse();
    };
    document.addEventListener('pointerover', enter); document.addEventListener('pointerout', leave);
    return () => { keepOpen(); document.removeEventListener('pointerover', enter); document.removeEventListener('pointerout', leave); };
  }, [open, Boolean(draft), busy, deleting]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!open || draft || deleting) return;
    const outside = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node) && !temporaryPanelRef.current?.contains(event.target as Node) && !previewRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) {
        setTemporaryPromptId(undefined); setOpen(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, draft, deleting]);

  function close(): void {
    if (busyRef.current) return;
    setOpen(false);
    setTemporaryPromptId(undefined);
    triggerRef.current?.focus();
  }

  function edit(prompt?: SavedPrompt): void {
    openedOnHover.current = false;
    keepOpen();
    setTemporaryPromptId(undefined);
    setDraft(prompt ? { id: prompt.id, title: prompt.title, content: prompt.content } : { title: "", content: "" });
    setError(undefined);
    setDeleting(undefined);
  }

  function contentFor(prompt: SavedPrompt): string {
    const extra = temporaryContent[prompt.id] ?? "";
    const content = extra.trim() ? `${extra}\n\n${prompt.content}` : prompt.content;
    if (content.length > PROMPT_CONTENT_LIMIT) throw new Error(`Combined prompt exceeds ${PROMPT_CONTENT_LIMIT.toLocaleString("en-US")} characters. Shorten the temporary content.`);
    return content;
  }

  async function copy(prompt: SavedPrompt): Promise<void> {
    if (copyingRef.current) return;
    copyingRef.current = true;
    setCopying(prompt.id);
    setCopied(undefined);
    setError(undefined);
    try {
      await copyText(contentFor(prompt));
      setCopied({ id: prompt.id });
    } catch (failure) { setError(message(failure)); }
    finally { copyingRef.current = false; setCopying(undefined); }
  }

  async function mutate(): Promise<void> {
    if (!draft || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const response = await apiFetch(token, `/api/prompts${draft.id ? `/${encodeURIComponent(draft.id)}` : ""}`, {
        method: draft.id ? "PUT" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: draft.title.trim(), content: draft.content }),
      });
      if (!response.ok) {
        const result = await response.json() as { message?: string };
        throw new Error(result.message ?? "Could not save the prompt. Please try again.");
      }
      const saved = await response.json() as SavedPrompt;
      setPrompts((current) => current.some((prompt) => prompt.id === saved.id)
        ? current.map((prompt) => prompt.id === saved.id ? saved : prompt) : [...current, saved]);
      window.dispatchEvent(new Event("aw-prompts-changed"));
      setDraft(undefined);
      setQuery("");
    } catch (failure) { setError(message(failure)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  async function togglePin(prompt: SavedPrompt): Promise<void> {
    if (busyRef.current) return; busyRef.current = true; keepPreview(); setPreview(undefined); setBusy(true); setError(undefined);
    try {
      const response = await apiFetch(token, `/api/prompts/${encodeURIComponent(prompt.id)}/pin`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ pinned: !prompt.pinned }) });
      const saved = await response.json() as SavedPrompt & { message?: string };
      if (!response.ok) throw new Error(saved.message || "Could not pin this prompt. Please try again.");
      setPrompts((items) => items.map((item) => item.id === saved.id ? saved : item));
      window.dispatchEvent(new Event("aw-prompts-changed"));
    } catch (failure) { setError(message(failure)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  async function remove(): Promise<void> {
    if (!deleting || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(undefined);
    try {
      const response = await apiFetch(token, `/api/prompts/${encodeURIComponent(deleting.id)}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new Error("Could not delete the prompt. Please try again.");
      setPrompts((current) => current.filter((prompt) => prompt.id !== deleting.id));
      window.dispatchEvent(new Event("aw-prompts-changed"));
      setTemporaryContent((current) => { const next = { ...current }; delete next[deleting.id]; return next; });
      setSubmitPromptIds((current) => { const next = new Set(current); next.delete(deleting.id); return next; });
      setDeleting(undefined);
    } catch (failure) { setError(message(failure)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  const search = query.trim();
  const terms = useMemo(() => searchTerms(query), [query]), deferredTerms = useDeferredValue(terms);
  const searchIndex = useMemo(() => pinnedFirst(prompts).map((prompt) => ({ prompt, text: `${prompt.title}\n${prompt.content}`.toLowerCase() })), [prompts]);
  const filtered = searchIndex.filter((entry) => matchesSearch(entry.text, deferredTerms)).map((entry) => entry.prompt);
  const temporaryPrompt = filtered.find((prompt) => prompt.id === temporaryPromptId);

  return <>
    <button aria-controls={open ? panelId : undefined} aria-expanded={open} aria-haspopup="dialog" aria-label="Prompt library"
      className="secondary compact-button prompt-library-toggle" disabled={busy} onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse') return;
        keepOpen();
        if (!open) { openedOnHover.current = true; setOpen(true); }
      }} onClick={(event) => {
        keepOpen();
        const openingClick = openedOnHover.current && event.detail > 0;
        openedOnHover.current = false;
        setTemporaryPromptId(undefined); setOpen(openingClick || !open);
        if (openingClick) panelRef.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
      }} ref={triggerRef} type="button">Prompts</button>
    {open ? createPortal(
      <div aria-label="Prompt library" className="prompt-library-panel" id={panelId} ref={panelRef} role="dialog" style={position}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
        }}>
        <header>
          <h3>{draft ? draft.id ? "Edit prompt" : "New prompt" : "Prompt library"}</h3>
          {!draft ? <button className="secondary compact-button" disabled={loading} onClick={() => edit()} type="button">+ New prompt</button> : null}
          <button aria-label="Close prompt library" className="secondary compact-button" disabled={busy} onClick={close} type="button">×</button>
        </header>
        {draft ? <form className="prompt-library-editor" onSubmit={(event) => { event.preventDefault(); void mutate(); }}>
          <label>Title<input autoComplete="off" disabled={busy} maxLength={PROMPT_TITLE_LIMIT} name="prompt-title" onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="e.g. Review changes" required value={draft.title} /></label>
          <label>Prompt<textarea disabled={busy} maxLength={PROMPT_CONTENT_LIMIT} name="prompt-content" onChange={(event) => setDraft({ ...draft, content: event.target.value })} placeholder="Write a reusable prompt…" required rows={9} value={draft.content} wrap="soft" /></label>
          <p className="prompt-library-hint">Shared across sessions and CLIs. Inserts with an extra newline before and after. Select “Send with Enter” to submit after inserting.</p>
          {error ? <p className="prompt-library-error" role="alert">{error}</p> : null}
          <footer>
            <button className="secondary compact-button" disabled={busy} onClick={() => { setDraft(undefined); setError(undefined); }} type="button">Cancel</button>
            <button className="compact-button" disabled={busy || !draft.title.trim() || !draft.content.trim()} type="submit">{busy ? "Saving…" : "Save prompt"}</button>
          </footer>
        </form> : <>
          <input aria-label="Search prompts" autoComplete="off" className="prompt-library-search" maxLength={SEARCH_QUERY_LIMIT} onChange={(event) => { setTemporaryPromptId(undefined); setQuery(event.target.value); }} placeholder="Search prompts and content…" type="search" value={query} />
          {error ? <p className="prompt-library-error" role="alert">{error}</p> : null}
          <div aria-label="Saved prompts" className="prompt-library-list" aria-busy={loading} onScroll={() => setPreview(undefined)}>
            {loading ? <p className="prompt-library-hint">Loading prompts…</p> : filtered.length ? filtered.map((prompt) => <div className="prompt-library-row" key={prompt.id}
              onMouseEnter={(event) => showPreview(prompt, event.currentTarget)} onMouseLeave={hidePreview}
              onFocus={(event) => showPreview(prompt, event.currentTarget)} onBlur={(event) => {
                if (event.currentTarget.matches(':hover') || previewRef.current?.matches(':hover')) return;
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget) && !previewRef.current?.contains(event.relatedTarget)) hidePreview();
              }}>
              <div className="prompt-library-row-controls"><label className="prompt-library-submit" title="Send with Enter">
                <input aria-label={`Send with Enter for ${prompt.title}`} checked={submitPromptIds.has(prompt.id)} onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setSubmitPromptIds((current) => { const next = new Set(current); if (checked) next.add(prompt.id); else next.delete(prompt.id); return next; });
                }} type="checkbox" />
              </label>
                <LibraryPinButton title={prompt.title} pinned={prompt.pinned} disabled={busy} onToggle={() => void togglePin(prompt)} />
                <button aria-label={`Temporary content for ${prompt.title}`} aria-controls={temporaryPromptId === prompt.id ? temporaryId : undefined}
                  aria-expanded={temporaryPromptId === prompt.id} aria-haspopup="dialog" className={`prompt-library-temporary-toggle ${temporaryContent[prompt.id]?.trim() ? "has-content" : ""}`}
                  onClick={(event) => { temporaryTriggerRef.current = event.currentTarget; setTemporaryPromptId((current) => current === prompt.id ? undefined : prompt.id); setError(undefined); }}
                  title={temporaryContent[prompt.id]?.trim() ? "Edit temporary content" : "Add temporary content"} type="button">
                  <svg aria-hidden="true" viewBox="0 0 12 12"><path d="M4 2.5 8 6 4 9.5Z" fill="currentColor" /></svg>
                </button>
              </div>
              <button aria-label={`Insert ${prompt.title}`} aria-describedby={preview?.prompt.id === prompt.id ? previewId : undefined} className="prompt-library-insert" disabled={!canInsert} onClick={() => {
                try { onInsert(contentFor(prompt), submitPromptIds.has(prompt.id)); setTemporaryPromptId(undefined); setOpen(false); setError(undefined); }
                catch (failure) { setError(message(failure)); }
              }} type="button"><strong>{prompt.title}</strong><span>{prompt.content}</span></button>
              <div className="prompt-library-row-actions">
                <button aria-label={`Copy ${prompt.title}`} className="secondary compact-button prompt-library-copy" disabled={Boolean(copying)} onClick={() => void copy(prompt)} title={temporaryContent[prompt.id]?.trim() ? "Copy temporary content and prompt" : "Copy prompt content"} type="button">{copying === prompt.id ? "Copying…" : copied?.id === prompt.id ? "Copied" : "Copy"}</button>
                <button aria-label={`Edit ${prompt.title}`} className="secondary compact-button" onClick={() => edit(prompt)} type="button">Edit</button>
                <button aria-label={`Delete prompt ${prompt.title}`} className="secondary compact-button" disabled={busy} onClick={() => {
                  keepOpen(); setTemporaryPromptId(undefined); setError(undefined); setDeleting(prompt);
                }} type="button">Del</button>
              </div>
            </div>) : <p className="prompt-library-hint">{search ? "No matching prompts." : "No prompts yet. Add one to reuse it in any session."}</p>}
          </div>
          <footer className="prompt-library-hint">{canInsert ? "Insert at the cursor with a newline before and after. Check “Send with Enter” to submit automatically." : "Connect the terminal to insert a prompt."}</footer>
        </>}
      </div>, document.body) : null}
    {open && !draft && !deleting && temporaryPrompt && temporaryTriggerRef.current ? <PromptTemporaryContent
      anchor={temporaryTriggerRef.current} id={temporaryId} panelRef={temporaryPanelRef} prompt={temporaryPrompt}
      value={temporaryContent[temporaryPrompt.id] ?? ""} onChange={(value) => {
        setTemporaryContent((current) => ({ ...current, [temporaryPrompt.id]: value })); setError(undefined);
      }} onClose={(restoreFocus = true) => { setTemporaryPromptId(undefined); if (restoreFocus) temporaryTriggerRef.current?.focus({ preventScroll: true }); }} /> : null}
    {open && !draft && !deleting && !temporaryPrompt && preview ? <LibraryContentPreview anchor={preview.anchor} id={previewId} layout={position} panelRef={previewRef}
      label={`Prompt preview: ${preview.prompt.title}`} heading="Full prompt" content={preview.prompt.content} onEnter={keepPreview} onLeave={hidePreview} onDismiss={() => setPreview(undefined)} /> : null}
    {deleting ? <LibraryDeleteDialog kind="prompt" title={deleting.title} busy={busy} error={error}
      onCancel={() => { setDeleting(undefined); setError(undefined); }} onDelete={() => void remove()}>
      <p>Delete this prompt from the library? Your sessions and files will stay unchanged.</p>
    </LibraryDeleteDialog> : null}
  </>;
}

function PromptTemporaryContent({ anchor, id, panelRef, prompt, value, onChange, onClose }: {
  anchor: HTMLButtonElement; id: string; panelRef: React.RefObject<HTMLDivElement | null>; prompt: SavedPrompt; value: string;
  onChange: (value: string) => void; onClose: (restoreFocus?: boolean) => void;
}): React.JSX.Element {
  const editorRef = useRef<HTMLTextAreaElement>(null), closeRef = useRef(onClose);
  const [position, setPosition] = useState({ left: 12, top: 12, maxHeight: 300, ready: false });
  closeRef.current = onClose;
  useLayoutEffect(() => {
    function positionPanel(): void {
      const bounds = anchor.getBoundingClientRect(), row = anchor.closest(".prompt-library-row")?.getBoundingClientRect() ?? bounds, list = anchor.closest(".prompt-library-list")?.getBoundingClientRect();
      if (!anchor.isConnected || list && (bounds.bottom < list.top || bounds.top > list.bottom)) { closeRef.current(false); return; }
      const width = Math.min(360, window.innerWidth - 24), above = row.top - 20, below = window.innerHeight - row.bottom - 20;
      const height = Math.min(258, Math.max(160, above >= 170 ? above : below));
      // Keep the current row's Copy, Edit and Del buttons outside the editor.
      const top = above >= 170 ? row.top - height - 8 : row.bottom + 8;
      setPosition({ left: Math.max(12, Math.min(bounds.left - 8, window.innerWidth - width - 12)), top: Math.max(12, Math.min(top, window.innerHeight - height - 12)), maxHeight: Math.min(height, window.innerHeight - 24), ready: true });
    }
    positionPanel();
    window.addEventListener("resize", positionPanel); window.addEventListener("scroll", positionPanel, true);
    const outside = (event: PointerEvent) => { if (!panelRef.current?.contains(event.target as Node) && !anchor.contains(event.target as Node)) closeRef.current(false); };
    document.addEventListener("pointerdown", outside);
    return () => { window.removeEventListener("resize", positionPanel); window.removeEventListener("scroll", positionPanel, true); document.removeEventListener("pointerdown", outside); };
  }, [anchor, prompt.id]);
  useLayoutEffect(() => { if (position.ready) editorRef.current?.focus({ preventScroll: true }); }, [position.ready, prompt.id]);
  const combinedLength = value.trim() ? value.length + 2 + prompt.content.length : prompt.content.length;
  return createPortal(<div aria-labelledby={`${id}-title`} className="prompt-temporary-popover" id={id} ref={panelRef} role="dialog"
    style={{ left: position.left, top: position.top, maxHeight: position.maxHeight, visibility: position.ready ? "visible" : "hidden" }}
    onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
    <header><div><strong id={`${id}-title`}>Temporary content</strong><small title={prompt.title}>{prompt.title}</small></div>
      <button aria-label="Close temporary content" className="secondary compact-button" onClick={() => onClose()} type="button">×</button></header>
    <label>Optional text<textarea aria-label={`Temporary content for ${prompt.title}`} autoCapitalize="off" autoComplete="off" autoCorrect="off"
      maxLength={PROMPT_CONTENT_LIMIT} onChange={(event) => onChange(event.target.value)} placeholder="Add a PR URL, context, or other text for this use…" ref={editorRef} rows={4} spellCheck={false} value={value} wrap="soft" /></label>
    <p className={combinedLength > PROMPT_CONTENT_LIMIT ? "prompt-library-error" : "prompt-library-hint"}>
      {combinedLength > PROMPT_CONTENT_LIMIT ? "Combined prompt is too long. Shorten this text before inserting or copying." : "Added above the saved prompt with a blank line. Used by Insert and Copy."}</p>
    <footer><button className="secondary compact-button" disabled={!value} onClick={() => onChange("")} type="button">Clear</button>
      <small>Temporary · saved prompt stays unchanged</small><button className="compact-button" onClick={() => onClose()} type="button">Done</button></footer>
  </div>, document.body);
}

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

