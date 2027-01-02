import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StudyNoteEntry, StudyNoteSummary, Task } from "@agent-workbench/protocol";
import { apiFetch } from "./gatewayAuth";
import { LibraryDeleteDialog } from "./LibraryDeleteDialog";
import { PinIcon } from "./SessionActions";
import { useNoteDrag } from "./useNoteDrag";
import { useStudyNote } from "./useStudyNote";
import { modes, NoteView, type Mode } from "./noteView";
import { formatNote, noteExcerpt, NoteFormatting, styleNoteTokens } from "./NoteFormatting";
import { NoteUpdated } from "./SessionTimestamp";
import { marked, type MarkedToken, type Token } from "marked";
import { copyText } from "./clipboard";
import "./notes.css";

// Render only known Markdown tokens. HTML stays literal outside the note
// toolbar's palette, and images become links without requesting resources.
export function render(tokens: Token[], formatted: boolean, checkbox?: (checked: boolean) => React.ReactNode): React.ReactNode {
  const children = (items: Token[]) => render(items, formatted, checkbox);
  const nodes = tokens.map((token, i) => <React.Fragment key={i}>{renderToken(token as MarkedToken, children, checkbox)}</React.Fragment>);
  return formatted && tokens.some(t => t.type === "html") ? styleNoteTokens(tokens, nodes) : nodes;
}

function renderToken(token: MarkedToken, render: (items: Token[]) => React.ReactNode, checkbox?: (checked: boolean) => React.ReactNode): React.ReactNode {
  switch (token.type) {
    case "space": case "def": return null;
    case "html": case "escape": return token.text;
    case "text": return token.tokens ? render(token.tokens) : token.text;
    case "paragraph": return <p>{render(token.tokens)}</p>;
    case "heading": return React.createElement("h" + token.depth, null, render(token.tokens));
    case "hr": return <hr />;
    case "br": return <br />;
    case "strong": return <strong>{render(token.tokens)}</strong>;
    case "em": return <em>{render(token.tokens)}</em>;
    case "del": return <del>{render(token.tokens)}</del>;
    case "codespan": return <code>{token.text}</code>;
    case "code": return <pre><code>{token.text}</code></pre>;
    case "blockquote": return <blockquote>{render(token.tokens)}</blockquote>;
    case "list": return token.ordered ? <ol start={Number(token.start)}>{render(token.items)}</ol> : <ul>{render(token.items)}</ul>;
    case "list_item": return <li className={token.task ? "task" : undefined}>{render(token.tokens)}</li>;
    case "checkbox": return checkbox?.(token.checked) ?? <input type="checkbox" disabled checked={token.checked} />;
    case "link": case "image": {
      const label = token.type === "image" ? token.text || token.href : render(token.tokens);
      return /^(https?:\/\/|mailto:)/i.test(token.href)
        ? <a href={token.href} target="_blank" rel="noopener noreferrer">{label}</a> : label;
    }
    case "table": return <div className="notes-table"><table>
      <thead><tr>{token.header.map((cell, i) => <th key={i} style={{textAlign: cell.align ?? "left"}}>{render(cell.tokens)}</th>)}</tr></thead>
      <tbody>{token.rows.map((row, i) => <tr key={i}>{row.map((cell, j) =>
        <td key={j} style={{textAlign: cell.align ?? "left"}}>{render(cell.tokens)}</td>)}</tr>)}</tbody>
    </table></div>;
  }
}

export const Preview = React.memo(function Preview({ text, articleRef, formatted = false }: {
  text: string; articleRef?: React.Ref<HTMLElement>; formatted?: boolean;
}) {
  try {
    return <article className="notes-preview" ref={articleRef}>{render(marked.lexer(text), formatted)}</article>;
  } catch {
    return <p role="alert">Preview unavailable. Open Raw to read the original Markdown.</p>;
  }
});

type Props = {
  taskId: string;
  token: string;
  close?: () => void;
  memory?: React.RefObject<NoteView | null>;
  original?: { task: Task; panel: React.ReactNode };
};

