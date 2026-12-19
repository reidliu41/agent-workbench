import React, { useId } from "react";
import { icon, SketchIcon } from "./Board";
import type { Paper, Point } from "./lesson";
import type { Frame } from "./storyboard";
import { arrow, branchPath, centers, type Scene, width } from "./paper";

export const colors = ["#ffdbce", "#cfdefe", "#c7efdb", "#ffe7a6", "#dfd5ff"];
const shapes = [
  "M100 6 C224 4 229 122 111 126 C-18 135 -32 8 100 6 Q127 5 148 11",
  "M28 10 Q124 6 178 9 Q201 7 200 31 L202 100 Q203 122 177 122 L28 124 Q6 124 7 103 L9 33 Q8 12 28 10 L46 9",
  "M99 7 C170 1 209 28 202 76 S149 132 74 124 S4 90 7 61 Q9 12 99 7 L120 7"
];

interface Props {
  scene: Scene;
  current?: boolean;
  frame?: Frame;
  point?: Point;
  paper?: Paper;
  interactive?: boolean;
}

export const PaperScene = React.memo(function PaperScene({ scene, current, frame, point, paper, interactive }: Props) {
  const marker = "paper" + useId().replace(/\W/g, "");
  const { step, index, lesson, previous } = scene;
  const { nodes, edges } = step.draft ?? step;
  const at = centers(step, paper);
  const fills = new Map(paper?.colors);
  const name = (id: string) => nodes.find(n => n[0] === id)![1];
  const focus = point && "node" in point ? point.node : frame?.focus;
  const links = edges.flatMap(([a,b,verb], i) => {
    if (frame && !frame.edges.includes(i)) return [];
    return [{ ...arrow(at.get(a)!, at.get(b)!, edges, i), i, verb, label: name(a) + " → " + name(b) + " " }];
  });
  const solo = frame?.nodes.length === 1 && at.get(frame.nodes[0]!);
  const branch = branchPath(scene);
  const subject = nodes.find(n => n[0] === frame?.focus);
  const change = subject && frame?.values.get(subject[0]);
  const written = change ? subject![1] + " · " + change : undefined;
  return <div className="paper-scene" data-key={scene.key} data-current={current}
    style={{ left: scene.x, top: scene.y, width, height: scene.height }}>
    {branch && <svg className="paper-branch" style={{top:branch.start-scene.y}} width={width} height={scene.y-branch.start} aria-hidden="true">
      <circle cx={branch.x} cy="0" r="4" fill="#cc634b"/>
      <path d={branch.path} fill="none" stroke="#cc634b" strokeWidth="2.2" strokeLinecap="round"/>
    </svg>}
    {previous && !branch && <svg className="paper-across" viewBox="0 0 100 38" aria-hidden="true">
      <path d="M3 24 Q52 6 95 21 m-12 -10 l12 10 -14 6" stroke="#7a8d9f" strokeWidth="2.5" strokeLinecap="round" fill="none"/>
    </svg>}
    {branch && <span className="paper-question" title={lesson.parent?.question}>{index ? step.title : lesson.parent?.question}</span>}
    <div className="paper-heading" data-solo={!!solo} style={solo ? {transform:"translate(" + (solo[0]-width/2) + "px," + (solo[1]-141) + "px) rotate(-1deg)"} : undefined}><b>{lesson.parent ? "?" : index + 1}</b>
      <div title={step.title}>{step.title}
        <svg viewBox="0 0 250 12" preserveAspectRatio="none" aria-hidden="true">
          <path d="M4 9 Q111 -2 246 6" pathLength="1" stroke="#ffbf42" strokeWidth="6" strokeLinecap="round" fill="none"/>
        </svg>
      </div>
    </div>
    <svg className="paper-lines" width={width} height={scene.height} aria-hidden="true">
      <defs><marker id={marker} refX="6" refY="4" markerWidth="8" markerHeight="8" orient="auto">
        <path d="M1 1L6 4L1 7" fill="none" stroke="#233e5c" strokeWidth="1.25" strokeLinecap="round"/>
      </marker></defs>
      {links.map(({i,path}) => <g key={i}>
        <path d={path} stroke="#233e5c" strokeWidth="2.5" fill="none"
        markerEnd={"url(#" + marker + ")"} pathLength="1" className={current ? "learn-arrow" : undefined}/>
        {current && <path data-link={i} d={path} fill="none" stroke="transparent" strokeWidth="18"/>}
        {current && frame?.link === i && <circle className="paper-traveler" fill="#3675ed" r="5" opacity="0"
          style={{offsetPath:'path("' + path + '")'}}/>}
      </g>)}
    </svg>
    {nodes.map(([id, label, value, sketch], i) => {
      if (frame && !frame.nodes.includes(id)) return null;
      const [left, top] = at.get(id)!;
      const active = focus === id;
      const text = frame?.values.get(id) ?? value;
      return <button type="button" className={"paper-object" + (current ? " learn-tile" : "")} key={id}
        title={label + (text ? " · " + text : "")} data-node={id} data-compact={label.length > 13 || text.length > 15}
        aria-pressed={!!point && "node" in point && point.node === id}
        tabIndex={current ? 0 : -1} disabled={!interactive} style={{ left, top }}>
        <svg className="paper-shape" viewBox="0 0 208 132" aria-hidden="true">
          <path d={shapes[i % 3]} fill={colors[fills.get(id) ?? i % colors.length]} transform="translate(3 3)"/>
          <path d={shapes[i % 3]} stroke="#273747" strokeWidth="2.1" strokeLinecap="round" pathLength="1" fill="none"/>
        </svg>
        <SketchIcon kind={sketch ?? icon(label, i)}/>
        <strong>{label}</strong>
        <span key={text}>{text}</span>
        {active && <svg className="paper-ring" viewBox="0 0 226 152" aria-hidden="true">
          <path d="M192 22C139 -11 3 5 5 73S108 161 176 135S238 14 136 8" stroke="#3675ed" fill="none"
            strokeWidth="2.4" pathLength="1" strokeLinecap="round"/>
          <circle className="paper-nib" r="5" fill="#2466eb" stroke="white" strokeWidth="1.6"/>
        </svg>}
      </button>;
    })}
    <div className={current ? "learn-links paper-verbs" : "paper-verbs"}>
      {links.map(({x,y,i,verb,label}) => <button type="button" key={i} title={label + verb} data-link={i}
        tabIndex={current ? 0 : -1} style={{ left:x, top:y }} disabled={!interactive} data-active={frame?.link === i}
        aria-pressed={!!point && "link" in point && point.link === i}>
        <span>{label}</span>{verb || "→"}
      </button>)}
    </div>
    {frame && !solo && written && step.takeaway && <div className="paper-writing" key={written}>
      {written}
      <svg viewBox="0 0 160 12" preserveAspectRatio="none" aria-hidden="true">
        <path d="M3 7 Q90 1 156 8" fill="none" stroke="#d15d41" strokeWidth="3.5" strokeLinecap="round" pathLength="1"/>
      </svg>
    </div>}
    {!frame && step.takeaway && <div className="paper-tip" title={step.takeaway}><b>✦</b>{step.takeaway}</div>}
    {paper?.strokes?.length ? <svg className="paper-lines" width={width} height={scene.height} aria-hidden="true">
      {paper.strokes.map((path,i) => <polyline key={i} points={path.join(" ")} stroke="#265ed4" fill="none"
        strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>)}
    </svg> : null}
    {focus && at.has(focus) && <i className="paper-pointer" style={{ left: at.get(focus)![0] + 80, top: at.get(focus)![1] + 43 }}/>}
  </div>;
});
