import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SESSION_BOARD_COLUMNS, moveSessionOnBoard, populateSessionBoard } from "@agent-workbench/protocol";
import type { MoveSessionBoardRequest, NativeCliSession, SessionBoardColumn, SessionBoardState, SessionTag, SessionStack } from "@agent-workbench/protocol";
import { PinIcon, SessionActionButton, type SessionMenuHandler } from "./SessionActions";
import { SessionActivityIcon } from "./SessionActivity";
import { SessionTagBadges, TagFilter } from "./SessionTags";
import { SessionCardDetailsButton, type SessionCardDetails } from "./SessionCardDetails";
import { SessionTimestamp } from "./SessionTimestamp";
import type { BoardViewport } from "./useWorkspaceNavigation";
import { mobile } from "./mobile";
import { boardLabels as labels, watchBoardMoves } from "./boardMoves";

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
  const [dragging, setDragging] = useState<{ id: string; transform: string }>();
  const previewRef = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<{ column: SessionBoardColumn; beforeSessionId?: string }>();
  const boardRef = useRef<HTMLElement>(null);
  const cancelDragRef = useRef<(() => void) | undefined>(undefined);
  const dragRef = useRef<string | undefined>(undefined);
  const savingRef = useRef(false);
  const revision = useRef(0);
  const signature = useMemo(() => JSON.stringify(sessions.map((session) => session.id)), [sessions]);
  const restored = useRef<string | undefined>(undefined);

  useEffect(() => watchBoardMoves(backendId, board => {
    revision.current++;
    setSaved(board);
    setLoaded(true);
    setError(undefined);
  }), [backendId]);

  useEffect(() => {
    const root = boardRef.current!;
    // The browser may take over the first touchmove for scrolling. Only
    // prevent that after a long press. Quick swipes keep native scrolling.
    function touchMove(event: TouchEvent): void {
      if (dragRef.current && event.cancelable) event.preventDefault();
    }
    if (mobile) root.addEventListener("touchmove", touchMove, { passive: false });
    return () => {
      root.removeEventListener("touchmove", touchMove);
      cancelDragRef.current?.();
    };
  }, []);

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

  // Drag previews change frequently. Only rebuild the lists on catalog or board changes.
  const byId = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions]);
  const board = useMemo(() => {
    const result = populateSessionBoard(saved, sessions);
    const pinned = (id: string) => Number(Boolean(byId.get(id)?.customization?.pinned));
    for (const column of SESSION_BOARD_COLUMNS) result[column].sort((left, right) => pinned(right) - pinned(left));
    return result;
  }, [saved, sessions, byId]);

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
    setSaved(moveSessionOnBoard(board, sessions, input));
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
    const touch = mobile && event.pointerType === "touch";
    const columns = source.closest<HTMLElement>(".session-board-columns")!;
    const pointerId = event.pointerId;
    const origin = { x: event.clientX, y: event.clientY };
    let point = origin;
    let active = false;
    let moved = false;
    let hold: number | undefined;
    let frame: number | undefined;
    let lastFrame = 0;
    let destination: typeof target;

    function previewTransform(): string {
      if (!touch) return `translate3d(${point.x + 14}px, ${point.y + 14}px, 0)`;
      const x = Math.max(116, Math.min(window.innerWidth - 116, point.x));
      return `translate3d(${x}px, ${Math.max(50, point.y - 28)}px, 0) translate(-50%, -100%)`;
    }

    function updateTarget(): HTMLElement | undefined {
      const hit = document.elementFromPoint(point.x, point.y);
      let columnEl = hit?.closest<HTMLElement>("[data-column]");
      if (touch && !columnEl) {
        // Keep narrow gaps and the screen margins usable as drop targets.
        const viewport = columns.getBoundingClientRect();
        const x = Math.max(viewport.left, Math.min(point.x, viewport.right));
        for (const child of columns.children) {
          const bounds = child.getBoundingClientRect();
          if (point.y >= bounds.top && point.y <= bounds.bottom &&
              x >= bounds.left - 6 && x <= bounds.right + 6) {
            columnEl = child as HTMLElement;
            break;
          }
        }
      }
      let next: typeof target;
      if (columnEl && columns.contains(columnEl)) {
        const column = columnEl.dataset.column as SessionBoardColumn;
        let before = hit?.closest("[data-session-id]");
        if (before) {
          const bounds = before.getBoundingClientRect();
          if (point.y >= bounds.top + bounds.height / 2) before = before.nextElementSibling;
        } else if (touch) {
          // Drops in the space between cards go before the next visible card.
          const cards = columnEl.querySelector(".session-board-cards")!.children;
          let low = 0, high = cards.length;
          while (low < high) {
            const mid = (low + high) >>> 1;
            const bounds = cards[mid]!.getBoundingClientRect();
            if (point.y < bounds.top + bounds.height / 2) high = mid;
            else low = mid + 1;
          }
          before = cards.item(low);
        }
        if (before === source) before = source.nextElementSibling;
        next = { column, beforeSessionId: before?.getAttribute("data-session-id") ?? undefined };
      }
      if (next?.column !== destination?.column || next?.beforeSessionId !== destination?.beforeSessionId) {
        destination = next;
        setTarget(next);
      }
      return next && columnEl ? columnEl : undefined;
    }

    function paint(now: number): void {
      frame = undefined;
      // A grip can reach the screen edge in the very first move. Wait for
      // the drag class to disable column snapping before changing scrollLeft.
      if (!previewRef.current) {
        frame = window.requestAnimationFrame(paint);
        return;
      }
      previewRef.current.style.transform = previewTransform();
      // Scroll the board under the finger, including while it is held still.
      const elapsed = lastFrame ? Math.min(32, now - lastFrame) : 16;
      lastFrame = now;
      let scrolling = false;
      if (touch) {
        const bounds = columns.getBoundingClientRect();
        if (point.y >= bounds.top && point.y <= bounds.bottom) {
          // The grip itself is near the edge. Reordering vertically should
          // never slide the column away from under the finger.
          const dir = point.x < bounds.left + 40 && point.x < origin.x - 10 ? -1
            : point.x > bounds.right - 40 && point.x > origin.x + 10 ? 1 : 0;
          const left = columns.scrollLeft;
          if (dir) columns.scrollLeft += dir * elapsed * 0.6;
          scrolling = left !== columns.scrollLeft;
        }
      }
      const list = updateTarget()?.querySelector<HTMLElement>(".session-board-cards");
      if (list) {
        const bounds = list.getBoundingClientRect();
        const step = point.y < bounds.top + 45 ? -8 : point.y > bounds.bottom - 45 ? 8 : 0;
        const top = list.scrollTop;
        if (step) list.scrollTop += step;
        scrolling ||= top !== list.scrollTop;
      }
      if (scrolling) frame = window.requestAnimationFrame(paint);
    }

    function activate(): void {
      if (!source.isConnected) return cleanup();
      active = true;
      dragRef.current = sessionId;
      source.setPointerCapture(pointerId);
      setDragging({ id: sessionId, transform: previewTransform() });
    }

    function pointerMove(moveEvent: PointerEvent): void {
      if (moveEvent.pointerId !== pointerId) return;
      point = { x: moveEvent.clientX, y: moveEvent.clientY };
      if (!moved && Math.hypot(point.x - origin.x, point.y - origin.y) < 6) return;
      if (!active && hold !== undefined) return cleanup();
      moved = true;
      if (!active) activate();
      moveEvent.preventDefault();
      if (frame === undefined) frame = window.requestAnimationFrame(paint);
    }

    function cleanup(): void {
      if (hold !== undefined) window.clearTimeout(hold);
      window.removeEventListener("pointerdown", secondTouch, true);
      window.removeEventListener("pointermove", pointerMove);
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("blur", cancel);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId);
      cancelDragRef.current = undefined;
      if (active) endDrag();
    }
    function secondTouch(next: PointerEvent): void { if (next.pointerId !== pointerId) cleanup(); }
    function pointerUp(upEvent: PointerEvent): void {
      if (upEvent.pointerId !== pointerId) return;
      if (active && moved) {
        point = { x: upEvent.clientX, y: upEvent.clientY };
        const column = updateTarget();
        if (destination && column) {
          if (touch) column.scrollIntoView({ block: "nearest", inline: "nearest" });
          void move(sessionId, destination.column, destination.beforeSessionId);
        }
      }
      cleanup();
    }
    function cancel(): void { cleanup(); }
    function keyDown(keyEvent: KeyboardEvent): void { if (keyEvent.key === "Escape") { keyEvent.preventDefault(); cleanup(); } }
    cancelDragRef.current = cancel;
    if (touch) {
      window.addEventListener("pointerdown", secondTouch, true);
      if (!(event.target as HTMLElement).closest(".board-grip")) hold = window.setTimeout(activate, 300);
    }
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
          disabled={loading || !sessions.length} onToggle={() => cardDetails.setAll(!sessions.every((session) => cardDetails.isExpanded(session.id)))} /><TagFilter loaded={tagsLoaded} onChange={onTagsChange} onManage={onManageTags} selected={selectedTags} tags={tags} /><small aria-live="polite">{saving ? "Saving…" : loading || !loaded ? "Loading…" : mobile ? "Drag the grip or hold a card" : "Drag cards to organize your sessions"}</small></div>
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
                  <article className={`session-board-card ${dragging?.id === session.id ? "dragging" : ""} ${over && target?.beforeSessionId === session.id ? "drop-before" : ""} ${cardDetails.isExpanded(session.id) ? "" : "is-collapsed"}`}
                    data-session-id={session.id} key={session.id} onDragStart={(event) => event.preventDefault()}
                    onContextMenu={(event) => {
                      if (mobile && dragRef.current) { event.preventDefault(); return; }
                      cancelDragRef.current?.(); onSessionMenu(session, event, "board");
                    }}
                    onPointerDown={(event) => startDrag(event, session.id)}>
                    {mobile && <span aria-hidden="true" className="board-grip" />}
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
      {dragging ? <div aria-hidden="true" className="board-drag-preview" ref={previewRef} style={{ left: 0, top: 0, transform: dragging.transform }}>
        {byId.get(dragging.id)?.displayName}
      </div> : null}
    </section>
  );
}