export default function NotesPanel({ taskId, token, close, original, memory }: Props) {
  const [view] = useState(() => memory?.current?.taskId === taskId ? memory.current : new NoteView(taskId));
  const url = "/api/sessions/" + encodeURIComponent(taskId) + "/study-notes";
  const [notes, setNotes] = useState<StudyNoteSummary[]>();
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>();
  const [busy, setBusy] = useState(false);
  const [single, setSingle] = useState(false);
  const [retry, setRetry] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const version = useRef(0);

  const loaded = !!notes;
  useLayoutEffect(() => {
    if (memory) memory.current = view;
    if (loaded && list.current) return view.watch(list.current);
  }, [memory, view, loaded]);

  useEffect(() => {
    if (!notes || !view.places.size) return;
    const ids = new Set(notes.map(item => item.id));
    for (const id of view.places.keys()) if (!ids.has(id)) view.places.delete(id);
  }, [notes, view]);

  useEffect(() => {
    let current = true;
    async function load() {
      const request = ++version.current;
      try {
        const result = await apiFetch(token, url, { signal: AbortSignal.timeout(15000) });
        const legacy = result.status === 404;
        if (!result.ok && !legacy) throw new Error();
        const entries: StudyNoteSummary[] = legacy ? [{id:"main", name:"Notes-1", preview:""}] : await result.json();
        if (!current || request !== version.current) return;
        setSingle(legacy);
        setNotes(entries);
        setExpanded(previous => previous ?? view.initialCards(entries));
        setError("");
      } catch {
        if (current && request === version.current) setError("Could not load the notes list.");
      }
    }
    void load();
    window.addEventListener("focus", load);
    return () => { current = false; window.removeEventListener("focus", load); };
  }, [url, token, retry, view]);

  async function update<T>(method: string, id?: string, body?: object): Promise<T> {
    setBusy(true);
    try {
      const result = await apiFetch(token, id ? url + "/" + id : url, {
        method, signal: AbortSignal.timeout(15000),
        ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      if (!result.ok) throw new Error((await result.json().catch(() => null))?.message || "Could not update notes.");
      const data = await result.json();
      version.current++;
      setError("");
      return data;
    } finally { setBusy(false); }
  }

  function reveal(id: string) {
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[data-note-id="' + id + '"] .notes-card-head')
      ?.scrollIntoView({ block: "nearest" }));
  }

  async function create() {
    try {
      const item = await update<StudyNoteSummary>("POST");
      setExpanded(new Set([item.id]));
      setNotes(previous => {
        const rest = previous?.filter(entry => entry.id !== item.id) ?? [];
        return [...rest.filter(n => n.pinned), item, ...rest.filter(n => !n.pinned)];
      });
      reveal(item.id);
    } catch { setError("Could not create the note. Refresh the list before trying again."); }
  }

  async function edit(item: StudyNoteSummary, body: object) {
    const saved = await update<StudyNoteEntry>("PATCH", item.id, body);
    setNotes(previous => {
      if (!previous) return;
      const next = previous.map(entry => entry.id === item.id ? { ...entry, ...saved, position: saved.position } : entry);
      if (!!item.pinned !== !!saved.pinned) next.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) ||
        (a.position ?? 0) - (b.position ?? 0) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
      return next;
    });
    reveal(item.id);
  }

  async function move(id: string, target: string) {
    if (!notes || busy || id === target) return;
    const source = notes.find(item => item.id === id);
    if (!source) return;
    const group = notes.filter(item => !!item.pinned === !!source.pinned);
    const to = group.findIndex(item => item.id === target);
    if (to < 0) return;
    group.splice(group.indexOf(source), 1);
    group.splice(to, 0, source);
    try {
      const pinned = !!source.pinned;
      await update("PATCH", undefined, { pinned, ids: group.map(item => item.id) });
      const ordered = group.map((item, position) => ({ ...item, position }));
      const other = notes.filter(item => !!item.pinned !== pinned);
      setNotes(pinned ? [...ordered, ...other] : [...other, ...ordered]);
      reveal(id);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not move the note."); }
  }
  const drag = useNoteDrag(move);

  async function remove(item: StudyNoteSummary, updatedAt?: string) {
    await update("DELETE", item.id, { name: item.name, updatedAt: updatedAt ?? null });
    setNotes(previous => previous?.filter(entry => entry.id !== item.id));
    setExpanded(previous => {
      const next = new Set(previous);
      next.delete(item.id);
      return next;
    });
  }

  return <div className="study-notes">
    <header>
      <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 3h12a2 2 0 0 1 2 2v10l-6 6H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM14 21v-5a1 1 0 0 1 1-1h5M8 8h8M8 12h5" />
      </svg>
      <strong>Notes{notes && <span> · {notes.length}</span>}</strong>
      <button className="compact-button" type="button" disabled={!notes || busy || single} aria-label="New note" onClick={create}>+ New</button>
      {close && <button className="secondary compact-button" type="button" aria-label="Close notes panel" onClick={close}>×</button>}
    </header>
    {single && <div className="notes-message">Restart the updated Workbench gateway to use multiple notes.</div>}
    {error && <div className="notes-message" role="alert">{error}
      <button type="button" className="secondary compact-button" onClick={() => setRetry(n => n + 1)}>Refresh</button>
    </div>}
    <div className="notes-list" ref={list}>
      {!notes && !error && <div className="notes-empty">Loading notes…</div>}
      {notes?.length === 0 && <div className="notes-empty"><strong>No notes yet</strong><p>Choose + New to write a note.</p></div>}
      {notes?.map((item, index) => {
        const adjacent = (i: number) => !!notes[i]?.pinned === !!item.pinned ? notes[i]?.id : undefined;
        return <NoteCard key={item.id} taskId={taskId} token={token} item={item} view={view}
          original={item.id === "main" ? original : undefined} open={!!expanded?.has(item.id)}
          toggle={() => setExpanded(previous => {
            const next = new Set(previous);
            if (!next.delete(item.id)) next.add(item.id);
            return next;
          })}
          controls={single ? undefined : { busy, drag, move, edit, remove, up: adjacent(index - 1), down: adjacent(index + 1) }} />;
      })}
    </div>
  </div>;
}

type CardStatus = { preview: string; updatedAt?: string; unsaved: string };

interface CardControls {
  busy: boolean;
  drag: ReturnType<typeof useNoteDrag>;
  up?: string;
  down?: string;
  move: (id: string, target: string) => void;
  edit: (item: StudyNoteSummary, body: object) => Promise<void>;
  remove: (item: StudyNoteSummary, updatedAt?: string) => Promise<void>;
}

function NoteCard({ taskId, token, item, original, open, toggle, controls, view }: Props & {
  item: StudyNoteSummary; open: boolean; toggle: () => void; controls?: CardControls; view: NoteView;
}) {
  const row = useRef<HTMLElement>(null);
  const [moving, setMoving] = useState(false);
  const [deleting, setDeleting] = useState<{ item: StudyNoteSummary; updatedAt?: string }>();
  const [editing, setEditing] = useState<{ name: string; previousName: string }>();
  const saving = controls?.busy;
  const [error, setError] = useState("");
  const [status, setStatus] = useState<CardStatus>();
  const latest = status && (status.unsaved || (status.updatedAt ?? "") >= (item.updatedAt ?? "")) ? status : item;
  const preview = original?.task.notes ?? latest.preview;
  const updatedAt = original?.task.notesUpdatedAt ?? latest.updatedAt;
  const canMove = !!(controls?.up || controls?.down);
  const pinLabel = item.pinned ? "Unpin note" : "Pin note";
  function cancel() { setEditing(undefined); setDeleting(undefined); setError(""); }
  function report(failure: unknown) { setError(failure instanceof Error ? failure.message : "Could not update note."); }

  return <section ref={row} className="notes-card" data-expanded={open} data-note-id={item.id} data-pinned={!!item.pinned}>
    {editing && controls ? <form className="notes-files" onSubmit={async event => {
      event.preventDefault();
      if (saving || !editing.name.trim()) return;
      try { await controls.edit(item, {name: editing.name.trim(), previousName: editing.previousName}); cancel(); }
      catch (failure) { report(failure); }
    }}>
      <input autoFocus aria-label="Note name" maxLength={80} value={editing.name} disabled={saving}
        onFocus={event => event.target.select()} onChange={event => setEditing({ ...editing, name: event.target.value })}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.stopPropagation(); cancel(); }
        }} />
      <button type="submit" className="compact-button" disabled={saving || !editing.name.trim()}>Save</button>
      <button type="button" className="secondary compact-button" disabled={saving} onClick={cancel}>Cancel</button>
    </form> : <div className="notes-card-head">
      <button className="notes-toggle" type="button" aria-label={item.name} aria-expanded={open} onClick={toggle}
        onPointerDown={canMove && !saving ? controls?.drag : undefined}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
        <span className="note-heading"><strong title={item.name}>{item.name}</strong><NoteUpdated value={updatedAt} /></span>
        {!open && <span className="notes-excerpt">{noteExcerpt(preview) || "Empty note"}</span>}
        {!open && status?.unsaved && <span className="notes-unsaved">{status.unsaved}</span>}
      </button>
      {controls && <div className="notes-tools">
        <button type="button" aria-label="Rename" title="Rename" disabled={saving}
          onClick={() => { cancel(); setMoving(false); setEditing({ name: item.name, previousName: item.name }); }}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="m4 16 12-12a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1zM14 6l4 4M13 20h7" />
          </svg>
        </button>
        <button type="button" aria-label={pinLabel} title={pinLabel} aria-pressed={!!item.pinned} disabled={saving}
          onClick={() => { cancel(); setMoving(false); controls.edit(item, { pinned: !item.pinned }).catch(report); }}>
          <PinIcon />
        </button>
        <button type="button" className="notes-trash" aria-label="Delete note" title="Delete note" disabled={saving || !!status?.unsaved}
          onClick={() => {
            if (row.current?.querySelector('[data-unsaved="true"]')) { setError("Save or cancel your edits before deleting."); return; }
            setError(""); setMoving(false); setDeleting({ item, updatedAt });
          }}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" />
          </svg>
        </button>
        {canMove && <button type="button" className="notes-grip" aria-label="Move note" aria-expanded={moving}
          title="Drag to reorder or click to move" disabled={saving}
          onPointerDown={event => controls.drag(event, () => setMoving(!moving))} onClick={() => setMoving(!moving)}>
          <svg aria-hidden="true" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M5 3h.1M11 3h.1M5 8h.1M11 8h.1M5 13h.1M11 13h.1" />
          </svg>
        </button>}
      </div>}
    </div>}
    {moving && canMove && controls && <div className="notes-move">
      <button className="compact-button secondary" type="button" disabled={saving || !controls.up}
        onClick={() => controls.up && controls.move(item.id, controls.up)}>↑ Move up</button>
      <button className="compact-button secondary" type="button" disabled={saving || !controls.down}
        onClick={() => controls.down && controls.move(item.id, controls.down)}>↓ Move down</button>
    </div>}
    {deleting && controls && <LibraryDeleteDialog kind="note" title={deleting.item.name} busy={!!saving}
      error={error} onCancel={cancel} onDelete={() => controls.remove(deleting.item, deleting.updatedAt).catch(report)}>
      <p>This permanently deletes this note from the Workbench host. The session and its other notes will remain.</p>
    </LibraryDeleteDialog>}
    {error && !deleting && <div className="notes-message" role="alert">{error}</div>}
    {original ? <div hidden={!open}>{original.panel}</div>
      : (open || status?.unsaved) && <NoteEditor taskId={taskId} token={token} id={item.id}
        open={open} view={view} onStatus={setStatus} />}
  </section>;
}

