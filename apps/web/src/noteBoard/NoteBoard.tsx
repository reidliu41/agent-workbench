import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { notePriorities, type BoardNote, type NativeCliSession, type NoteLink, type NoteBoardAction, type NoteBoardData,
  type NoteBoardResult, type NoteColumn, type NoteSummary } from "@agent-workbench/protocol";
import { agents } from "../AgentSelector";
import { PinIcon } from "../SessionActions";
import { Divider } from "../pulls/Divider";
import { ChoiceSelect } from "../ChoiceSelect";
import { ColumnDialog, NoteDialog, type SessionSource } from "./Dialogs";
import { useBoardDrag } from "./useBoardDrag";
import "./board.css";

type Props = Omit<SessionSource, "onOpen"> & {
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
  activeSession?: NativeCliSession;
  onOpen(session: NativeCliSession): void;
};
const layoutKey = "agent-workbench.note-board-layout";
type Panel = { kind: "column"; column?: NoteColumn } | { kind: "note"; columnId: number };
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
  columns: "M3 4h18v16H3z M9 4v16m6-16v16",
  stacked: "M3 4h18v16H3z M3 9h18M3 15h18",
  expand: "m9 5 7 7-7 7",
  reload: "M20 4v6h-6 M19 10a7.5 7.5 0 1 0 0 5",
};
function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"><path d={paths[name]} /></svg>;
}

// On a collapsed card fetch only on demand, and cache just the menu for this revision.
function LinkedSessions({ note, detail, source, api }: {
  note: NoteSummary; detail?: BoardNote; source: SessionSource; api: Props["api"];
}) {
  const [links, setLinks] = useState<NoteLink[]>();
  const [failed, setFailed] = useState(false);
  const options = detail?.links ?? links;
  async function load() {
    if (options) return;
    setFailed(false);
    try {
      const result = await api<Pick<BoardNote, "links">>(url + "/" + note.id + "?linksOnly=1");
      setLinks(result.links);
    } catch { setFailed(true); }
  }
  const choices = useMemo(() => options?.map(link => ({
    id: link.backendId + ":" + link.sessionId,
    name: (source.catalogs[link.backendId]?.sessions?.find(s => s.id === link.sessionId)?.displayName || link.title)
      + " · " + (agents.find(a => a.id === link.backendId)?.name ?? link.backendId),
  })), [options, source.catalogs]);
  const message = failed ? "Couldn't load sessions. Reopen to retry." : options ? "No linked sessions" : "Loading sessions…";
  return <ChoiceSelect className="nb-links" label="Linked sessions" value={String(note.linkCount)}
    choices={choices?.length ? choices : [{ id: "", name: message }]} onOpen={load}
    onChange={id => {
      const link = options?.find(item => item.backendId + ":" + item.sessionId === id);
      if (link) source.onOpen(link);
    }}><Icon name="links" /></ChoiceSelect>;
}

const Metadata = React.memo(function Metadata({ note, today, column, children }: {
  note: NoteSummary; today: string; column: NoteColumn; children?: React.ReactNode;
}) {
  const overdue = !column.completed && note.due < today;
  return (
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
      {children}
    </span>
  );
});

