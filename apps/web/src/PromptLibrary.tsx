import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PROMPT_CONTENT_LIMIT, PROMPT_TITLE_LIMIT } from "@agent-workbench/protocol";
import type { SavedPrompt, SavePromptRequest } from "@agent-workbench/protocol";
import { copyText } from "./clipboard";

type PromptDraft = SavePromptRequest & { id?: string };

export function PromptLibrary({ token, canInsert, onInsert }: {
  token: string;
  canInsert: boolean;
  onInsert: (content: string) => void;
}): React.JSX.Element {
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const copyingRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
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
      if (!panelRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, draft]);

  function close(): void {
    if (busyRef.current) return;
    setOpen(false);
    triggerRef.current?.focus();
  }

  function edit(prompt?: SavedPrompt): void {
    setDraft(prompt ? { id: prompt.id, title: prompt.title, content: prompt.content } : { title: "", content: "" });
    setError(undefined);
    setDeleting(false);
  }

  async function copy(prompt: SavedPrompt): Promise<void> {
    if (copyingRef.current) return;
    copyingRef.current = true;
    setCopying(prompt.id);
    setCopied(undefined);
    setError(undefined);
    try {
      await copyText(prompt.content);
      setCopied({ id: prompt.id });
    } catch { setError("Could not copy the prompt. Please try again."); }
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
      if (remove) setPrompts((current) => current.filter((prompt) => prompt.id !== draft.id));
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

  return <>
    <button aria-controls={open ? panelId : undefined} aria-expanded={open} aria-haspopup="dialog" aria-label="Prompt library"
      className="secondary compact-button prompt-library-toggle" disabled={busy} onClick={() => setOpen((current) => !current)} ref={triggerRef} type="button">Prompts</button>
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
          <p className="prompt-library-hint">Shared across sessions and CLIs. Inserts with an extra newline before and after, without submitting.</p>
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
          <input aria-label="Search prompts" autoComplete="off" className="prompt-library-search" onChange={(event) => setQuery(event.target.value)} placeholder="Search prompts…" type="search" value={query} />
          {error ? <p className="prompt-library-error" role="alert">{error}</p> : null}
          <div aria-label="Saved prompts" className="prompt-library-list" aria-busy={loading}>
            {loading ? <p className="prompt-library-hint">Loading prompts…</p> : filtered.length ? filtered.map((prompt) => <div className="prompt-library-row" key={prompt.id}>
              <button aria-label={`Insert ${prompt.title}`} className="prompt-library-insert" disabled={!canInsert} onClick={() => {
                try { onInsert(prompt.content); setOpen(false); setError(undefined); }
                catch (failure) { setError(message(failure)); }
              }} title={prompt.content} type="button"><strong>{prompt.title}</strong><span>{prompt.content}</span></button>
              <div className="prompt-library-row-actions">
                <button aria-label={`Copy ${prompt.title}`} className="secondary compact-button prompt-library-copy" disabled={Boolean(copying)} onClick={() => void copy(prompt)} title="Copy prompt content" type="button">{copying === prompt.id ? "Copying…" : copied?.id === prompt.id ? "Copied" : "Copy"}</button>
                <button aria-label={`Edit ${prompt.title}`} className="secondary compact-button" onClick={() => edit(prompt)} type="button">Edit</button>
              </div>
            </div>) : <p className="prompt-library-hint">{search ? "No matching prompts." : "No prompts yet. Add one to reuse it in any session."}</p>}
          </div>
          <footer className="prompt-library-hint">{canInsert ? "Insert at the cursor with a newline before and after. Press Enter yourself to submit." : "Connect the terminal to insert a prompt."}</footer>
        </>}
      </div>, document.body) : null}
  </>;
}

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

