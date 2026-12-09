export interface SessionStack {
  id: string;
  name: string;
  sessionIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface SessionDependency { source: string; target: string; handoffMode?: "review" | "auto" }
export interface SessionGraphPosition { x: number; y: number }
export interface SessionTag { id: string; name: string; color: string }
export interface SessionGraphState {
  revision: number;
  stacks: SessionStack[];
  dependencies: SessionDependency[];
  positions: Record<string, SessionGraphPosition>;
  tags: SessionTag[];
  sessionTags: Record<string, string[]>;
}

export type SessionGraphOperation =
  | { type: "handoff.mode"; source: string; target: string; mode: "review" | "auto" }
  | { type: "stack.create"; name: string; sessionIds: string[] }
  | { type: "stack.update"; stackId: string; name: string; sessionIds: string[] }
  | { type: "stack.delete"; stackId: string }
  | { type: "dependency.add" | "dependency.remove"; source: string; target: string }
  | { type: "positions.update"; positions: Record<string, SessionGraphPosition> }
  | { type: "layout.reset"; stackId: string }
  | { type: "tag.create"; name: string; color: string }
  | { type: "tag.update"; tagId: string; name: string; color: string }
  | { type: "tag.delete"; tagId: string }
  | { type: "tags.assign"; sessionIds: string[]; tagIds: string[] };

export interface UpdateSessionGraphRequest { backendId: string; revision: number; operation: SessionGraphOperation }

export class SessionGraphError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

export function emptySessionGraph(): SessionGraphState {
  return { revision: 0, stacks: [], dependencies: [], positions: {}, tags: [], sessionTags: {} };
}

export function normalizeSessionGraph(graph: SessionGraphState): SessionGraphState {
  return { ...emptySessionGraph(), ...graph, tags: graph.tags ?? [], sessionTags: graph.sessionTags ?? {} };
}

export function matchesSessionTags(sessionId: string, sessionTags: Record<string, string[]>, filter: string[]): boolean {
  return !filter.length || filter.some((id) => sessionTags[sessionId]?.includes(id));
}

export function stackUsesStepOrder(graph: SessionGraphState, stack: SessionStack): boolean {
  const ids = new Set(stack.sessionIds);
  const edges = graph.dependencies.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  return edges.length === Math.max(0, stack.sessionIds.length - 1)
    && stack.sessionIds.slice(1).every((id, index) => edges.some((edge) => edge.source === stack.sessionIds[index] && edge.target === id));
}

/** Only explicit native deletion removes relationships; catalog refreshes do not. */
export function removeGraphSessions(graph: SessionGraphState, removed: Set<string>): SessionGraphState {
  graph = normalizeSessionGraph(graph);
  if (!graph.stacks.some((stack) => stack.sessionIds.some((id) => removed.has(id))) && !Object.keys(graph.sessionTags).some((id) => removed.has(id))) return graph;
  return {
    revision: graph.revision + 1,
    stacks: graph.stacks.map((stack) => ({ ...stack, sessionIds: stack.sessionIds.filter((id) => !removed.has(id)) })),
    dependencies: graph.dependencies.filter((edge) => !removed.has(edge.source) && !removed.has(edge.target)),
    positions: Object.fromEntries(Object.entries(graph.positions).filter(([id]) => !removed.has(id))),
    tags: graph.tags,
    sessionTags: Object.fromEntries(Object.entries(graph.sessionTags).filter(([id]) => !removed.has(id))),
  };
}

export function updateSessionGraph(current: SessionGraphState, operation: SessionGraphOperation, availableSessionIds: string[], revision: number,
  context: { id: string; now: string }): SessionGraphState {
  current = normalizeSessionGraph(current);
  if (current.revision !== revision) throw new SessionGraphError("The graph changed in another window. Reload it before saving your changes.", 409);
  const graph: SessionGraphState = {
    revision: current.revision + 1,
    stacks: current.stacks.map((stack) => ({ ...stack, sessionIds: [...stack.sessionIds] })),
    dependencies: current.dependencies.map((edge) => ({ ...edge })),
    positions: { ...current.positions },
    tags: current.tags.map((tag) => ({ ...tag })),
    sessionTags: Object.fromEntries(Object.entries(current.sessionTags).map(([id, tags]) => [id, [...tags]])),
  };
  const members = new Set(graph.stacks.flatMap((stack) => stack.sessionIds));
  const available = new Set(availableSessionIds);
  const findStack = (id: string): SessionStack => {
    const stack = graph.stacks.find((item) => item.id === id);
    if (!stack) throw new SessionGraphError("This Stack no longer exists.", 404);
    return stack;
  };
  if (operation.type === "stack.create" || operation.type === "stack.update") {
    if (typeof operation.name !== "string" || !operation.name.trim() || operation.name.trim().length > 100) throw new SessionGraphError("Stack names must contain 1–100 characters.");
    if (!Array.isArray(operation.sessionIds) || operation.sessionIds.length > 1000 || operation.sessionIds.some((id) => typeof id !== "string" || !id)) throw new SessionGraphError("Choose valid sessions for this Stack.");
    if (new Set(operation.sessionIds).size !== operation.sessionIds.length) throw new SessionGraphError("A session can only appear once in a Stack.");
    const existing = operation.type === "stack.update" ? findStack(operation.stackId) : undefined;
    const previousIds = new Set(existing?.sessionIds ?? []);
    for (const id of operation.sessionIds) if (!available.has(id) && !previousIds.has(id)) throw new SessionGraphError("A selected session is no longer available. Refresh the session list.");
    const ordered = !existing || stackUsesStepOrder(current, existing);
    const nextIds = new Set(operation.sessionIds);
    // Existing members can be moved between Stacks without native session changes.
    for (const stack of graph.stacks) if (stack !== existing) stack.sessionIds = stack.sessionIds.filter((id) => !nextIds.has(id));
    if (existing) {
      if (ordered) graph.dependencies = graph.dependencies.filter((edge) => !previousIds.has(edge.source) || !previousIds.has(edge.target));
      existing.name = operation.name.trim();
      existing.sessionIds = [...operation.sessionIds];
      existing.updatedAt = context.now;
    } else graph.stacks.push({ id: context.id, name: operation.name.trim(), sessionIds: [...operation.sessionIds], createdAt: context.now, updatedAt: context.now });
    if (ordered) for (let index = 1; index < operation.sessionIds.length; index++) {
      const edge = { source: operation.sessionIds[index - 1]!, target: operation.sessionIds[index]! };
      if (!graph.dependencies.some((item) => item.source === edge.source && item.target === edge.target)) graph.dependencies.push(edge);
    }
    const reset = new Set([...previousIds, ...nextIds]);
    graph.positions = Object.fromEntries(Object.entries(graph.positions).filter(([id]) => !reset.has(id)));
  } else if (operation.type === "stack.delete") {
    const stack = findStack(operation.stackId);
    graph.stacks = graph.stacks.filter((item) => item.id !== stack.id);
  } else if (operation.type === "handoff.mode") {
    const edge = graph.dependencies.find((item) => item.source === operation.source && item.target === operation.target);
    if (!edge || !["review", "auto"].includes(operation.mode)) throw new SessionGraphError("Choose an existing dependency and a valid handoff mode.");
    edge.handoffMode = operation.mode;
  } else if (operation.type === "dependency.add" || operation.type === "dependency.remove") {
    if (!members.has(operation.source) || !members.has(operation.target)) throw new SessionGraphError("Both sessions must belong to a Stack.");
    if (operation.type === "dependency.add") {
      if (!available.has(operation.source) || !available.has(operation.target)) throw new SessionGraphError("A selected session is no longer available.");
      if (operation.source === operation.target) throw new SessionGraphError("A session cannot depend on itself.");
      if (!graph.dependencies.some((edge) => edge.source === operation.source && edge.target === operation.target)) graph.dependencies.push({ source: operation.source, target: operation.target });
    } else graph.dependencies = graph.dependencies.filter((edge) => edge.source !== operation.source || edge.target !== operation.target);
  } else if (operation.type === "positions.update") {
    if (!operation.positions || Array.isArray(operation.positions) || typeof operation.positions !== "object") throw new SessionGraphError("Invalid node positions.");
    for (const [id, position] of Object.entries(operation.positions)) {
      if (!members.has(id) || !position || !Number.isFinite(position.x) || !Number.isFinite(position.y)
        || Math.abs(position.x) > 100000 || Math.abs(position.y) > 100000) throw new SessionGraphError("Invalid node position.");
      graph.positions = { ...graph.positions, [id]: { x: position.x, y: position.y } };
    }
  } else if (operation.type === "layout.reset") {
    const stack = findStack(operation.stackId);
    const ids = new Set(stack.sessionIds);
    graph.positions = Object.fromEntries(Object.entries(graph.positions).filter(([id]) => !ids.has(id)));
  } else if (operation.type === "tag.create" || operation.type === "tag.update") {
    if (typeof operation.name !== "string" || !operation.name.trim() || operation.name.trim().length > 40) throw new SessionGraphError("Tag names must contain 1–40 characters.");
    if (typeof operation.color !== "string" || !/^#[0-9a-f]{6}$/i.test(operation.color)) throw new SessionGraphError("Choose a valid tag color.");
    const name = operation.name.trim();
    const id = operation.type === "tag.update" ? operation.tagId : context.id;
    if (graph.tags.some((tag) => tag.id !== id && tag.name.normalize("NFKC").toLocaleLowerCase() === name.normalize("NFKC").toLocaleLowerCase())) throw new SessionGraphError("A tag with this name already exists.");
    if (operation.type === "tag.update") {
      const tag = graph.tags.find((item) => item.id === id);
      if (!tag) throw new SessionGraphError("This tag no longer exists.", 404);
      tag.name = name; tag.color = operation.color;
    } else graph.tags.push({ id, name, color: operation.color });
  } else if (operation.type === "tag.delete") {
    if (!graph.tags.some((tag) => tag.id === operation.tagId)) throw new SessionGraphError("This tag no longer exists.", 404);
    graph.tags = graph.tags.filter((tag) => tag.id !== operation.tagId);
    graph.sessionTags = Object.fromEntries(Object.entries(graph.sessionTags).map(([id, tags]): [string, string[]] => [id, tags.filter((tagId) => tagId !== operation.tagId)]).filter(([, tags]) => tags.length));
  } else if (operation.type === "tags.assign") {
    if (!Array.isArray(operation.sessionIds) || !operation.sessionIds.length || operation.sessionIds.some((id) => !available.has(id))) throw new SessionGraphError("Choose available sessions to tag.");
    const tagIds = new Set(graph.tags.map((tag) => tag.id));
    if (!Array.isArray(operation.tagIds) || operation.tagIds.some((id) => !tagIds.has(id))) throw new SessionGraphError("A selected tag no longer exists. Refresh the tags.");
    for (const id of operation.sessionIds) graph.sessionTags = { ...graph.sessionTags, [id]: [...new Set(operation.tagIds)] };
  } else throw new SessionGraphError("Unknown graph action.");

  const remaining = new Set(graph.stacks.flatMap((stack) => stack.sessionIds));
  graph.dependencies = graph.dependencies.filter((edge) => remaining.has(edge.source) && remaining.has(edge.target));
  graph.positions = Object.fromEntries(Object.entries(graph.positions).filter(([id]) => remaining.has(id)));
  // Kahn's algorithm avoids recursion limits for long dependency chains.
  const degrees = new Map([...remaining].map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const edge of graph.dependencies) {
    degrees.set(edge.target, (degrees.get(edge.target) ?? 0) + 1);
    const list = outgoing.get(edge.source) ?? [];
    list.push(edge.target); outgoing.set(edge.source, list);
  }
  const ready = [...degrees].filter(([, degree]) => degree === 0).map(([id]) => id);
  for (let index = 0; index < ready.length; index++) for (const target of outgoing.get(ready[index]!) ?? []) {
    const degree = degrees.get(target)! - 1; degrees.set(target, degree); if (!degree) ready.push(target);
  }
  if (ready.length !== remaining.size) throw new SessionGraphError("This change would create a circular dependency. Remove the conflicting link or change the step order.");
  return graph;
}
