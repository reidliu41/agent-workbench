import type { Lesson, Step, XY, Paper, Link } from "./lesson";

export const width = 544;
const gap = 84;
export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
export type Scene = {
  key: string; lesson: Lesson; step: Step; index: number; x: number; y: number; height: number;
  previous?: Scene;
};

export function centers(step: Step, paper = step.paper) {
  const { nodes } = step.draft ?? step;
  const edits = new Map(paper?.positions);
  const coords = new Map<string, XY>();
  nodes.forEach(([id], i) => {
    const row = Math.floor(i / 2);
    const x = i % 2 === 0 && i === nodes.length - 1 ? width / 2 : (row + i) % 2 ? 422 : 122;
    coords.set(id, edits.get(id) ?? [x, 155 + row * 174]);
  });
  return coords;
}

// A step has a stable address on paper. Main steps go to the right, and
// questions stack below the step where the learner interrupted the lesson.
export function layout(lessons: Lesson[], active: Lesson, reached: Record<string, number>) {
  const byId = new Map(lessons.map(l => [l.id, l]));
  const children = new Map<string, Lesson[]>();
  for (const l of lessons) {
    if (!l.parent) continue;
    const key = l.parent.id + ":" + l.parent.index;
    if (!children.has(key)) children.set(key, []);
    children.get(key)!.push(l);
  }
  for (const group of children.values()) group.sort((a,b) => a.id.localeCompare(b.id));
  let root = active;
  const ancestors = new Set<string>();
  while (root.parent && !ancestors.has(root.id)) {
    ancestors.add(root.id);
    const parent = byId.get(root.parent.id);
    if (!parent) break;
    root = parent;
  }
  const scenes: Scene[] = [];
  let bottom = 0, right = 0;
  const visited = new Set<string>();
  function add(lesson: Lesson, index: number, x: number, y: number, previous?: Scene) {
    const step = lesson.steps[index]!;
    const height = 68 + Math.ceil((step.draft ?? step).nodes.length / 2) * 174 + (step.takeaway ? 65 : 0);
    const scene = { key: lesson.id + ":" + index, lesson, step, index, x, y, height, previous };
    scenes.push(scene);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
    return scene;
  }
  function count(l: Lesson) {
    // In older libraries the saved position may have moved back since a
    // question was asked. Keep the parent step reachable in that case.
    let end = reached[l.id] ?? 0;
    l.steps.forEach((_,i) => { if (children.has(l.id + ":" + i)) end = Math.max(end,i); });
    return Math.min(l.steps.length, 1 + end);
  }
  let last: Scene | undefined;
  for (let i = 0; i < count(root); ++i) {
    const x = i * (width + gap);
    last = add(root, i, x, 0, last);
    let y = last.height;
    const queue = [last];
    for (const parent of queue) {
      for (const branch of children.get(parent.key) ?? []) {
        if (visited.has(branch.id) || branch === root) continue;
        visited.add(branch.id);
        let prior = parent;
        for (let j = 0; j < count(branch); ++j) {
          prior = add(branch, j, x, y + gap, prior);
          queue.push(prior);
          y = prior.y + prior.height;
        }
      }
    }
  }
  return { scenes, width: right, height: bottom };
}

export interface View { x: number; y: number; zoom: number }
export function camera(size: XY, scene: Scene, focus: string | undefined, all?: {width: number; height: number}, solo = false): View {
  const [w, h] = size;
  if (!all && solo && focus) {
    const [cx, cy] = centers(scene.step).get(focus)!;
    const zoom = Math.min(w / 348, h / 268, 1.95);
    return { x:scene.x + cx, y:scene.y + cy - 21, zoom };
  }
  const area = all ?? { width, height: scene.height };
  const zoom = Math.min((w - 12) / area.width, (h - 12) / area.height, 1.85);
  let x = area.width / 2, y = area.height / 2;
  if (!all) {
    const at = focus && centers(scene.step).get(focus);
    if (at) {
      // Follow the pointer a little without cropping the surrounding explanation.
      x += clamp((at[0] - x) * .4, (width - w / zoom) / 2, (w / zoom - width) / 2);
      y += clamp((at[1] - y) * .32, (area.height - h / zoom) / 2, (h / zoom - area.height) / 2);
    }
    x += scene.x; y += scene.y;
  }
  return { x, y, zoom };
}

export function moveNode(step: Step, height: number, id: string, x: number, y: number): Paper {
  const positions = new Map(step.paper?.positions);
  positions.set(id, [clamp(x, 100, width - 100), clamp(y, 126, height - (step.takeaway ? 132 : 66))]);
  return { ...step.paper, positions: [...positions] };
}

// Assign lanes from the complete graph so revealing another verb cannot move
// an existing hit target. Reversed edges travel on the opposite side.
export function arrow([x,y]: XY, [u,v]: XY, edges: Link[], i: number) {
  const [from,to] = edges[i]!;
  const parallel = edges.flatMap(([a,b], j) => a === from && b === to || a === to && b === from ? [j] : []);
  const lane = parallel.indexOf(i) - (parallel.length - 1) / 2;
  const bend = parallel.length === 1 ? 21 : lane * 60 * (from === edges[parallel[0]!]![0] ? 1 : -1);
  const dx = u - x, dy = v - y, distance = Math.hypot(dx,dy) || 1;
  const inset = Math.min(.39, 1 / Math.hypot(dx/103, dy/69));
  const midX = (x+u)/2 + bend*dy/distance, midY = (y+v)/2 - bend*dx/distance;
  const path = "M" + [x + dx*inset,y + dy*inset] + " Q" + [midX,midY] + " " + [u - dx*inset,v - dy*inset];
  return { path, x: midX, y: midY - (midY <= (y+v)/2 ? 10 : -10) };
}

// Route long branches down the outside edge of the parent column. Use the
// saved selection when possible, even if the parent is no longer playing.
export function branchPath(scene: Scene) {
  const parent = scene.previous;
  if (!parent || parent.x !== scene.x) return;
  const point = !scene.index && scene.lesson.parent?.point;
  const positions = centers(parent.step);
  const edges = (parent.step.draft ?? parent.step).edges;
  let x = width / 2, y = parent.height - 22;
  if (point && "node" in point) {
    const pos = positions.get(point.node);
    if (pos) {
      x = pos[0] + (pos[0] < width/2 ? -1 : 1) * 85;
      y = pos[1] + 42;
    }
  } else if (point && "link" in point) {
    const edge = edges[point.link];
    if (edge) {
      const verb = arrow(positions.get(edge[0])!, positions.get(edge[1])!, edges, point.link);
      x = verb.x; y = verb.y + 12;
    }
  }
  const left = x < width/2, side = left ? -14 : width + 14;
  const tip = left ? 76 : width - 76;
  const start = y + parent.y;
  const end = scene.y - start - 35;
  const clear = point && "link" in point ? Math.min(85,end-55) : 0;
  const path = "M" + [x,0] + " v" + clear + " Q" + [side,clear+10] + " " + [side,clear+34] +
    " V" + (end-21) + " Q" + [side,end] + " " + [tip,end] +
    " m" + (left ? "-12 -7 l12 7 -12 7" : "12 -7 l-12 7 12 7");
  return { start, path, x };
}