export default function NoteBoard({ api, activeSession, onOpen, backendId, catalogs, loadCatalog }: Props) {
  const [stacked, setStacked] = useState(() => {
    try { return localStorage.getItem(layoutKey) === "stacked"; } catch { return false; }
  });
  function toggleLayout() {
    setStacked(!stacked);
    try { localStorage.setItem(layoutKey, stacked ? "columns" : "stacked"); } catch { /* Storage may be disabled. */ }
  }
  const [expanded, setExpanded] = useState(() => new Map<number, BoardNote>());
  const [dirty, setDirty] = useState(() => new Set<number>());
  const onDirty = useCallback((id: number, value: boolean) => {
    setDirty(previous => {
      const next = new Set(previous);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const [board, setBoard] = useState<NoteBoardData>();
  const [panel, setPanel] = useState<Panel>();
  const [query, setQuery] = useState("");
  const [priority, setPriority] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const track = useRef<HTMLDivElement>(null);

  const opening = useRef<AbortController>(undefined);
  useEffect(() => () => opening.current?.abort(), []);
  async function openSession(link: NoteLink) {
    opening.current?.abort();
    const controller = new AbortController();
    opening.current = controller;
    setError("");
    try {
      const match = (s: NativeCliSession) => s.id === link.sessionId;
      const session = catalogs[link.backendId]?.sessions?.find(match) ??
        (await loadCatalog(link.backendId, false, controller.signal)).sessions.find(match);
      if (controller.signal.aborted) return;
      if (!session) throw new Error("Linked session not found. Check the link or refresh Sessions.");
      onOpen(session);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    }
  }
  const source = { backendId, catalogs, loadCatalog, onOpen: openSession };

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
  function acceptBoard(result: NoteBoardResult) {
    setBoard({ columns: result.columns, cards: result.cards });
    setExpanded(previous => {
      if (!previous.size) return previous;
      const next = new Map<number, BoardNote>();
      for (const card of result.cards) {
        const old = previous.get(card.id);
        if (!old) continue;
        if (result.note?.id === card.id) next.set(card.id, result.note);
        else if (old.revision === card.revision || dirty.has(card.id)) next.set(card.id, old);
      }
      return next;
    });
  }
  function refresh() { void request(() => api<NoteBoardData>(url), acceptBoard); }
  useEffect(refresh, []);
  function reveal(id?: number) {
    const selector = id ? '[data-card="' + id + '"]' : ".nb-column:last-child";
    requestAnimationFrame(() => track.current?.querySelector(selector)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  }
  function expand(id: number) {
    void request(() => api<BoardNote>(url + "/" + id), note => {
      setExpanded(previous => new Map(previous).set(id, note));
      reveal(id);
    });
  }
  function collapse(id: number) {
    setExpanded(previous => {
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
    setError("");
  }
  function save(action: NoteBoardAction) {
    return request(() => api<NoteBoardResult>(url, { method: "PATCH", body: JSON.stringify(action) }), result => {
      acceptBoard(result);
      if (action.type === "note.add") {
        if (!action.note.title.toLowerCase().includes(query.trim().toLowerCase())) setQuery("");
        if (priority && action.note.priority !== priority) setPriority("");
      }
      if (action.type === "column.add" || result.note) reveal(result.note?.id);
    });
  }
  const drag = useBoardDrag(save);
  const grouped = useMemo(() => {
    const groups = new Map<number, NoteSummary[]>();
    const term = query.trim().toLowerCase();
    for (const card of board?.cards ?? []) {
      if (!dirty.has(card.id) && ((priority && priority !== card.priority) || (term && !card.title.toLowerCase().includes(term)))) continue;
      const group = groups.get(card.columnId);
      if (group) group.push(card);
      else groups.set(card.columnId, [card]);
    }
    return groups;
  }, [board, priority, query, dirty]);
  const columns = board?.columns ?? [];
  const count = (c: NoteColumn) => grouped.get(c.id)?.length ?? 0;
  const done = columns.reduce((n, c) => n + (c.completed ? count(c) : 0), 0);
  const total = columns.reduce((n, c) => n + count(c), 0);
  const today = localDay();
  const dialog = { busy, error, save, columns, close() { setPanel(undefined); setError(""); } };
  const newNote = (columnId: number) => setPanel({ kind: "note", columnId });
  const defaultColumn = columns.find(c => !c.completed) ?? columns[0];

  function entry(note: NoteSummary, column: NoteColumn) {
    const detail = expanded.get(note.id);
    const header = (toggle: () => void) => <div className="nb-card" onPointerDown={e => !busy && !dirty.has(note.id) && drag(e, note)}>
      <button className="nb-toggle" aria-expanded={!!detail} onClick={toggle}>
        <Icon name="expand" /><strong title={note.title}>{note.title}</strong>
      </button>
      <button className="nb-pin" disabled={busy || dirty.has(note.id)} title={note.pinned ? "Unpin note" : "Pin note"}
        aria-pressed={!!note.pinned} onClick={() => save({ type: "note.pin", id: note.id, revision: note.revision, pinned: !note.pinned })}>
        <PinIcon />
      </button>
      <span className="nb-grip" aria-hidden="true" />
      <Metadata note={note} column={column} today={today}>
        {!!note.linkCount && <LinkedSessions key={note.revision} note={note} detail={detail} source={source} api={api} />}
      </Metadata>
    </div>;
    return <div key={note.id} className="nb-entry" data-card={note.id} data-pinned={!!note.pinned}>
      {detail ? <NoteDialog {...dialog} {...source} initial={detail} columnId={column.id} inlineHeader={header}
        error="" close={() => collapse(note.id)} onDirty={onDirty} /> : header(() => expand(note.id))}
    </div>;
  }

  return <><section className="note-board" aria-label="Note Board">
    <header className="nb-bar">
      <div className="nb-heading"><h2>Note Board</h2>{board && <span>{total - done} open · {done} done</span>}</div>
      <div className="nb-search">
        <input type="search" aria-label="Search note titles" placeholder="Search note titles…" value={query} onChange={e => setQuery(e.target.value)} />
        <ChoiceSelect label="Filter by priority" choices={filters} value={priority} onChange={setPriority} />
      </div>
      <div className="nb-row">
        <button className="secondary compact-button nb-layout" aria-label="Stacked layout" aria-pressed={stacked}
          title={stacked ? "Switch to columns" : "Stack columns vertically"} onClick={toggleLayout}>
          <Icon name={stacked ? "stacked" : "columns"} /><span>Layout</span>
        </button>
        <button className="secondary compact-button" title="Refresh" aria-label="Refresh notes" disabled={busy} onClick={refresh}><Icon name="reload" /></button>
        <button className="secondary compact-button" disabled={!board || busy} onClick={() => setPanel({ kind: "column" })}>+ Column</button>
        <button className="compact-button" disabled={!defaultColumn || busy} onClick={() => defaultColumn && newNote(defaultColumn.id)}>+ Note</button>
      </div>
    </header>
    {!panel && error && <div className="error" role="alert">{error}</div>}
    {!board && busy && <p className="empty">Loading notes…</p>}
    <div className="nb-track" data-layout={stacked ? "stacked" : "columns"} ref={track}>
      {columns.map(c => <section className="nb-column" key={c.id} data-column={c.id} aria-label={c.name}>
        <header data-color={c.color} onPointerDown={e => !busy && drag(e, c)}>
          <span className="nb-grip" aria-hidden="true" />
          <h3 title={c.name}>{c.name}</h3><span className="nb-count">{count(c)}</span>
          <button title={"Add note to " + c.name} disabled={busy} onClick={() => newNote(c.id)}>+</button>
          <button title={"Edit column " + c.name} disabled={busy} onClick={() => setPanel({ kind: "column", column: c })}>•••</button>
        </header>
        <div className="nb-list">
          {grouped.get(c.id)?.map(note => entry(note, c))}
          {!count(c) && (query || priority) && <p className="nb-empty">No matching notes</p>}
          <button className="nb-add" disabled={busy} onClick={() => newNote(c.id)}>+ Add note</button>
        </div>
      </section>)}
    </div>
    {panel?.kind === "column" && <ColumnDialog {...dialog} stacked={stacked} column={panel.column}
      canDelete={columns.length > 1 && !board?.cards.some(n => n.columnId === panel.column?.id)} />}
    {panel?.kind === "note" && <NoteDialog {...dialog} {...source} columnId={panel.columnId} defaultDue={today} />}
  </section>
    {activeSession && <Divider session="notes" />}
  </>;
}
