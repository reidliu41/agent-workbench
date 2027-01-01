import React, { useEffect, useMemo, useRef, useState } from "react";
import { notePriorities, type BoardNote, type NoteBoardAction, type NoteBoardData,
  type NoteBoardResult, type NoteColumn, type NoteSummary } from "@agent-workbench/protocol";
import { ChoiceSelect } from "../ChoiceSelect";
import { ColumnDialog, NoteDialog, type SessionSource } from "./Dialogs";
import { useBoardDrag } from "./useBoardDrag";
import "./board.css";

type Props = SessionSource & { api: <T>(path: string, init?: RequestInit) => Promise<T> };
type Panel = { kind: "column"; column?: NoteColumn } | { kind: "note"; columnId: number; note?: BoardNote };
const url = "/api/note-board";
const filters = [{ id: "", name: "All priorities" }, ...notePriorities.map(id => ({ id, name: id }))];

function localDay() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

const paths = {
  due: "M4 5h16v15H4z M8 3v4m8-4v4M4 10h16",
  checks: "M4 4h16v16H4z M8 12l3 3 5-6",
  updates: "M3 4h18v13H9l-5 4V4 M8 9h8m-8 4h5",
  links: "M9 15l6-6 M7 10l-2 2a5 5 0 0 0 7 7l2-2m-4-10 2-2a5 5 0 0 1 7 7l-2 2",
  reload: "M20 4v6h-6 M19 10a7.5 7.5 0 1 0 0 5",
};
function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"><path d={paths[name]} /></svg>;
}

const Card = React.memo(function Card({ note, today, column }: { note: NoteSummary; today: string; column: NoteColumn }) {
  const overdue = !column.completed && note.due < today;
  return <>
    <strong title={note.title}>{note.title}</strong>
    <span className="nb-grip" aria-hidden="true" />
    <span className="nb-meta">
      {note.priority !== "None" && <span className="nb-priority" data-priority={note.priority}>{note.priority}</span>}
      <span className="nb-stage" data-color={column.color} title={column.name}>{column.name}</span>
      {note.due && <span className="nb-due" data-late={overdue} title={"Due " + note.due}>
        <Icon name="due" /><time dateTime={note.due}>{!column.completed && note.due === today ? "Today" :
          <><span className="nb-year">{note.due.slice(0, 5)}</span>{note.due.slice(5)}</>}</time>
      </span>}
      {!!note.itemCount && <span className="nb-checklist" title="Checklist"><Icon name="checks" />{note.checkedCount}/{note.itemCount}
        <progress value={note.checkedCount} max={note.itemCount} /></span>}
      {!!note.commentCount && <span title="Updates"><Icon name="updates" />{note.commentCount}</span>}
      {!!note.linkCount && <span title="Linked sessions"><Icon name="links" />{note.linkCount}</span>}
    </span>
  </>;
});

