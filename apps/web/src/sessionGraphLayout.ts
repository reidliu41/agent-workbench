import type {
  SessionDependency,
  SessionGraphPosition,
  SessionGraphState,
} from "@agent-workbench/protocol";

export const GRAPH_NODE_WIDTH = 270;
export const GRAPH_NODE_HEIGHT = 148;

export function layoutSessionGraph(
  graph: SessionGraphState,
  stackId: string,
): { ids: string[]; edges: SessionDependency[]; positions: Record<string, SessionGraphPosition> } {
  const stack = graph.stacks.find((item) => item.id === stackId);
  if (!stack) return { ids: [], edges: [], positions: {} };
  const own = new Set(stack.sessionIds);
  const related = new Set<string>();
  for (const edge of graph.dependencies) {
    if (own.has(edge.source) && !own.has(edge.target)) related.add(edge.target);
    if (own.has(edge.target) && !own.has(edge.source)) related.add(edge.source);
  }
  const ids = [...stack.sessionIds, ...related];
  const visible = new Set(ids);
  const edges = graph.dependencies.filter(
    (edge) => visible.has(edge.source) && visible.has(edge.target),
  );
  const ranks = new Map(ids.map((id) => [id, 0]));
  const degrees = new Map(ids.map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    degrees.set(edge.target, (degrees.get(edge.target) ?? 0) + 1);
    const list = outgoing.get(edge.source) ?? [];
    list.push(edge.target);
    outgoing.set(edge.source, list);
  }
  const ready = ids.filter((id) => degrees.get(id) === 0);
  for (let index = 0; index < ready.length; index++) {
    const currentId = ready[index];
    if (currentId === undefined) continue;
    const currentRank = ranks.get(currentId) ?? 0;
    for (const target of outgoing.get(currentId) ?? []) {
      ranks.set(target, Math.max(ranks.get(target) ?? 0, currentRank + 1));
      const remaining = (degrees.get(target) ?? 0) - 1;
      degrees.set(target, remaining);
      if (remaining === 0) ready.push(target);
    }
  }
  const lanes = new Map<number, number>();
  const positions: Record<string, SessionGraphPosition> = {};
  for (const id of ids) {
    const rank = ranks.get(id) ?? 0;
    const lane = lanes.get(rank) ?? 0;
    lanes.set(rank, lane + 1);
    const savedPosition = own.has(id) ? graph.positions[id] : undefined;
    positions[id] = savedPosition ?? { x: 70 + rank * 365, y: 70 + lane * 182 };
  }
  return { ids, edges, positions };
}

export function dependencyPath(source: SessionGraphPosition, target: SessionGraphPosition): string {
  const x1 = source.x + GRAPH_NODE_WIDTH,
    y1 = source.y + GRAPH_NODE_HEIGHT / 2;
  const x2 = target.x,
    y2 = target.y + GRAPH_NODE_HEIGHT / 2;
  const bend = Math.max(65, Math.abs(x2 - x1) * 0.48);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}