function NoteEditor({ taskId, token, id, open, view, onStatus }: Pick<Props, "taskId" | "token"> & {
  id: string; open: boolean; view: NoteView; onStatus: (status: CardStatus) => void;
}) {
  const { state: note, change, save, retry, importLegacy } = useStudyNote(taskId, token, id);
  const [mode, setMode] = useState<Mode>(() => view.places.get(id)?.mode ?? "Edit");
  const editor = useRef<HTMLTextAreaElement>(null);
  const remember = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    if (mode === "Edit" && el instanceof HTMLTextAreaElement) editor.current = el;
    const detach = view.attach(id, mode, el);
    return () => {
      if (editor.current === el) editor.current = null;
      detach();
    };
  }, [id, mode, view]);
  const [copy, setCopy] = useState("Copy");
  const ready = !!note.path;
  const excerpt = note.text.slice(0, 240);
  useEffect(() => {
    if (ready) onStatus({preview: excerpt, updatedAt: note.updatedAt,
      unsaved: note.phase === "saved" ? "" : note.phase === "pending" ? "Saving…" : "Unsaved changes"});
  }, [ready, excerpt, note.updatedAt, note.phase, onStatus]);

  // Keep pending saves subscribed without keeping a hidden editor mounted.
  if (!open) return null;
  return <div className="notes-editor">
    <div className="note-actions">
      <div role="group" aria-label="Note view">
        {modes.map(view => <button key={view} type="button" disabled={!ready} aria-pressed={mode === view}
          onClick={() => { setMode(view); setCopy("Copy"); }}>{view}</button>)}
      </div>
      {ready && mode === "Edit" && <NoteFormatting editor={editor} change={change} />}
    </div>
    {note.legacy && note.phase === "saved" && !note.error && <div className="notes-message">
      <span>A different note is saved in this browser.</span>
      <button type="button" className="secondary compact-button" onClick={importLegacy}>Append browser note</button>
    </div>}
    {note.error && <div className="notes-message" role="alert">
      <span>{note.error}</span>
      <button type="button" className="secondary compact-button" onClick={retry}>{note.phase === "conflict" ? "Reload from disk" : "Retry"}</button>
    </div>}
    {!ready ? <div className="notes-empty">{note.phase === "loading" && "Loading notes…"}</div>
      : mode === "Edit" ? <textarea ref={remember} aria-label="Edit Markdown" placeholder="Write your notes in Markdown…"
      value={note.text} onChange={event => { setCopy("Copy"); change(event.target.value); }} onBlur={save}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || !(event.metaKey || event.ctrlKey)) return;
        const key = event.key.toLowerCase();
        if (key === "s") { event.preventDefault(); save(); }
        if (!event.altKey && !event.shiftKey && (key === "b" || key === "i" || key === "u")) {
          event.preventDefault();
          formatNote(event.currentTarget, change, key === "b" ? "Bold" : key === "i" ? "Italic" : "Underline");
        }
      }} />
      : mode === "Raw" ? <textarea key="raw" ref={remember} aria-label="Raw Markdown" readOnly value={note.text} placeholder="No Markdown yet." />
      : note.text.trim() ? <Preview text={note.text} articleRef={remember} formatted /> : <div className="notes-empty" ref={remember}>
        <svg aria-hidden="true" width="48" height="48" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
          <rect x="9" y="5" width="30" height="38" rx="5" fill="currentColor" fillOpacity=".07"/>
          <path d="M5 14h8M5 24h8M5 34h8M19 15h12m-12 6h8"/>
          <path d="m24 34 2-6 13-13 4 4-13 13z" fill="var(--aw-panel)"/>
        </svg>
        <strong>No notes yet</strong>
        <p>Keep Markdown notes for this session.</p>
        <button type="button" className="compact-button" onClick={() => setMode("Edit")}>Write a note</button>
      </div>}
    <footer>
      <span title={note.path} role="status">{note.phase === "saved" && note.revision &&
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8 3 3 7-7" /></svg>}
        {!ready ? "" : note.phase === "pending" ? "Saving…"
        : note.phase !== "saved" ? "Unsaved changes" : note.revision ? "Saved on disk" : "Saves on the Workbench host"}</span>
      {mode === "Raw" && <button type="button" className="secondary compact-button" disabled={!note.text}
        onClick={async () => {
          try { await copyText(note.text); setCopy("Copied"); }
          catch { setCopy("Copy failed"); }
        }}>{copy}</button>}
    </footer>
  </div>;
}
