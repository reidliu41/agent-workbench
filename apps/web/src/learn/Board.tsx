import React, { useId, useState } from "react";
import { diagram, type Diagram, type Sketch, type Step, type Point } from "./lesson";

import type { Frame } from "./storyboard";

const palette = ["#b5dbff", "#d7ff7a", "#ffcc90", "#c8bcff", "#94e8ce", "#ffb9bb"];
const width = 448, rowHeight = 144;
function center(i: number, total: number) {
  const row = Math.floor(i / 2);
  return { x: i === total - 1 && i % 2 === 0 ? width / 2 : (row + i) % 2 ? 342 : 106,
    y: row * rowHeight + rowHeight / 2 };
}

// Adjacent tiles use direct links. Longer routes go through the outer
// gutters so that an arrow can never slice through an intermediate tile.
function route(start: number, end: number, count: number) {
  const a = center(start, count), b = center(end, count);
  const dx = Math.sign(b.x - a.x), dy = Math.sign(b.y - a.y);
  if (!dy) return `M${a.x + 55 * dx} ${a.y - 17} Q${(a.x + b.x)/2} ${a.y - 45 * dx - 17} ${b.x - 60 * dx} ${b.y - 18}`;
  if (Math.abs(a.y - b.y) === rowHeight) {
    const middle = (a.y + b.y) / 2;
    const exit = a.x + dy * 30;
    const entry = b.x + dy * 30;
    return `M${exit} ${a.y + dy * 62} C${exit} ${middle + dy * 14} ${entry} ${middle - dy * 14} ${entry} ${b.y - dy * 69}`;
  }
  const x = a.x < width / 2 ? 9 : width - 9;
  return `M${a.x} ${a.y + dy * 52}V${a.y + dy * 60}H${x}V${b.y - dy * 60}H${b.x}V${b.y - dy * 58}`;
}

export function icon(label: string, i: number): Sketch {
  if (/缓存|内存|卡片|存储|抽屉|块|cache|block|disk|store/i.test(label)) return "cache";
  if (/纸|文件|问题|书|答案|文档|file|page|note|answer/i.test(label)) return "note";
  if (/计算|处理|模型|引擎|CPU|GPU|kernel|model|server/i.test(label)) return "chip";
  if (/词元|向量|token|value/i.test(label)) return "token";
  return ["reader", "note", "cache", "chip", "token", "reader"][i] as Sketch;
}

// Small original line illustrations. Each stroke traces once when its
// object enters the scene, independently of subsequent subtitle updates.
const strokes: Record<Sketch, string[]> = {
  reader: [
    "M19 22C7 8 27 -2 34 12Q44 8 53 12C65 -2 79 12 67 23C77 50 51 54 33 51Q7 47 19 22Z",
    "M8 42Q28 39 43 48Q58 39 78 41L74 60Q58 57 43 64Q27 57 11 60Z M43 48V63",
    "M21 49l12 2m19 0 12 -3M12 46q-13 1 -4 10M76 46q12 2 4 10",
  ],
  cache: [
    "M9 18L23 6Q49 4 78 7L68 19L9 18L10 59L69 60Q70 40 68 19M78 7L79 48L69 60",
    "M11 41L68 42M32 49q6 7 16 0M19 13L58 13",
    "M8 64Q42 63 77 64",
  ],
  note: [
    "M18 7Q35 4 56 5L70 18L68 60Q41 63 17 59Z M56 5L55 19L70 18",
    "M26 42Q42 40 59 42M26 50L48 51",
    "M15 12L11 63L61 65",
  ],
  chip: [
    "M19 11Q44 8 67 11L68 54Q43 57 19 54Z",
    "M28 10V3M42 10V3M56 10V3M29 56V63M43 56V63M57 56V63M18 22H9M18 33H8M18 44H9M68 22H78M68 33H79M68 44H77",
    "M27 44L35 44L40 38L45 48L51 42L60 42",
  ],
  token: [
    "M43 5C5 4 4 57 42 60C81 62 85 5 43 5Z",
    "M27 17Q43 5 58 16M25 45Q43 61 61 44",
    "M7 12L13 16M11 7L15 12M73 51L80 55",
  ],
};

export function SketchIcon({ kind }: { kind: Sketch }) {
  const x = kind === "cache" ? 39 : 43;
  return <svg viewBox="0 0 86 68" className="learn-sketch" aria-hidden="true">
    <g fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      {strokes[kind].map((d, i) => <path className="learn-ink" key={d} pathLength="1" d={d}
        style={{ animationDelay: i * 115 + "ms" }} fill={i === 0 || (kind === "reader" && i === 1) ? "#1d302d" : "none"}/>)}
    </g>
    <g transform={"translate(" + x + " 28)"} className="learn-face" fill="currentColor">
      <ellipse cx="-11" cy="0" rx="1.9" ry="2.9"/><ellipse cx="11" cy="0" rx="1.9" ry="2.9"/>
      <path d="M-4 3Q0 9 4 3" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round"/>
      <path d="M-17 4h3m28 0h3" stroke="#fb988e" strokeWidth="2.5" strokeLinecap="round"/>
    </g>
  </svg>;
}

