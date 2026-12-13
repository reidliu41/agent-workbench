import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { NativeCliSession, SessionBoardState, SessionDependency, SessionGraphPosition, SessionGraphState, SessionStack } from "@agent-workbench/protocol";
import { SessionActionButton, type SessionMenuHandler } from "./SessionActions";
import { matchesSessionTags } from "@agent-workbench/protocol";
import { SessionTagBadges } from "./SessionTags";
import { SessionTimestamp } from "./SessionTimestamp";
import { SessionActivityIcon } from "./SessionActivity";
import { dependencyPath, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH, layoutSessionGraph } from "./sessionGraphLayout";

type Drag = { type: "pan" | "node"; id?: string; x: number; y: number; start: SessionGraphPosition; moved: boolean; capture?: HTMLElement };

export function GraphCanvas({ graph, stack, sessions, board, busy, fitToken, selectedTags, onOpen, onSessionMenu, onPositions, onConnect, onRemove, onReset, onEdit, onViewStack, onHandoff }: {
  graph: SessionGraphState; stack: SessionStack; sessions: NativeCliSession[]; board: SessionBoardState; busy: boolean; fitToken: number;
  selectedTags: string[];
  onOpen: (session: NativeCliSession) => void; onSessionMenu: SessionMenuHandler;
  onPositions: (positions: Record<string, SessionGraphPosition>) => Promise<void>;
  onConnect: (source: string, target: string) => Promise<void>; onRemove: (edge: SessionDependency) => Promise<void>;
  onReset: () => void; onEdit: () => void; onViewStack: (id: string) => void;
  onHandoff?: (edge: SessionDependency, mode: "review" | "auto") => Promise<void>;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const markerId = useId().replace(/:/g, "");
  const layout = useMemo(() => layoutSessionGraph(graph, stack.id), [graph, stack.id]);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const own = new Set(stack.sessionIds);
  const [viewport, setViewport] = useState({ x: 40, y: 40, scale: 0.85 });
  const [local, setLocal] = useState<Record<string, SessionGraphPosition>>();
  const [selectedEdge, setSelectedEdge] = useState<SessionDependency>();
  const [hoveredSource, setHoveredSource] = useState<string>();
  const [linkSource, setLinkSource] = useState<string>();
  const [linkPointer, setLinkPointer] = useState<SessionGraphPosition>();
  const drag = useRef<Drag | undefined>(undefined);
  const connectionDrag = useRef<{ x: number; y: number; moved: boolean } | undefined>(undefined);
  const suppressClick = useRef(false);
  const positions = { ...layout.positions, ...local };
  const outgoing = useMemo(() => {
    const result = new Map<string, SessionDependency[]>();
    for (const edge of layout.edges) result.set(edge.source, [...(result.get(edge.source) ?? []), edge]);
    return result;
  }, [layout.edges]);
  const selectedLink = selectedEdge && graph.dependencies.find((edge) => edge.source === selectedEdge.source && edge.target === selectedEdge.target);
  const handoffTargets = selectedLink ? outgoing.get(selectedLink.source) ?? [] : [];
  const signature = JSON.stringify(layout.ids);
  const worldWidth = Math.max(1200, ...Object.values(positions).map((position) => position.x + GRAPH_NODE_WIDTH + 100));
  const worldHeight = Math.max(800, ...Object.values(positions).map((position) => position.y + GRAPH_NODE_HEIGHT + 100));

  function fit(): void {
    const bounds = ref.current?.getBoundingClientRect();
    const points = Object.values(positions);
    if (!bounds || !points.length) return;
    const left = Math.min(...points.map((position) => position.x));
    const top = Math.min(...points.map((position) => position.y));
    const right = Math.max(...points.map((position) => position.x + GRAPH_NODE_WIDTH));
    const bottom = Math.max(...points.map((position) => position.y + GRAPH_NODE_HEIGHT));
    const scale = Math.max(0.2, Math.min(1.1, (bounds.width - 100) / (right - left), (bounds.height - 140) / (bottom - top)));
    setViewport({ x: (bounds.width - (right - left) * scale) / 2 - left * scale, y: (bounds.height - (bottom - top) * scale) / 2 - top * scale, scale });
  }
  useLayoutEffect(() => { setLocal(undefined); setSelectedEdge(undefined); setLinkSource(undefined); fit(); }, [stack.id, signature, fitToken]);
  const fitRef = useRef(fit); fitRef.current = fit;
  useEffect(() => { const observer = new ResizeObserver(() => fitRef.current()); if (ref.current) observer.observe(ref.current); return () => observer.disconnect(); }, []);
  useEffect(() => { setLocal(undefined); }, [graph.revision]);
  useEffect(() => {
    const element = ref.current;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) zoom(Math.exp(-event.deltaY * 0.008), event.clientX, event.clientY);
      else setViewport((current) => ({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY }));
    };
    element?.addEventListener("wheel", wheel, { passive: false });
    return () => element?.removeEventListener("wheel", wheel);
  }, []);

  function point(clientX: number, clientY: number): SessionGraphPosition {
    const bounds = ref.current!.getBoundingClientRect();
    return { x: (clientX - bounds.left - viewport.x) / viewport.scale, y: (clientY - bounds.top - viewport.y) / viewport.scale };
  }
  function draggedPosition(active: Drag, event: { clientX: number; clientY: number }): SessionGraphPosition {
    // The origin is a reference point, not a wall. Negative coordinates let the
    // same canvas extend left/up as well as right/down.
    return { x: active.start.x + (event.clientX - active.x) / viewport.scale, y: active.start.y + (event.clientY - active.y) / viewport.scale };
  }
  function zoom(factor: number, clientX?: number, clientY?: number): void {
    const bounds = ref.current!.getBoundingClientRect();
    const x = clientX === undefined ? bounds.width / 2 : clientX - bounds.left;
    const y = clientY === undefined ? bounds.height / 2 : clientY - bounds.top;
    setViewport((current) => {
      const scale = Math.max(0.2, Math.min(2, current.scale * factor));
      const ratio = scale / current.scale;
      return { x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio, scale };
    });
  }
  async function connect(source: string, target: string): Promise<void> {
    setLinkSource(undefined); setLinkPointer(undefined); connectionDrag.current = undefined;
    await onConnect(source, target);
  }
  function endPointer(event: React.PointerEvent<HTMLDivElement>): void {
    if (connectionDrag.current) {
      const wasDrag = connectionDrag.current.moved;
      connectionDrag.current = undefined;
      if (wasDrag) {
        const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-graph-target]")?.dataset.graphTarget;
        if (target && linkSource && target !== linkSource) void connect(linkSource, target);
        else { setLinkSource(undefined); setLinkPointer(undefined); }
      }
    }
    const active = drag.current; drag.current = undefined;
    if (active?.type === "node" && active.id && active.moved && positions[active.id]) {
      // A pointerup can arrive before the final move's state has rendered.
      const position = draggedPosition(active, event);
      setLocal({ [active.id]: position });
      void onPositions({ [active.id]: position }).finally(() => setLocal(undefined));
    }
    if (active?.capture?.hasPointerCapture(event.pointerId)) active.capture.releasePointerCapture(event.pointerId);
    if (ref.current?.hasPointerCapture(event.pointerId)) ref.current.releasePointerCapture(event.pointerId);
    window.setTimeout(() => { suppressClick.current = false; }, 0);
  }

  return <div aria-label="Session dependency graph" className={`graph-canvas ${linkSource ? "connecting" : ""}`} ref={ref} tabIndex={0}
    onKeyDown={(event) => {
      if (event.key === "Escape") { setLinkSource(undefined); setLinkPointer(undefined); setSelectedEdge(undefined); }
      if ((event.key === "Delete" || event.key === "Backspace") && selectedLink && !busy && !(event.target as Element).closest("button, input, textarea, select")) { event.preventDefault(); void onRemove(selectedLink); setSelectedEdge(undefined); }
    }}
    onPointerDown={(event) => {
      if (event.button !== 0 || (event.target as Element).closest(".graph-node, .graph-controls, .graph-edge, .graph-edge-inspector, .graph-empty")) return;
      if (linkSource) { setLinkSource(undefined); setLinkPointer(undefined); return; }
      setSelectedEdge(undefined); event.preventDefault(); event.currentTarget.focus();
      drag.current = { type: "pan", x: event.clientX, y: event.clientY, start: { x: viewport.x, y: viewport.y }, moved: false };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={(event) => {
      if (linkSource) setLinkPointer(point(event.clientX, event.clientY));
      const connecting = connectionDrag.current;
      if (connecting && Math.hypot(event.clientX - connecting.x, event.clientY - connecting.y) > 4) connecting.moved = true;
      const active = drag.current; if (!active) return;
      const dx = event.clientX - active.x, dy = event.clientY - active.y;
      if (!active.moved && Math.hypot(dx, dy) < 4) return;
      active.moved = true; suppressClick.current = true;
      if (active.type === "pan") setViewport((current) => ({ ...current, x: active.start.x + dx, y: active.start.y + dy }));
      else if (active.id) setLocal({ [active.id]: draggedPosition(active, event) });
    }} onPointerUp={endPointer} onPointerCancel={() => { drag.current = undefined; connectionDrag.current = undefined; setLocal(undefined); setLinkSource(undefined); setLinkPointer(undefined); }}>
    <div className="graph-controls" onPointerDown={(event) => event.stopPropagation()}>
      <button aria-label="Zoom out graph" className="secondary compact-button" onClick={() => zoom(1 / 1.15)} type="button">−</button>
      <output aria-label="Graph zoom">{Math.round(viewport.scale * 100)}%</output>
      <button aria-label="Zoom in graph" className="secondary compact-button" onClick={() => zoom(1.15)} type="button">+</button>
      <button className="secondary compact-button" onClick={fit} type="button">Fit</button>
      <button className="secondary compact-button" disabled={busy || !stack.sessionIds.length} onClick={onReset} type="button">Auto layout</button>
    </div>
    {!layout.ids.length ? <div className="graph-empty"><span className="graph-empty-mark">◇</span><h3>Add steps to this Stack</h3><p>Choose related sessions, then arrange their order and dependencies.</p><button className="compact-button" onClick={onEdit} type="button">Add sessions</button></div> : null}
    <div className="graph-world" style={{ width: worldWidth, height: worldHeight, transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})` }}>
      <svg aria-label="Dependencies" className="graph-edges" height={worldHeight} width={worldWidth}>
        <defs><marker id={markerId} markerHeight="8" markerWidth="8" orient="auto" refX="8" refY="4"><path d="M0,0 L8,4 L0,8 Z" fill="currentColor" /></marker></defs>
        {layout.edges.map((edge) => {
          const selected = (selectedLink?.source === edge.source && selectedLink.target === edge.target) || hoveredSource === edge.source;
          const dim = selectedTags.length > 0 && !matchesSessionTags(edge.source, graph.sessionTags, selectedTags) && !matchesSessionTags(edge.target, graph.sessionTags, selectedTags);
          return <g aria-label={`Dependency: ${byId.get(edge.source)?.displayName ?? edge.source} → ${byId.get(edge.target)?.displayName ?? edge.target}`} className={`graph-edge ${selected ? "selected" : ""} ${dim ? "tag-dim" : ""}`} data-source={edge.source} data-target={edge.target} key={`${edge.source}:${edge.target}`} role="button" tabIndex={0}
            onClick={(event) => { event.stopPropagation(); setSelectedEdge(edge); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedEdge(edge); } }}>
            <path className="graph-edge-hit" d={dependencyPath(positions[edge.source]!, positions[edge.target]!)} /><path className="graph-edge-line" d={dependencyPath(positions[edge.source]!, positions[edge.target]!)} markerEnd={`url(#${markerId})`} />
          </g>;
        })}
        {linkSource && linkPointer && positions[linkSource] ? <path className="graph-edge-preview" d={dependencyPath(positions[linkSource]!, { x: linkPointer.x, y: linkPointer.y - GRAPH_NODE_HEIGHT / 2 })} /> : null}
      </svg>
      {layout.ids.map((id) => {
        const session = byId.get(id), position = positions[id]!;
        const owner = graph.stacks.find((item) => item.sessionIds.includes(id));
        const column = board.done.includes(id) ? "done" : board.doing.includes(id) ? "doing" : "todo";
        const title = session?.displayName ?? `Unavailable session · ${id.slice(0, 8)}`;
        const external = !own.has(id);
        const links = outgoing.get(id) ?? [];
        const highlighted = hoveredSource && (outgoing.get(hoveredSource) ?? []).some((edge) => edge.target === id);
        const tagState = selectedTags.length ? matchesSessionTags(id, graph.sessionTags, selectedTags) ? "tag-match" : "tag-dim" : "";
        return <article className={`graph-node ${column} ${session ? "has-update-time" : ""} ${external ? "external" : ""} ${linkSource === id ? "link-source" : ""} ${highlighted ? "handoff-target" : ""} ${tagState}`} data-graph-node={id} key={id}
          style={{ left: position.x, top: position.y, width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT }}
          onContextMenu={(event) => { if (session) onSessionMenu(session, event); }}
          onPointerDown={(event) => {
            if (busy || external || event.button !== 0 || (event.target as Element).closest("[data-session-action], .graph-node-handle, .graph-stack-reference")) return;
            const capture = (event.target as Element).closest<HTMLElement>(".graph-node-open") ?? event.currentTarget;
            event.stopPropagation(); drag.current = { type: "node", id, x: event.clientX, y: event.clientY, start: position, moved: false, capture };
            capture.setPointerCapture(event.pointerId);
          }}>
          <button aria-label={`Connect dependency to ${title}`} className="graph-node-handle target" data-graph-target={id} disabled={busy || !session || !linkSource || linkSource === id} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); if (linkSource) void connect(linkSource, id); }} title="Dependent step" type="button" />
          <div className="graph-node-top"><span className="graph-step-badge">{owner ? String(owner.sessionIds.indexOf(id) + 1).padStart(2, "0") : "—"}</span>{session ? <SessionActivityIcon session={session} /> : null}<span className={`graph-node-status ${column}`}>{session ? column === "todo" ? "To do" : column === "doing" ? "Doing" : "Done" : "Unavailable"}</span></div>
          {session ? <SessionActionButton session={session} onMenu={onSessionMenu} /> : null}
          <button className="graph-node-open" disabled={!session || busy} onClick={() => { if (session && !suppressClick.current && !linkSource) onOpen(session); }} title={title} type="button"><strong>{title}</strong><small title={session?.cwd}>{session?.cwd ?? id}</small></button>
          <div className="graph-node-tags"><SessionTagBadges ids={graph.sessionTags[id]} limit={2} tags={graph.tags} /></div>
          {external && owner ? <button className="graph-stack-reference" onClick={() => onViewStack(owner.id)} title={`Open ${owner.name} in Graph`} type="button">↗ {owner.name}</button> : <span className="graph-node-footer">Step {owner ? owner.sessionIds.indexOf(id) + 1 : ""}</span>}
          {session ? <SessionTimestamp className="graph-node-time" value={session.lastUpdated} /> : null}
          <button aria-label={`Start dependency from ${title}`} className="graph-node-handle source" disabled={busy || !session} title="Drag to a dependent step, or click then choose its left connector" type="button"
            onPointerDown={(event) => { event.stopPropagation(); event.preventDefault(); setLinkSource(id); setLinkPointer(point(event.clientX, event.clientY)); connectionDrag.current = { x: event.clientX, y: event.clientY, moved: false }; ref.current?.setPointerCapture(event.pointerId); }}
            onClick={(event) => { event.stopPropagation(); if (event.detail === 0) setLinkSource(id); }} />
          {onHandoff && links.length ? <button aria-label={`Handoff from ${title}`} aria-expanded={selectedLink?.source === id} className="graph-handoff-button" data-handoff-source={id} disabled={busy || !session} title={links.length === 1 ? `${title} → ${byId.get(links[0]!.target)?.displayName ?? links[0]!.target} · ${links[0]!.handoffMode === "auto" ? "Auto" : "Review"}` : `Choose a target for ${title} · ${links.length} connections`} type="button"
            onPointerDown={(event) => event.stopPropagation()} onMouseEnter={() => setHoveredSource(id)} onMouseLeave={() => setHoveredSource(undefined)} onFocus={() => setHoveredSource(id)} onBlur={() => setHoveredSource(undefined)}
            onClick={(event) => { event.stopPropagation(); setLinkSource(undefined); setLinkPointer(undefined); setSelectedEdge(selectedLink?.source === id ? undefined : links[0]); }}>
            Handoff{links.length > 1 ? " ▾" : null}{links.length === 1 && links[0]!.handoffMode === "auto" ? <i aria-label="Auto enabled" /> : null}
          </button> : null}
        </article>;
      })}
    </div>
    {linkSource ? <p className="graph-connection-hint" role="status">Choose the dependent step’s left connector · Esc to cancel</p> : <p className="graph-canvas-hint">Drag nodes to arrange · Drag background to pan · Ctrl/Cmd + scroll to zoom</p>}
    {selectedLink ? <div aria-label={onHandoff ? "Handoff settings" : "Dependency details"} className={`graph-edge-inspector ${onHandoff ? "graph-handoff-settings" : ""}`} role="region" onPointerDown={(event) => event.stopPropagation()}>
      <header><strong>{onHandoff ? "Handoff" : "Dependency"}</strong><button aria-label="Close dependency details" className="secondary compact-button" onClick={() => setSelectedEdge(undefined)} type="button">×</button></header>
      {onHandoff ? <div className="handoff-mode" aria-label="Handoff mode">{(["review", "auto"] as const).map((mode) => <button aria-pressed={(selectedLink.handoffMode ?? "review") === mode} className="secondary compact-button" disabled={busy || !byId.has(selectedLink.source) || !byId.has(selectedLink.target)} key={mode} onClick={() => { setSelectedEdge(undefined); setHoveredSource(undefined); void onHandoff(selectedLink, mode); }} title={mode === "review" ? "Open an editable review before sending" : "Send this handoff now without review and enable Auto for later Done moves"} type="button"><strong>{mode === "review" ? "Review…" : "Auto"}</strong><small>{mode === "review" ? "Edit and approve" : "Skip review"}</small></button>)}</div> : null}
      <div className="graph-handoff-route"><div><small>Source · shares its work</small><strong>{byId.get(selectedLink.source)?.displayName ?? selectedLink.source}</strong><code>{selectedLink.source.slice(0, 8)}</code></div><span aria-hidden="true">→</span><div><small>Target · receives summary</small>{handoffTargets.length > 1 ? <select aria-label="Handoff target" disabled={busy} value={selectedLink.target} onChange={(event) => setSelectedEdge(handoffTargets.find((edge) => edge.target === event.target.value))}>{handoffTargets.map((edge) => <option key={edge.target} value={edge.target}>{byId.get(edge.target)?.displayName ?? edge.target} · {edge.target.slice(0, 8)}</option>)}</select> : <strong>{byId.get(selectedLink.target)?.displayName ?? selectedLink.target}</strong>}<code>{selectedLink.target.slice(0, 8)}</code></div></div>
      {onHandoff ? <small className="handoff-mode-hint" role="status">{selectedLink.handoffMode === "auto" ? "Auto sends the latest saved draft for this connection now, or prepares one if none exists. Later moves of the source into Done also send without review." : "Review… opens an editable draft for approval. Auto sends now without review, using a saved draft if available, and enables automatic handoffs on later moves to Done."}</small> : null}
      <button className="danger compact-button graph-remove-link" disabled={busy} onClick={() => { void onRemove(selectedLink); setSelectedEdge(undefined); }} type="button">Remove link</button>
    </div> : null}
  </div>;
}
