import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { columnColors, notePriorities, type BoardNote, type ColumnColor, type NativeCliSessionListResponse,
  type NoteBoardAction, type NoteBoardResult, type NoteColumn, type NoteDraft, type NoteLink, type NotePriority } from "@agent-workbench/protocol";
import { agents } from "../AgentSelector";
import { ChoiceSelect } from "../ChoiceSelect";
import { Preview } from "../NotesPanel";
import { NoteUpdated, SessionTimestamp } from "../SessionTimestamp";
import type { Catalogs } from "../useSessionCatalogs";

export type SessionSource = {
  catalogs: Catalogs;
  backendId: string;
  loadCatalog: (backend: string, force: boolean, signal: AbortSignal) => Promise<NativeCliSessionListResponse>;
  onOpen: (link: NoteLink) => void;
};
type InlineHeader = (cancel: () => void) => React.ReactNode;
type Controls = {
  columns: NoteColumn[];
  save(action: NoteBoardAction): Promise<NoteBoardResult | undefined>;
  close(): void;
  busy: boolean;
  error: string;
};

function Modal({ title, close, dirty, busy, error, children, actions, remove, inlineHeader }: {
  inlineHeader?: InlineHeader;
  title: string; dirty: boolean; children: React.ReactNode; actions: React.ReactNode;
  remove?: { label: string; warning: string; run(): void };
} & Pick<Controls, "close" | "busy" | "error">) {
  const ref = useRef<HTMLDialogElement>(null);
  const [confirm, setConfirm] = useState<"discard" | "delete">();
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const footer = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (confirm) footer.current?.scrollIntoView({ block: "nearest" });
  }, [confirm]);
  function cancel() {
    if (busy) return;
    if (confirm) setConfirm(undefined);
    else if (dirty) setConfirm("discard");
    else close();
  }
  const content = <>
    <fieldset className="nb-content" disabled={busy || !!confirm}>{children}</fieldset>
    {error && <div role="alert" className="error">{error}</div>}
    <footer ref={footer}>
      {confirm ? <>
        <span>{confirm === "discard" ? "Discard unsaved changes?" : remove?.warning}</span>
        <button className="secondary compact-button" onClick={() => setConfirm(undefined)}>Cancel</button>
        <button className="danger compact-button" onClick={() => {
          setConfirm(undefined);
          if (confirm === "discard") close();
          else remove?.run();
        }}>{confirm === "discard" ? "Discard" : "Delete"}</button>
      </> : <>
        {remove && <button className="nb-remove" disabled={busy} onClick={() => setConfirm("delete")}>{remove.label}</button>}
        {actions}
      </>}
    </footer>
  </>;
  if (inlineHeader) return <>
    {inlineHeader(cancel)}
    <div role="region" aria-label={title} className="nb-dialog nb-inline" onKeyDown={e => e.stopPropagation()}>
      {content}
    </div>
  </>;
  return <dialog ref={ref} aria-label={title} className="nb-dialog" onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); cancel(); }}>
    <header><h2>{title}</h2><button className="secondary compact-button" aria-label="Close" disabled={busy} onClick={cancel}>×</button></header>
    {content}
  </dialog>;
}