export function Board({ step, frame, point, select }: { step: Step; frame?: Frame; point?: Point; select?: (p: Point) => void }) {
  const id = "arrow" + useId().replace(/[^\w-]/g, "");
  const { nodes, edges } = step.draft ?? step;
  const height = Math.ceil(nodes.length / 2) * rowHeight;
  const index = (key: string) => nodes.findIndex(n => n[0] === key);
  const selected = point && "node" in point ? point.node : undefined;
  const link = point && "link" in point ? point.link : undefined;
  const visibleEdge = (i: number) => !frame || frame.edges.includes(i);
  return <div className="learn-board">
    <div className="learn-stage" style={{ aspectRatio: width + "/" + height }}>
      <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <defs><marker id={id} markerWidth="7" markerHeight="8" refX="6" refY="4" orient="auto">
          <path d="M1 1Q4 3 6 4L1 7" fill="none" stroke="#d7ff7a" strokeWidth="1.4" strokeLinecap="round"/>
        </marker></defs>
        {edges.map(([from, to], i) => {
          if (!visibleEdge(i)) return null;
          const d = route(index(from), index(to), nodes.length);
          return <g key={i} data-active={frame?.link === i} onClick={() => select?.({ link: i })}>
            <path d={d} className="learn-ink learn-arrow" pathLength="1" fill="none" stroke={link === i ? "#fff" : "#c5ea91"}
              strokeWidth={link === i ? 3.6 : 2.3} strokeLinecap="round" markerEnd={`url(#${id})`}/>
            <path d={d} fill="none" stroke="transparent" strokeWidth="18" cursor={select ? "pointer" : undefined}/>
          </g>;
        })}
      </svg>
      {nodes.map(([key, label, value, sketch], i) => {
        if (frame && !frame.nodes.includes(key)) return null;
        const detail = frame?.values.get(key) ?? value;
        const { x, y } = center(i, nodes.length);
        const active = frame ? key === frame.focus : step.focus.includes(key);
        return <button type="button" key={key} className="learn-tile" data-focus={active} aria-pressed={selected === key}
          aria-label={[label,detail].filter(Boolean).join(" · ")} title={[label,detail].filter(Boolean).join(" · ")} onClick={() => select?.({ node: key })}
          style={{ left: x / width * 100 + "%", top: y / height * 100 + "%", "--tile": palette[i] } as React.CSSProperties}>
          <SketchIcon kind={sketch ?? icon(label, i)}/>
          <strong>{label}</strong>{detail && <span key={detail}>{detail}</span>}
          {active && <svg className="learn-mark" viewBox="0 0 150 12" aria-hidden="true">
            <path className="learn-ink" pathLength="1" d="M7 8Q64 1 142 6Q104 6 60 10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none"/>
          </svg>}
        </button>;
      })}
    </div>
    {!!edges.length && <div className="learn-links">{edges.map(([from, to, action], i) => visibleEdge(i) &&
      <button type="button" className="secondary" key={i} data-active={frame?.link === i} aria-pressed={link === i} onClick={() => select?.({ link: i })}>
        {nodes[index(from)]![1]} <b>→</b> {nodes[index(to)]![1]} {action && <em>{action}</em>}</button>)}</div>}
  </div>;
}

export function Editor({ step, finish }: { step: Step; finish: (step?: Step) => void }) {
  const [value, setValue] = useState<Diagram>(step.draft ?? step);
  const { nodes, edges } = value;
  const valid = nodes.length && nodes.every(n => n[1].trim()) && edges.every(e => e[0] !== e[1]);
  const remove = (id: string) => setValue({ nodes: nodes.filter(n => n[0] !== id), edges: edges.filter(e => e[0] !== id && e[1] !== id) });
  return <div className="learn-editor">
    <b>Try your version</b>
    {!!nodes.length && <Board step={{ ...step, draft: value }}/>}
    {nodes.map(([id, label, state], i) => <div className="learn-row" key={id}>
      <input aria-label={"Name " + (i+1)} value={label} maxLength={80} placeholder="Name"
        onChange={e => setValue({ edges, nodes: nodes.map(n => n[0] === id ? [id, e.target.value, state, n[3]] : n) })}/>
      <input aria-label={"Value " + (i+1)} value={state} maxLength={120} placeholder="Value"
        onChange={e => setValue({ edges, nodes: nodes.map(n => n[0] === id ? [id, label, e.target.value, n[3]] : n) })}/>
      <button className="secondary" aria-label={"Remove node " + (i+1)} onClick={() => remove(id)}>×</button>
    </div>)}
    {edges.map((link, i) => {
      const change = (j: number, text: string) => setValue({ nodes, edges: edges.map((e, k) => k === i ? e.map((v, a) => a === j ? text : v) as typeof e : e) });
      const end = (j: number) => <select value={link[j]} aria-label={j ? "To" : "From"} onChange={e => change(j, e.target.value)}>
        {nodes.map(n => <option key={n[0]} value={n[0]}>{n[1]}</option>)}</select>;
      return <div className="learn-row" key={i}>
        {end(0)} → {end(1)}<input aria-label="Action" value={link[2]} maxLength={80} placeholder="Action" onChange={e => change(2, e.target.value)}/>
        <button className="secondary" aria-label="Remove arrow" onClick={() => setValue({ nodes, edges: edges.filter((_, k) => k !== i) })}>×</button>
      </div>;
    })}
    <div className="learn-bar">
      <button className="secondary" disabled={nodes.length >= 6} onClick={() => {
        let id = "n1";
        for (let n = 2; nodes.some(t => t[0] === id); n++) id = "n" + n;
        setValue({ nodes: [...nodes, [id,"",""]], edges });
      }}>+ Node</button>
      <button className="secondary" disabled={nodes.length < 2 || edges.length >= 8} onClick={() =>
        setValue({ nodes, edges: [...edges, [nodes[0]![0],nodes[1]![0],""]] })}>+ Arrow</button>
      <button className="secondary" onClick={() => setValue({ nodes: [], edges: [] })}>Start blank</button>
      <button className="secondary" onClick={() => finish()}>Cancel</button>
      <button disabled={!valid} onClick={() => finish({ ...step, draft: diagram(value) })}>Save drawing</button>
    </div>
  </div>;
}
