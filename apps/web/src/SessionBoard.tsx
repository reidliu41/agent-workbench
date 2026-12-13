import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SESSION_BOARD_COLUMNS, moveSessionOnBoard, populateSessionBoard } from "@agent-workbench/protocol";
import type { MoveSessionBoardRequest, NativeCliSession, SessionBoardColumn, SessionBoardState, SessionTag, SessionStack } from "@agent-workbench/protocol";
import { PinIcon, SessionActionButton, type SessionMenuHandler } from "./SessionActions";
import { SessionActivityIcon } from "./SessionActivity";
import { SessionTagBadges, TagFilter } from "./SessionTags";
import { SessionCardDetailsButton, type SessionCardDetails } from "./SessionCardDetails";
import { SessionTimestamp } from "./SessionTimestamp";
import type { BoardViewport } from "./useWorkspaceNavigation";

const labels = { todo: "To do", doing: "Doing", done: "Done" };
const emptyBoard = (): SessionBoardState => ({ todo: [], doing: [], done: [] });

export function SessionBoard({ backendId, backendName, sessions, loading, onOpen, onLoad, onMove, onSessionMenu, tags, sessionTags, selectedTags, tagsLoaded, onTagsChange, onManageTags, stacks, onViewStack, viewport, restoreKey, onViewportChange, cardDetails }: {
  backendId: string;
  backendName: string;
  sessions: NativeCliSession[];
  loading: boolean;
  onOpen: (session: NativeCliSession) => void;
  onLoad: (backendId: string) => Promise<SessionBoardState>;
  onMove: (move: MoveSessionBoardRequest) => Promise<SessionBoardState>;
  onSessionMenu: SessionMenuHandler;
  tags: SessionTag[]; sessionTags: Record<string, string[]>; selectedTags: string[]; tagsLoaded: boolean;
  onTagsChange: (ids: string[]) => void; onManageTags: () => void;
  stacks: SessionStack[]; onViewStack: (id: string) => void;
  viewport?: BoardViewport; restoreKey: string; onViewportChange: (viewport: BoardViewport) => void;
  cardDetails: SessionCardDetails;
}): React.JSX.Element {
  const [saved, setSaved] = useState<SessionBoardState>(emptyBoard);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [dragging, setDragging] = useState<string>();
  const [pointer, setPointer] = useState({ x: 0, y: 0 });
  const [target, setTarget] = useState<{ column: SessionBoardColumn; beforeSessionId?: string }>();
  const boardRef = useRef<HTMLElement>(null);
  const cancelDragRef = useRef<(() => void) | undefined>(undefined);
  const dragRef = useRef<string | undefined>(undefined);
  const savingRef = useRef(false);
  const revision = useRef(0);
  const sessionIds = sessions.map((session) => session.id);
  const signature = JSON.stringify(sessionIds);
  const restored = useRef<string | undefined>(undefined);

  useEffect(() => () => cancelDragRef.current?.(), []);

  useEffect(() => {
    let disposed = false;
    async function refresh(): Promise<void> {
      if (savingRef.current) return;
      const version = ++revision.current;
      try {
        const board = await onLoad(backendId);
        if (!disposed && version === revision.current) { setSaved(board); setLoaded(true); setError(undefined); }
      } catch (failure) {
        if (!disposed && version === revision.current) setError(String(failure));
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { disposed = true; window.removeEventListener("focus", refresh); };
  }, [backendId, signature, onLoad]);

  const board = populateSessionBoard(saved, sessionIds);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  for (const column of SESSION_BOARD_COLUMNS) board[column].sort((left, right) => Number(Boolean(byId.get(right)?.customization?.pinned)) - Number(Boolean(byId.get(left)?.customization?.pinned)));

  function saveViewport(): void {
    const root = boardRef.current;
    if (!root || restored.current !== restoreKey) return;
    const columns: BoardViewport["columns"] = {};
    for (const column of SESSION_BOARD_COLUMNS) columns[column] = root.querySelector(`[data-column="${column}"] .session-board-cards`)?.scrollTop ?? 0;
    onViewportChange({ left: root.querySelector(".session-board-columns")?.scrollLeft ?? 0, columns });
  }
  useLayoutEffect(() => {
    if (!loaded || loading || restored.current === restoreKey || !boardRef.current) return;
    const root = boardRef.current;
    const horizontal = root.querySelector(".session-board-columns");
    if (horizontal) horizontal.scrollLeft = viewport?.left ?? 0;
    for (const column of SESSION_BOARD_COLUMNS) {
      const list = root.querySelector(`[data-column="${column}"] .session-board-cards`);
      if (list) list.scrollTop = viewport?.columns[column] ?? 0;
    }
    restored.current = restoreKey;
  }, [loaded, loading, signature, saved, restoreKey, viewport]);

  async function move(sessionId: string, column: SessionBoardColumn, beforeSessionId?: string): Promise<void> {
    if (savingRef.current || !loaded) return;
    const previous = saved;
    const version = ++revision.current;
    const input = { backendId, sessionId, column, beforeSessionId };
    savingRef.current = true;
    setSaving(true);
    setError(undefined);
    setSaved(moveSessionOnBoard(board, sessionIds, input));
    try {
      const result = await onMove(input);
      if (version === revision.current) setSaved(result);
    } catch (failure) {
      if (version === revision.current) { setSaved(previous); setError(`Could not save this move. ${String(failure)}`); }
    } finally { savingRef.current = false; setSaving(false); }
  }

  function endDrag(): void {
    setDragging(undefined);
    setTarget(undefined);
    // A drag must never also open the card on pointer release.
    window.setTimeout(() => { dragRef.current = undefined; }, 0);
  }

  function startDrag(event: React.PointerEvent<HTMLElement>, sessionId: string): void {
    if (!loaded || savingRef.current || !event.isPrimary || event.button !== 0 || (event.target as HTMLElement).closest("select, [data-session-action]")) return;
    cancelDragRef.current?.();
    const source = event.currentTarget;
    const pointerId = event.pointerId;
    const origin = { x: event.clientX, y: event.clientY };
    let point = origin;
    let active = false;
    let frame: number | undefined;
    let destination: typeof target;

    function locate(): { element: HTMLElement; column: SessionBoardColumn } | undefined {
      const element = document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>("[data-column]");
      if (!element || !boardRef.current?.contains(element)) return;
      return { element, column: element.dataset.column as SessionBoardColumn };
    }

    function updateTarget(): void {
      const hit = locate();
      let next: typeof target;
      if (hit) {
        const card = document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>("[data-session-id]");
        const id = card?.dataset.sessionId;
        const ids = board[hit.column].filter((item) => byId.has(item) && item !== sessionId);
        let beforeSessionId: string | undefined;
        if (card && id && id !== sessionId) {
          const aboveMiddle = point.y < card.getBoundingClientRect().top + card.offsetHeight / 2;
          beforeSessionId = aboveMiddle ? id : ids[ids.indexOf(id) + 1];
        } else if (id === sessionId) {
          const preceding = board[hit.column].slice(0, board[hit.column].indexOf(sessionId)).filter((item) => byId.has(item));
          beforeSessionId = ids[preceding.length];
        }
        next = { column: hit.column, beforeSessionId };
      }
      if (next?.column !== destination?.column || next?.beforeSessionId !== destination?.beforeSessionId) {
        destination = next;
        setTarget(next);
      }
    }

    function autoScroll(): void {
      if (!active) return;
      const list = locate()?.element.querySelector<HTMLElement>(".session-board-cards");
      if (list) {
        const bounds = list.getBoundingClientRect();
        const step = point.y < bounds.top + 45 ? -8 : point.y > bounds.bottom - 45 ? 8 : 0;
        if (step) { list.scrollTop += step; updateTarget(); }
      }
      frame = window.requestAnimationFrame(autoScroll);
    }

    function pointerMove(moveEvent: PointerEvent): void {
      if (moveEvent.pointerId !== pointerId) return;
      point = { x: moveEvent.clientX, y: moveEvent.clientY };
      if (!active && Math.hypot(point.x - origin.x, point.y - origin.y) < 6) return;
      if (!active) {
        active = true;
        dragRef.current = sessionId;
        setDragging(sessionId);
        source.setPointerCapture(pointerId);
        frame = window.requestAnimationFrame(autoScroll);
      }
      moveEvent.preventDefault();
      setPointer(point);
      updateTarget();
    }

    function cleanup(): void {
      window.removeEventListener("pointermove", pointerMove);
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("blur", cancel);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId);
      cancelDragRef.current = undefined;
      endDrag();
    }
    function pointerUp(upEvent: PointerEvent): void {
      if (upEvent.pointerId !== pointerId) return;
      if (active) {
        point = { x: upEvent.clientX, y: upEvent.clientY };
        updateTarget();
        if (destination) void move(sessionId, destination.column, destination.beforeSessionId);
      }
      cleanup();
    }
    function cancel(): void { cleanup(); }
    function keyDown(keyEvent: KeyboardEvent): void { if (keyEvent.key === "Escape") { keyEvent.preventDefault(); cleanup(); } }
    cancelDragRef.current = cancel;
    window.addEventListener("pointermove", pointerMove, { passive: false });
    window.addEventListener("pointerup", pointerUp);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", keyDown);
    window.addEventListener("blur", cancel);
  }

  return (
    <section aria-label="Session board" className={`session-board ${dragging ? "is-dragging" : ""}`} onScrollCapture={saveViewport} ref={boardRef}>
      <header className="session-board-heading">
        <div><h2>Board</h2><p>{backendName} <span>·</span> {sessions.length} sessions</p></div>
        <div className="board-heading-controls"><SessionCardDetailsButton surface="board" expanded={sessions.length > 0 && sessions.every((session) => cardDetails.isExpanded(session.id))}
          disabled={loading || !sessions.length} onToggle={() => cardDetails.setAll(!sessions.every((session) => cardDetails.isExpanded(session.id)))} /><TagFilter loaded={tagsLoaded} onChange={onTagsChange} onManage={onManageTags} selected={selectedTags} tags={tags} /><small aria-live="polite">{saving ? "Saving…" : loading || !loaded ? "Loading…" : "Drag cards to organize your sessions"}</small></div>
      </header>
      {error ? <div className="error" role="alert">{error}</div> : null}
      <div className="session-board-columns">
        {SESSION_BOARD_COLUMNS.map((column) => {
          const cards = board[column].flatMap((id) => byId.has(id) ? [byId.get(id)!] : []);
          const over = target?.column === column;
          return (
            <section aria-label={labels[column]} className={`session-board-column ${over ? "drop-active" : ""}`} data-column={column} key={column}>
              <header><h3><span className={`board-column-dot ${column}`} />{labels[column]}</h3><span className="board-column-count">{cards.length}</span></header>
              <div className="session-board-cards">
                {cards.map((session) => (
                  <article className={`session-board-card ${dragging === session.id ? "dragging" : ""} ${over && target?.beforeSessionId === session.id ? "drop-before" : ""} ${cardDetails.isExpanded(session.id) ? "" : "is-collapsed"}`}
                    data-session-id={session.id} key={session.id} onDragStart={(event) => event.preventDefault()}
                    onContextMenu={(event) => { cancelDragRef.current?.(); onSessionMenu(session, event, "board"); }}
                    onPointerDown={(event) => startDrag(event, session.id)}>
                    <SessionActionButton onMenu={onSessionMenu} session={session} surface="board" />
                    <button aria-label={`Open session: ${session.displayName}`} className="session-board-card-open" onClick={() => { if (!dragRef.current) { saveViewport(); onOpen(session); } }} type="button">
                      <span className="session-board-card-title"><SessionActivityIcon session={session} /><strong>{session.displayName}</strong>{session.customization?.pinned ? <span aria-label="Pinned" className="session-pinned"><PinIcon /></span> : null}</span>
                      <small title={session.cwd}>{session.cwd}</small>
                      <SessionTagBadges ids={sessionTags[session.id]} limit={3} tags={tags} />
                    </button>
                    {stacks.filter((stack) => stack.sessionIds.includes(session.id)).map((stack) => <button className="board-stack-link" data-session-action key={stack.id} onClick={() => { saveViewport(); onViewStack(stack.id); }} title={`Open ${stack.name} in Graph`} type="button">◇ {stack.name} <span>· Step {stack.sessionIds.indexOf(session.id) + 1}</span></button>)}
                    <footer><span className="session-board-card-meta"><SessionTimestamp value={session.lastUpdated} /><code title={session.id}>{session.id.slice(0, 8)}</code></span>
                      <select aria-label={`Move ${session.displayName} to column`} disabled={!loaded || saving} onChange={(event) => void move(session.id, event.target.value as SessionBoardColumn)} value={column}>
                        {SESSION_BOARD_COLUMNS.map((id) => <option key={id} value={id}>{labels[id]}</option>)}
                      </select>
                    </footer>
                  </article>
                ))}
                {cards.length === 0 ? <p className="board-empty">{loaded && !loading ? selectedTags.length ? "No matching sessions" : "Drop sessions here" : "Loading sessions…"}</p> : null}
                {over && !target?.beforeSessionId ? <div className="board-drop-end" /> : null}
              </div>
            </section>
          );
        })}
      </div>
      {dragging ? <div aria-hidden="true" className="board-drag-preview" style={{ left: pointer.x + 14, top: pointer.y + 14 }}>
        {byId.get(dragging)?.displayName}
      </div> : null}
    </section>
  );
}