export default function NoteBoard({ api, ...source }: Props) {
  const [board, setBoard] = useState<NoteBoardData>();
  const [panel, setPanel] = useState<Panel>();
  const [query, setQuery] = useState("");
  const [priority, setPriority] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const track = useRef<HTMLDivElement>(null);

  async function request<T>(get: () => Promise<T>, accept: (value: T) => void) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const value = await get();
      accept(value);
      return value;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(!board && /not found|404/i.test(message)
        ? "Note Board needs the updated gateway. Run aw restart on the Workbench machine, then refresh." : message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function refresh() { void request(() => api<NoteBoardData>(url), setBoard); }
  useEffect(refresh, []);
  function open(id: number) {
    void request(() => api<BoardNote>(url + "/" + id), note => setPanel({ kind: "note", note, columnId: note.columnId }));
  }
  function save(action: NoteBoardAction) {
    return request(() => api<NoteBoardResult>(url, { method: "PATCH", body: JSON.stringify(action) }), result => {
      setBoard({ columns: result.columns, cards: result.cards });
      if (action.type === "note.add") {
        if (!action.note.title.toLowerCase().includes(query.trim().toLowerCase())) setQuery("");
        if (priority && action.note.priority !== priority) setPriority("");
      }
      if (action.type === "column.add" || action.type === "note.add" ||
          (action.type === "note.edit" && board?.cards.find(c => c.id === action.id)?.columnId !== action.note.columnId)) {
        const selector = result.note ? '[data-card="' + result.note.id + '"]' : ".nb-column:last-child";
        requestAnimationFrame(() => track.current?.querySelector(selector)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
      }
    });
  }
  const drag = useBoardDrag(save);
  const grouped = useMemo(() => {
    const groups = new Map<number, NoteSummary[]>();
    const term = query.trim().toLowerCase();
    for (const card of board?.cards ?? []) {
      if ((priority && priority !== card.priority) || (term && !card.title.toLowerCase().includes(term))) continue;
      const group = groups.get(card.columnId);
      if (group) group.push(card);
      else groups.set(card.columnId, [card]);
    }
    return groups;
  }, [board, priority, query]);
  const columns = board?.columns ?? [];
  const count = (c: NoteColumn) => grouped.get(c.id)?.length ?? 0;
  const done = columns.reduce((n, c) => n + (c.completed ? count(c) : 0), 0);
  const total = columns.reduce((n, c) => n + count(c), 0);
  const today = localDay();
  const dialog = { busy, error, save, columns, close() { setPanel(undefined); setError(""); } };
  const newNote = (columnId: number) => setPanel({ kind: "note", columnId });
  const defaultColumn = columns.find(c => !c.completed) ?? columns[0];

  return <section className="note-board" aria-label="Note Board">
    <header className="nb-bar">
      <div className="nb-heading"><h2>Note Board</h2>{board && <span>{total - done} open · {done} done</span>}</div>
      <div className="nb-search">
        <input type="search" aria-label="Search note titles" placeholder="Search note titles…" value={query} onChange={e => setQuery(e.target.value)} />
        <ChoiceSelect label="Filter by priority" choices={filters} value={priority} onChange={setPriority} />
      </div>
      <div className="nb-row">
        <button className="secondary compact-button" title="Refresh" aria-label="Refresh notes" disabled={busy} onClick={refresh}><Icon name="reload" /></button>
        <button className="secondary compact-button" disabled={!board || busy} onClick={() => setPanel({ kind: "column" })}>+ Column</button>
        <button className="compact-button" disabled={!defaultColumn || busy} onClick={() => defaultColumn && newNote(defaultColumn.id)}>+ Note</button>
      </div>
    </header>
    {!panel && error && <div className="error" role="alert">{error}</div>}
    {!board && busy && <p className="empty">Loading notes…</p>}
    <div className="nb-track" ref={track}>
      {columns.map(c => <section className="nb-column" key={c.id} data-column={c.id} aria-label={c.name}>
        <header data-color={c.color} onPointerDown={e => !busy && drag(e, c)}>
          <span className="nb-grip" aria-hidden="true" />
          <h3 title={c.name}>{c.name}</h3><span className="nb-count">{count(c)}</span>
          <button title={"Add note to " + c.name} disabled={busy} onClick={() => newNote(c.id)}>+</button>
          <button title={"Edit column " + c.name} disabled={busy} onClick={() => setPanel({ kind: "column", column: c })}>•••</button>
        </header>
        <div className="nb-list">
          {grouped.get(c.id)?.map(note => <button key={note.id} className="nb-card" data-card={note.id}
            onPointerDown={e => !busy && drag(e, note)} onClick={() => open(note.id)}>
            <Card note={note} column={c} today={today} />
          </button>)}
          {!count(c) && (query || priority) && <p className="nb-empty">No matching notes</p>}
          <button className="nb-add" disabled={busy} onClick={() => newNote(c.id)}>+ Add note</button>
        </div>
      </section>)}
    </div>
    {panel?.kind === "column" && <ColumnDialog {...dialog} column={panel.column}
      canDelete={columns.length > 1 && !board?.cards.some(n => n.columnId === panel.column?.id)} />}
    {panel?.kind === "note" && <NoteDialog {...dialog} {...source} initial={panel.note} columnId={panel.columnId} />}
  </section>;
}
