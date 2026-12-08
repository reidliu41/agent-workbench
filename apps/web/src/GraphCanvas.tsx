import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { NativeCliSession, SessionBoardState, SessionDependency, SessionGraphPosition, SessionGraphState, SessionStack } from "@agent-workbench/protocol";
import { SessionActionButton, type SessionMenuHandler } from "./SessionActions";
import { matchesSessionTags } from "@agent-workbench/protocol";
import { SessionTagBadges } from "./SessionTags";
import { dependencyPath, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH, layoutSessionGraph } from "./sessionGraphLayout";

type Drag = { type: "pan" | "node"; id?: string; x: number; y: number; start: SessionGraphPosition; moved: boolean; capture?: HTMLElement };

export function GraphCanvas({ graph, stack, sessions, board, busy, fitToken, selectedTags, onOpen, onSessionMenu, onPositions, onConnect, onRemove, onReset, onEdit, onViewStack }: {
  graph: SessionGraphState; stack: SessionStack; sessions: NativeCliSession[]; board: SessionBoardState; busy: boolean; fitToken: number;
  selectedTags: string[];
  onOpen: (session: NativeCliSession) => void; onSessionMenu: SessionMenuHandler;
  onPositions: (positions: Record<string, SessionGraphPosition>) => Promise<void>;
  onConnect: (source: string, target: string) => Promise<void>; onRemove: (edge: SessionDependency) => Promise<void>;
  onReset: () => void; onEdit: () => void; onViewStack: (id: string) => void;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const markerId = useId().replace(/:/g, "");
  const layout = useMemo(() => layoutSessionGraph(graph, stack.id), [graph, stack.id]);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const own = new Set(stack.sessionIds);
  const [viewport, setViewport] = useState({ x: 40, y: 40, scale: 0.85 });
  const [local, setLocal] = useState<Record<string, SessionGraphPosition>>();
  const [selectedEdge, setSelectedEdge] = useState<SessionDependency>();
  const [linkSource, setLinkSource] = useState<string>();
  const [linkPointer, setLinkPointer] = useState<SessionGraphPosition>();
  const drag = useRef<Drag | undefined>(undefined);
  const connectionDrag = useRef<{ x: number; y: number; moved: boolean } | undefined>(undefined);
  const suppressClick = useRef(false);
  const positions = { ...layout.positions, ...local };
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
      void onPositions({ [active.id]: positions[active.id]! }).finally(() => setLocal(undefined));
    }
    if (active?.capture?.hasPointerCapture(event.pointerId)) active.capture.releasePointerCapture(event.pointerId);
    if (ref.current?.hasPointerCapture(event.pointerId)) ref.current.releasePointerCapture(event.pointerId);
    window.setTimeout(() => { suppressClick.current = false; }, 0);
  }

  return <div aria-label="Session dependency graph" className={`graph-canvas ${linkSource ? "connecting" : ""}`} ref={ref} tabIndex={0}
    onKeyDown={(event) => {
      if (event.key === "Escape") { setLinkSource(undefined); setLinkPointer(undefined); setSelectedEdge(undefined); }
      if ((event.key === "Delete" || event.key === "Backspace") && selectedEdge && !busy) { event.preventDefault(); void onRemove(selectedEdge); setSelectedEdge(undefined); }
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
      else if (active.id) setLocal({ [active.id]: { x: Math.max(0, active.start.x + dx / viewport.scale), y: Math.max(0, active.start.y + dy / viewport.scale) } });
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
          const selected = selectedEdge?.source === edge.source && selectedEdge.target === edge.target;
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
        const tagState = selectedTags.length ? matchesSessionTags(id, graph.sessionTags, selectedTags) ? "tag-match" : "tag-dim" : "";
        return <article className={`graph-node ${column} ${external ? "external" : ""} ${linkSource === id ? "link-source" : ""} ${tagState}`} data-graph-node={id} key={id}
          style={{ left: position.x, top: position.y, width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT }}
          onContextMenu={(event) => { if (session) onSessionMenu(session, event); }}
          onPointerDown={(event) => {
            if (busy || external || event.button !== 0 || (event.target as Element).closest("[data-session-action], .graph-node-handle, .graph-stack-reference")) return;
            const capture = (event.target as Element).closest<HTMLElement>(".graph-node-open") ?? event.currentTarget;
            event.stopPropagation(); drag.current = { type: "node", id, x: event.clientX, y: event.clientY, start: position, moved: false, capture };
            capture.setPointerCapture(event.pointerId);
          }}>
          <button aria-label={`Connect dependency to ${title}`} className="graph-node-handle target" data-graph-target={id} disabled={busy || !session || !linkSource || linkSource === id} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); if (linkSource) void connect(linkSource, id); }} title="Dependent step" type="button" />
          <div className="graph-node-top"><span className="graph-step-badge">{owner ? String(owner.sessionIds.indexOf(id) + 1).padStart(2, "0") : "—"}</span><span className={`graph-node-status ${column}`}>{session ? column === "todo" ? "To do" : column === "doing" ? "Doing" : "Done" : "Unavailable"}</span></div>
          {session ? <SessionActionButton session={session} onMenu={onSessionMenu} /> : null}
          <button className="graph-node-open" disabled={!session || busy} onClick={() => { if (session && !suppressClick.current && !linkSource) onOpen(session); }} title={title} type="button"><strong>{title}</strong><small title={session?.cwd}>{session?.cwd ?? id}</small></button>
          <div className="graph-node-tags"><SessionTagBadges ids={graph.sessionTags[id]} limit={2} tags={graph.tags} /></div>
          {external && owner ? <button className="graph-stack-reference" onClick={() => onViewStack(owner.id)} type="button">↗ {owner.name}</button> : <span className="graph-node-footer">Step {owner ? owner.sessionIds.indexOf(id) + 1 : ""}</span>}
          <button aria-label={`Start dependency from ${title}`} className="graph-node-handle source" disabled={busy || !session} title="Drag to a dependent step, or click then choose its left connector" type="button"
            onPointerDown={(event) => { event.stopPropagation(); event.preventDefault(); setLinkSource(id); setLinkPointer(point(event.clientX, event.clientY)); connectionDrag.current = { x: event.clientX, y: event.clientY, moved: false }; ref.current?.setPointerCapture(event.pointerId); }}
            onClick={(event) => { event.stopPropagation(); if (event.detail === 0) setLinkSource(id); }} />
        </article>;
      })}
    </div>
    {linkSource ? <p className="graph-connection-hint" role="status">Choose the dependent step’s left connector · Esc to cancel</p> : <p className="graph-canvas-hint">Drag nodes to arrange · Drag background to pan · Ctrl/Cmd + scroll to zoom</p>}
    {selectedEdge ? <div className="graph-edge-inspector" onPointerDown={(event) => event.stopPropagation()}><span>{byId.get(selectedEdge.source)?.displayName ?? selectedEdge.source} → {byId.get(selectedEdge.target)?.displayName ?? selectedEdge.target}</span><button className="danger compact-button" disabled={busy} onClick={() => { void onRemove(selectedEdge); setSelectedEdge(undefined); }} type="button">Remove link</button><button aria-label="Close dependency details" className="secondary compact-button" onClick={() => setSelectedEdge(undefined)} type="button">×</button></div> : null}
  </div>;
}
