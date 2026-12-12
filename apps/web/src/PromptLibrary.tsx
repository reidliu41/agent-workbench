import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PROMPT_CONTENT_LIMIT, PROMPT_TITLE_LIMIT } from "@agent-workbench/protocol";
import type { SavedPrompt, SavePromptRequest } from "@agent-workbench/protocol";
import { copyText } from "./clipboard";

type PromptDraft = SavePromptRequest & { id?: string };

export function PromptLibrary({ token, canInsert, onInsert }: {
  token: string;
  canInsert: boolean;
  onInsert: (content: string, submit: boolean) => void;
}): React.JSX.Element {
  const panelId = useId();
  const temporaryId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const temporaryPanelRef = useRef<HTMLDivElement>(null);
  const temporaryTriggerRef = useRef<HTMLButtonElement | null>(null);
  const busyRef = useRef(false);
  const copyingRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [submitPromptIds, setSubmitPromptIds] = useState<Set<string>>(() => new Set());
  const [temporaryContent, setTemporaryContent] = useState<Record<string, string>>({});
  const [temporaryPromptId, setTemporaryPromptId] = useState<string>();
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<PromptDraft>();
  const [deleting, setDeleting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copying, setCopying] = useState<string>();
  const [copied, setCopied] = useState<{ id: string }>();
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 500 });

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    void fetch(`/api/prompts?token=${encodeURIComponent(token)}`, { signal: controller.signal })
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
    if (open) panelRef.current?.querySelector<HTMLInputElement>(draft ? '[name="prompt-title"]' : 'input[type="search"]')?.focus();
  }, [open, draft?.id, Boolean(draft)]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!open || draft) return;
    const outside = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node) && !temporaryPanelRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) {
        setTemporaryPromptId(undefined); setOpen(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, draft]);

  function close(): void {
    if (busyRef.current) return;
    setOpen(false);
    setTemporaryPromptId(undefined);
    triggerRef.current?.focus();
  }

  function edit(prompt?: SavedPrompt): void {
    setTemporaryPromptId(undefined);
    setDraft(prompt ? { id: prompt.id, title: prompt.title, content: prompt.content } : { title: "", content: "" });
    setError(undefined);
    setDeleting(false);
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

  async function mutate(remove = false): Promise<void> {
    if (!draft || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(`/api/prompts${draft.id ? `/${encodeURIComponent(draft.id)}` : ""}?token=${encodeURIComponent(token)}`, {
        method: remove ? "DELETE" : draft.id ? "PUT" : "POST",
        headers: remove ? undefined : { "content-type": "application/json" },
        body: remove ? undefined : JSON.stringify({ title: draft.title.trim(), content: draft.content }),
      });
      if (!response.ok) {
        const result = await response.json() as { message?: string };
        throw new Error(result.message ?? "Could not save the prompt. Please try again.");
      }
      if (remove) {
        setPrompts((current) => current.filter((prompt) => prompt.id !== draft.id));
        setTemporaryContent((current) => { const next = { ...current }; delete next[draft.id!]; return next; });
        setSubmitPromptIds((current) => { const next = new Set(current); next.delete(draft.id!); return next; });
      }
      else {
        const saved = await response.json() as SavedPrompt;
        setPrompts((current) => current.some((prompt) => prompt.id === saved.id)
          ? current.map((prompt) => prompt.id === saved.id ? saved : prompt) : [...current, saved]);
      }
      setDraft(undefined);
      setDeleting(false);
      setQuery("");
    } catch (failure) { setError(message(failure)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  const search = query.trim().toLocaleLowerCase();
  const filtered = prompts.filter((prompt) => `${prompt.title}\n${prompt.content}`.toLocaleLowerCase().includes(search));
  const temporaryPrompt = filtered.find((prompt) => prompt.id === temporaryPromptId);

  return <>
    <button aria-controls={open ? panelId : undefined} aria-expanded={open} aria-haspopup="dialog" aria-label="Prompt library"
      className="secondary compact-button prompt-library-toggle" disabled={busy} onClick={() => { setTemporaryPromptId(undefined); setOpen((current) => !current); }} ref={triggerRef} type="button">Prompts</button>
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
          {deleting ? <div className="prompt-library-delete" role="group" aria-label="Confirm prompt deletion">
            <p>Delete “{draft.title}” from the library?</p>
            <button className="secondary compact-button" disabled={busy} onClick={() => setDeleting(false)} type="button">Keep prompt</button>
            <button className="danger compact-button" disabled={busy} onClick={() => void mutate(true)} type="button">Delete prompt</button>
          </div> : <footer>
            {draft.id ? <button className="danger compact-button" disabled={busy} onClick={() => setDeleting(true)} type="button">Delete</button> : null}
            <button className="secondary compact-button" disabled={busy} onClick={() => { setDraft(undefined); setError(undefined); }} type="button">Cancel</button>
            <button className="compact-button" disabled={busy || !draft.title.trim() || !draft.content.trim()} type="submit">{busy ? "Saving…" : "Save prompt"}</button>
          </footer>}
        </form> : <>
          <input aria-label="Search prompts" autoComplete="off" className="prompt-library-search" onChange={(event) => { setTemporaryPromptId(undefined); setQuery(event.target.value); }} placeholder="Search prompts…" type="search" value={query} />
          {error ? <p className="prompt-library-error" role="alert">{error}</p> : null}
          <div aria-label="Saved prompts" className="prompt-library-list" aria-busy={loading}>
            {loading ? <p className="prompt-library-hint">Loading prompts…</p> : filtered.length ? filtered.map((prompt) => <div className="prompt-library-row" key={prompt.id}>
              <div className="prompt-library-row-controls"><label className="prompt-library-submit" title="Send with Enter">
                <input aria-label={`Send with Enter for ${prompt.title}`} checked={submitPromptIds.has(prompt.id)} onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setSubmitPromptIds((current) => { const next = new Set(current); if (checked) next.add(prompt.id); else next.delete(prompt.id); return next; });
                }} type="checkbox" />
              </label>
                <button aria-label={`Temporary content for ${prompt.title}`} aria-controls={temporaryPromptId === prompt.id ? temporaryId : undefined}
                  aria-expanded={temporaryPromptId === prompt.id} aria-haspopup="dialog" className={`prompt-library-temporary-toggle ${temporaryContent[prompt.id]?.trim() ? "has-content" : ""}`}
                  onClick={(event) => { temporaryTriggerRef.current = event.currentTarget; setTemporaryPromptId((current) => current === prompt.id ? undefined : prompt.id); setError(undefined); }}
                  title={temporaryContent[prompt.id]?.trim() ? "Edit temporary content" : "Add temporary content"} type="button">
                  <svg aria-hidden="true" viewBox="0 0 12 12"><path d="M4 2.5 8 6 4 9.5Z" fill="currentColor" /></svg>
                </button>
              </div>
              <button aria-label={`Insert ${prompt.title}`} className="prompt-library-insert" disabled={!canInsert} onClick={() => {
                try { onInsert(contentFor(prompt), submitPromptIds.has(prompt.id)); setTemporaryPromptId(undefined); setOpen(false); setError(undefined); }
                catch (failure) { setError(message(failure)); }
              }} title={prompt.content} type="button"><strong>{prompt.title}</strong><span>{prompt.content}</span></button>
              <div className="prompt-library-row-actions">
                <button aria-label={`Copy ${prompt.title}`} className="secondary compact-button prompt-library-copy" disabled={Boolean(copying)} onClick={() => void copy(prompt)} title={temporaryContent[prompt.id]?.trim() ? "Copy temporary content and prompt" : "Copy prompt content"} type="button">{copying === prompt.id ? "Copying…" : copied?.id === prompt.id ? "Copied" : "Copy"}</button>
                <button aria-label={`Edit ${prompt.title}`} className="secondary compact-button" onClick={() => edit(prompt)} type="button">Edit</button>
              </div>
            </div>) : <p className="prompt-library-hint">{search ? "No matching prompts." : "No prompts yet. Add one to reuse it in any session."}</p>}
          </div>
          <footer className="prompt-library-hint">{canInsert ? "Insert at the cursor with a newline before and after. Check “Send with Enter” to submit automatically." : "Connect the terminal to insert a prompt."}</footer>
        </>}
      </div>, document.body) : null}
    {open && !draft && temporaryPrompt && temporaryTriggerRef.current ? <PromptTemporaryContent
      anchor={temporaryTriggerRef.current} id={temporaryId} panelRef={temporaryPanelRef} prompt={temporaryPrompt}
      value={temporaryContent[temporaryPrompt.id] ?? ""} onChange={(value) => {
        setTemporaryContent((current) => ({ ...current, [temporaryPrompt.id]: value })); setError(undefined);
      }} onClose={(restoreFocus = true) => { setTemporaryPromptId(undefined); if (restoreFocus) temporaryTriggerRef.current?.focus({ preventScroll: true }); }} /> : null}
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
      const bounds = anchor.getBoundingClientRect(), list = anchor.closest(".prompt-library-list")?.getBoundingClientRect();
      if (!anchor.isConnected || list && (bounds.bottom < list.top || bounds.top > list.bottom)) { closeRef.current(false); return; }
      const width = Math.min(360, window.innerWidth - 24), above = bounds.top - 20, below = window.innerHeight - bounds.bottom - 20;
      const height = Math.min(258, Math.max(160, above >= 170 ? above : below));
      const top = above >= 170 ? bounds.top - height - 8 : bounds.bottom + 8;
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