export function ColumnDialog({ column, canDelete, stacked, ...controls }: Controls & { column?: NoteColumn; canDelete: boolean; stacked: boolean }) {
  const { busy, save, close, columns } = controls;
  const [name, setName] = useState(column?.name ?? "");
  const [color, setColor] = useState<ColumnColor>(column?.color ?? "Sky");
  const [completed, setCompleted] = useState(column?.completed ?? false);
  const dirty = name !== (column?.name ?? "") || color !== (column?.color ?? "Sky") || completed !== !!column?.completed;
  const index = columns.findIndex(c => c.id === column?.id);
  async function submit() {
    if (!name.trim() || busy) return;
    const fields = { name, color, completed };
    const result = await save(column ? { type: "column.edit", ...fields, id: column.id, revision: column.revision }
      : { type: "column.add", ...fields });
    if (result) close();
  }
  return <Modal {...controls} title={column ? "Edit column" : "New column"} dirty={dirty}
    remove={column && canDelete ? { label: "Delete column", warning: "Delete this empty column?", async run() {
      if (await save({ type: "column.delete", id: column.id, revision: column.revision })) close();
    } } : undefined}
    actions={<button className="compact-button" disabled={busy || !name.trim()} onClick={submit}>{column ? "Save" : "Add column"}</button>}>
    <label>Column name<input autoFocus maxLength={60} value={name} placeholder="e.g. Urgent" onChange={e => setName(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit(); }} /></label>
    <div role="group" aria-label="Column color" className="nb-row">
      {columnColors.map(c => <button key={c} className="nb-swatch" data-color={c} title={c} aria-label={c}
        aria-pressed={color === c} onClick={() => setColor(c)}>{color === c && "✓"}</button>)}
    </div>
    <label className="nb-check"><input type="checkbox" checked={completed} onChange={e => setCompleted(e.target.checked)} />
      Count notes in this column as done</label>
    {column && <div className="nb-row">
      <button className="secondary compact-button" disabled={!index}
        onClick={() => save({ type: "column.move", id: column.id, beforeId: columns[index - 1]?.id })}>{stacked ? "↑ Move up" : "← Move left"}</button>
      <button className="secondary compact-button" disabled={index === columns.length - 1}
        onClick={() => save({ type: "column.move", id: column.id, beforeId: columns[index + 2]?.id })}>{stacked ? "Move down ↓" : "Move right →"}</button>
      <small>{index + 1} / {columns.length}</small>
    </div>}
    {column && !canDelete && <small>{columns.length === 1 ? "Keep at least one column." : "Move all notes out before deleting this column."}</small>}
  </Modal>;
}

function SessionPicker({ backendId, catalogs, loadCatalog, linked, add }: SessionSource & { linked: NoteLink[]; add(link: NoteLink): void }) {
  const [agent, setAgent] = useState(backendId);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  const [extra, setExtra] = useState<Catalogs>({});
  const current = catalogs[agent]?.sessions ? catalogs[agent] : extra[agent];
  useEffect(() => {
    if (current || catalogs[agent]?.loading) return;
    const controller = new AbortController();
    const addResult = (entry: Catalogs[string]) => {
      if (!controller.signal.aborted) setExtra(old => ({ ...old, [agent]: entry }));
    };
    loadCatalog(agent, false, controller.signal).then(result => addResult({ sessions: result.sessions }),
      e => addResult({ error: String(e) }));
    return () => controller.abort();
  }, [agent, current, loadCatalog, catalogs[agent]?.loading]);
  const term = query.trim().toLowerCase();
  const taken = new Set(linked.filter(l => l.backendId === agent).map(l => l.sessionId));
  const matches = current?.sessions?.filter(s => !taken.has(s.id) && (!term ||
    [s.displayName, s.cwd, s.id].some(value => value.toLowerCase().includes(term))));
  return <div className="nb-picker">
    <div className="nb-row">
      <ChoiceSelect label="Agent" value={agent} choices={agents} onChange={id => { setAgent(id); setLimit(50); }} />
      <input type="search" placeholder="Search sessions…" aria-label="Search sessions to link" value={query}
        onChange={e => { setQuery(e.target.value); setLimit(50); }} />
    </div>
    <div>{matches?.length ? matches.slice(0, limit).map(s => <button className="secondary" key={s.id}
      onClick={() => add({ backendId: s.backendId, sessionId: s.id, title: (s.displayName || s.id).slice(0, 500) })}>
      <strong>{s.displayName}</strong><small>{s.cwd} · {s.id.slice(0, 8)}</small>
    </button>) : <small>{current?.error ?? (matches ? "No matching sessions" : "Loading sessions…")}</small>}
      {matches && matches.length > limit && <button className="secondary" onClick={() => setLimit(limit + 50)}>Show more sessions</button>}
    </div>
  </div>;
}

const priorities = notePriorities.map(id => ({ id, name: id }));
function draftOf({ title, body, columnId, priority, due, checklist, links }: NoteDraft): NoteDraft {
  return { title, body, columnId, priority, due, checklist, links };
}

