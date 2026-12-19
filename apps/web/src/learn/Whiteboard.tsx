import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Lesson, Point, Paper, XY } from "./lesson";
import { PaperScene, colors } from "./PaperScene";
import { camera, clamp, layout, moveNode, centers, width, type View } from "./paper";
import { storyboard, type Frame } from "./storyboard";
import { splitNarration } from "./narration";

interface Props {
  lesson: Lesson; lessons: Lesson[]; reached: Record<string, number>; index: number;
  frame?: Frame; point?: Point; blocked: boolean;
  caption: string; pause: () => void; select: (p: Point) => void;
  save: (paper: Paper) => void; open: (lesson: string, step: number) => void;
}

type Gesture = {
  pointer: number; start: XY; view: View; node?: string; stroke?: XY[];
  moved?: boolean; update?: Paper;
};

export default function Whiteboard({ lesson, lessons, reached, index, frame, point, blocked, caption, pause, select, save, open }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<Gesture | undefined>(undefined);
  const [size, resize] = useState<XY>([540, 350]);
  const [manual, setManual] = useState<View | "all">();
  const [pen, setPen] = useState(false);
  const [moving, setMoving] = useState(false);
  const [preview, setPreview] = useState<Paper>();
  const board = useMemo(() => layout(lessons, lesson, reached), [lessons, lesson, reached]);
  const scene = board.scenes.find(s => s.lesson === lesson && s.index === index)!;
  const { step } = scene;
  // A follow-up should not reveal the rest of the paused explanation.
  const paused = useMemo(() => {
    const ref = lesson.parent;
    if (!ref) return;
    const parent = board.scenes.find(s => s.lesson.id === ref.id && s.index === ref.index);
    if (!parent) return;
    const script = parent.step;
    return { parent, point: ref.point, frame: ref.full || script.draft || ref.offset === undefined ? undefined :
      storyboard(script, splitNarration(script.say))(ref.sentence ?? 0, ref.offset) };
  }, [lesson, board]);
  const selected = point && "node" in point ? point.node : undefined;
  const focus = selected ?? frame?.focus;
  const solo = frame?.nodes.length === 1;
  const view = useMemo(() => typeof manual === "object" ? manual :
    camera(size, scene, focus, manual === "all" ? board : undefined, solo), [manual, board, size, scene, focus, solo]);
  const [w,h] = size;
  const { x, y, zoom } = view;

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const rect = entry!.contentRect;
      if (rect.width > 30 && rect.height > 30) resize([rect.width, rect.height]);
    });
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    setManual(undefined); setPen(false); setPreview(undefined); setMoving(false);
    drag.current = undefined;
  }, [scene.key]);

  // Read pointer positions against the actual animated transform, rather
  // than the destination camera, when starting an annotation.
  function local(e: React.PointerEvent): XY {
    const box = viewport.current!.querySelector('[data-current="true"]')!.getBoundingClientRect();
    return [clamp(Math.round((e.clientX - box.left) * width / box.width), 0, width),
      clamp(Math.round((e.clientY - box.top) * scene.height / box.height), 0, scene.height)];
  }
  function down(e: React.PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button || blocked) return;
    const target = e.target as Element;
    const button = target.closest<HTMLElement>('[data-current="true"] [data-node]');
    drag.current = { pointer:e.pointerId, start:[e.clientX,e.clientY], view, node:button?.dataset.node,
      stroke:pen ? [local(e)] : undefined };
    if (pen) { pause(); e.currentTarget.setPointerCapture(e.pointerId); }
  }
  function move(e: React.PointerEvent<HTMLDivElement>) {
    const g = drag.current;
    if (!g || e.pointerId !== g.pointer || blocked) return;
    const dx = e.clientX - g.start[0], dy = e.clientY - g.start[1];
    if (!g.moved) {
      if (Math.hypot(dx,dy) < 4) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      g.moved = true; pause(); setMoving(true);
    }
    if (g.stroke) {
      if (g.stroke.length >= 600 || (step.paper?.strokes?.length ?? 0) >= 40) return;
      g.stroke.push(local(e));
      g.update = { ...step.paper, strokes: [...(step.paper?.strokes ?? []), [...g.stroke]] };
    } else if (g.node) {
      setManual(g.view);
      const start = centers(step).get(g.node)!;
      g.update = moveNode(step, scene.height, g.node, start[0] + dx/g.view.zoom, start[1] + dy/g.view.zoom);
    } else {
      setManual({ x: g.view.x - dx/g.view.zoom, y: g.view.y - dy/g.view.zoom, zoom:g.view.zoom });
    }
    setPreview(g.update);
  }
  function end(e: React.PointerEvent) {
    if (drag.current?.pointer !== e.pointerId) return;
    if (!blocked && e.type === "pointerup" && drag.current.update) save(drag.current.update);
    drag.current = undefined;
    setPreview(undefined); setMoving(false);
  }
  function hit(e: React.MouseEvent) {
    if (blocked || pen) return;
    const target = e.target as Element;
    const area = target.closest<HTMLElement>(".paper-scene");
    if (!area) return;
    if (area.dataset.key !== scene.key) {
      const other = board.scenes.find(s => s.key === area.dataset.key)!;
      return open(other.lesson.id, other.index);
    }
    const button = target.closest("button");
    const link = target.closest<SVGElement>("path[data-link]")?.dataset.link ?? button?.dataset.link;
    if (button?.dataset.node) select({ node:button.dataset.node });
    else if (link) select({ link:Number(link) });
  }
  const ink = step.paper?.strokes ?? [];
  function magnify(factor: number) {
    setManual({ x, y, zoom:clamp(zoom*factor, .08, 4) });
  }
  return <div className="learn-board paper-board">
    <div className="paper-viewport" ref={viewport} data-pen={pen} data-moving={moving}
      onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onClick={hit}>
      <div className="paper-world" style={{transform:"translate(" + (w/2-x*zoom) + "px," + (h/2-y*zoom) + "px) scale(" + zoom + ")"}}>
        {board.scenes.map(s => {
          const current = s === scene;
          // Avoid mounting distant drawings in long notebooks.
          if (!current && (Math.abs(s.x + width/2 - x) > w/(2*zoom) + width*1.6 ||
            Math.abs(s.y + s.height/2 - y) > h/(2*zoom) + s.height + 460)) return null;
          const frozen = s === paused?.parent ? paused : undefined;
          return <PaperScene key={s.key} scene={s} current={current} frame={current ? frame : frozen?.frame}
            point={current ? point : frozen?.point} interactive={!blocked} paper={current && preview || s.step.paper}/>;
        })}
      </div>
    </div>
    <div className="learn-subtitle"><span>{caption}</span></div>
    <div className="paper-tools">
      <button className="secondary" title="Follow the explanation" aria-pressed={!manual} onClick={() => setManual(undefined)}>Follow</button>
      <button className="secondary" title="Show all visited steps and questions" aria-pressed={manual === "all"}
        onClick={() => { pause(); setPen(false); setManual("all"); }}>Fit</button>
      <button className="secondary" aria-label="Zoom out drawing" onClick={() => magnify(.8)}>−</button>
      <button className="secondary" aria-label="Zoom in drawing" onClick={() => magnify(1.25)}>+</button>
      <button className="secondary" aria-pressed={pen} disabled={blocked || !pen && ink.length >= 40} title="Draw on this step"
        onClick={() => { pause(); if (manual === "all") setManual(undefined); setPen(!pen); }}>✎ Pen</button>
      <button className="secondary" aria-label="Undo stroke" title="Undo stroke" disabled={!ink.length || blocked}
        onClick={() => save({ ...step.paper, strokes:ink.slice(0,-1) })}>↶</button>
      {selected && colors.map((color,i) => <button key={color} className="paper-swatch" style={{background:color}}
        aria-label={"Color " + (i+1)} disabled={blocked} onClick={() => {
          const changed = new Map(step.paper?.colors);
          changed.set(selected,i); save({ ...step.paper, colors:[...changed] });
        }}/>)}
    </div>
  </div>;
}