export function NoteDialog({ initial, columnId, defaultDue = "", columns, save, close, error, busy, inlineHeader, onDirty, ...source }:
    Controls & SessionSource & { initial?: BoardNote; columnId: number; defaultDue?: string; inlineHeader?: InlineHeader; onDirty?(id: number, dirty: boolean): void }) {
  const saved = initial;
  const [draft, setDraft] = useState<NoteDraft>(() => initial ? draftOf(initial) :
    { title: "", body: "", columnId, priority: "None", due: defaultDue, checklist: [], links: [] });
  const [editing, setEditing] = useState(!initial);
  const [preview, setPreview] = useState(false);
  const [addingLink, setAddingLink] = useState(false);
  const [item, setItem] = useState("");
  const [update, setUpdate] = useState("");
  const [editingId, setEditingId] = useState<number>();
  const [deletingId, setDeletingId] = useState<number>();
  const [modified, setModified] = useState(false);
  const dirty = modified || !!item.trim() || !!update.trim();
  useLayoutEffect(() => {
    if (initial && onDirty && dirty) {
      onDirty(initial.id, true);
      return () => onDirty(initial.id, false);
    }
  }, [initial?.id, dirty, onDirty]);
  const change = (patch: Partial<NoteDraft>) => {
    setDraft(old => ({ ...old, ...patch }));
    setModified(true);
  };
  const body = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLTextAreaElement>(null);
  async function persist(action: NoteBoardAction) {
    const result = await save(action);
    if (!result?.note) return false;
    setDraft(draftOf(result.note));
    return true;
  }
  const withItem = () => item.trim() ? [...draft.checklist, { text: item.trim(), done: false }] : draft.checklist;
  function addItem() {
    if (!item.trim()) return;
    change({ checklist: withItem() });
    setItem("");
  }
  function saveNote(note: NoteDraft) {
    return persist(saved ? { type: "note.edit", id: saved.id, revision: saved.revision, note } : { type: "note.add", note });
  }
  async function submit() {
    if (!draft.title.trim() || busy) return;
    if (await saveNote({ ...draft, checklist: withItem() })) {
      if (!saved) return close();
      setModified(false);
      setEditing(false);
      setItem("");
      setAddingLink(false);
      setPreview(false);
      body.current?.scrollIntoView({ block: "start" });
    }
  }
  function setLinks(links: NoteLink[]) {
    if (editing) change({ links });
    else void saveNote({ ...draft, links });
    setAddingLink(false);
  }
  async function post() {
    if (!saved || !update.trim()) return;
    if (await persist(editingId ? { type: "comment.edit", id: saved.id, revision: saved.revision, commentId: editingId, text: update }
      : { type: "comment.add", id: saved.id, text: update })) {
      setUpdate("");
      setEditingId(undefined);
      requestAnimationFrame(() => log.current?.scrollIntoView({ block: "nearest" }));
    }
  }

  return <Modal {...{ close, error, busy, dirty, inlineHeader }} title={!saved ? "New note" : editing ? "Edit note" : "Note"}
    remove={saved && !editing ? { label: "Delete note", warning: "Delete this note and its updates? Linked sessions are kept.", async run() {
      if (await save({ type: "note.delete", id: saved.id, revision: saved.revision })) close();
    } } : undefined}
    actions={editing ? <button className="compact-button" disabled={busy || !draft.title.trim()} onClick={submit}>
      {saved ? "Save" : "Create note"}</button> : <>
      <NoteUpdated value={saved?.updatedAt} />
      <button className="secondary compact-button" disabled={busy || !!update.trim()} onClick={() => {
        setEditing(true); setEditingId(undefined); setDeletingId(undefined);
        requestAnimationFrame(() => body.current?.scrollIntoView({ block: "start" }));
      }}>Edit note</button>
    </>}>
    <div ref={body} className="nb-fields">
      {editing ? <>
        <label>Title<input autoFocus value={draft.title} maxLength={200} placeholder="What do you want to track?"
          onChange={e => change({ title: e.target.value })} onKeyDown={e => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
          }} /></label>
        <div className="nb-properties">
          <div>Column<ChoiceSelect label="Column" value={String(draft.columnId)} choices={columns.map(c => ({ id: String(c.id), name: c.name }))}
            onChange={id => change({ columnId: Number(id) })} /></div>
          <div>Priority<ChoiceSelect label="Priority" value={draft.priority} choices={priorities}
            onChange={id => change({ priority: id as NotePriority })} /></div>
          <label>Due date<input type="date" value={draft.due} onChange={e => change({ due: e.target.value })} /></label>
        </div>
        <div className="nb-section-heading"><h3>Notes</h3>
          <button className="secondary compact-button" onClick={() => setPreview(!preview)}>{preview ? "Write" : "Preview"}</button></div>
        {preview ? <Preview text={draft.body || "No notes yet."} /> :
          <textarea aria-label="Markdown" value={draft.body} placeholder="Add details in Markdown…" rows={5} maxLength={100000}
            onChange={e => change({ body: e.target.value })} />}
      </> : draft.body && <Preview text={draft.body} />}
    </div>
    {(editing || !!draft.checklist.length) && <section>
      <h3>Checklist {draft.checklist.length > 0 && <small>{draft.checklist.filter(i => i.done).length}/{draft.checklist.length}</small>}</h3>
      {draft.checklist.map((task, index) => <div className="nb-row" key={index}>
        <label className="nb-check"><input type="checkbox" checked={task.done} onChange={() => {
          const checklist = draft.checklist.map((t, i) => i === index ? { ...t, done: !t.done } : t);
          if (editing) change({ checklist });
          else void saveNote({ ...draft, checklist });
        }} /><span>{task.text}</span></label>
        {editing && <button className="nb-remove" aria-label={"Remove " + task.text}
          onClick={() => change({ checklist: draft.checklist.filter((_, i) => i !== index) })}>×</button>}
      </div>)}
      {editing && <div className="nb-row"><input maxLength={500} value={item} placeholder="Add a checklist item…" aria-label="Checklist item"
        onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) addItem(); }} onChange={e => setItem(e.target.value)} />
        <button className="secondary compact-button" disabled={!item.trim()} onClick={addItem}>Add</button></div>}
    </section>}
    <section>
      <div className="nb-section-heading"><h3>Sessions <small>{draft.links.length || ""}</small></h3>
        <button className="secondary compact-button" onClick={() => setAddingLink(!addingLink)}>{addingLink ? "Cancel" : "+ Link session"}</button>
      </div>
      {addingLink && <SessionPicker {...source} linked={draft.links} add={link => setLinks([...draft.links, link])} />}
      {draft.links.map(link => {
        const agent = agents.find(a => a.id === link.backendId);
        const current = source.catalogs[link.backendId]?.sessions?.find(s => s.id === link.sessionId);
        return <div className="nb-row" key={link.backendId + ":" + link.sessionId}>
          <button className="nb-linked secondary" title={link.sessionId} disabled={!initial} onClick={() => source.onOpen(link)}>
            <span>{current?.displayName || link.title}</span><small>{agent?.name} ›</small></button>
          {editing && <button className="nb-remove" aria-label={"Unlink " + link.title}
            onClick={() => setLinks(draft.links.filter(l => l !== link))}>×</button>}
        </div>;
      })}
    </section>
    {saved && !editing && <section>
      <h3>Updates <small>{saved.comments.length || ""}</small></h3>
      {saved.comments.map(entry => <div key={entry.id} className="nb-update">
        <div className="nb-row"><SessionTimestamp value={entry.createdAt} />
          {deletingId === entry.id ? <>
            <button className="secondary compact-button" onClick={() => setDeletingId(undefined)}>Cancel</button>
            <button className="danger compact-button" onClick={async () => {
              if (await persist({ type: "comment.delete", commentId: entry.id, id: saved.id, revision: saved.revision })) setDeletingId(undefined);
            }}>Delete update</button>
          </> : <>
            <button className="nb-remove" disabled={!!update.trim()} onClick={() => {
              setEditingId(entry.id); setUpdate(entry.text); setDeletingId(undefined); log.current?.focus();
            }}>Edit</button>
            <button className="nb-remove" aria-label="Remove update" disabled={editingId === entry.id}
              onClick={() => setDeletingId(entry.id)}>×</button>
          </>}
        </div>
        <p>{entry.text}</p>
      </div>)}
      <textarea ref={log} rows={2} maxLength={8000} aria-label="Progress update" value={update} placeholder="Record progress, decisions or next steps…"
        onChange={e => setUpdate(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) void post();
        }} />
      <div className="nb-row nb-post">
        {editingId && <button className="secondary compact-button" onClick={() => { setEditingId(undefined); setUpdate(""); }}>Cancel</button>}
        <button className="compact-button" disabled={!update.trim()} onClick={post}>{editingId ? "Save update" : "Add update"}</button>
      </div>
    </section>}
  </Modal>;
}
