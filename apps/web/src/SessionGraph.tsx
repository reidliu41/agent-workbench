import React, { useEffect, useRef, useState } from "react";
import { watchBoardMoves } from "./boardMoves";
import { matchesSessionTags, supportsSessionHandoffs } from "@agent-workbench/protocol";
import type { HandoffSummary, NativeCliSession, SessionBoardState, SessionGraphOperation, SessionGraphState } from "@agent-workbench/protocol";
import { GraphCanvas } from "./GraphCanvas";
import { GraphDialog } from "./GraphDialog";
import { DeleteStackDialog, StackEditor, type StackEditorIntent } from "./StackEditor";
import type { SessionMenuHandler } from "./SessionActions";
import { TagFilter } from "./SessionTags";
import type { SessionOrganization } from "./useSessionOrganization";

export default function SessionGraph({ backendId, backendName, token, sessions, addSessionId, onIntentHandled, onOpen, onSessionMenu, organization, selectedTags, onTagsChange, onManageTags, stackId, onStackChange }: {
  backendId: string; backendName: string; token: string; sessions: NativeCliSession[]; addSessionId?: string;
  onIntentHandled: () => void; onOpen: (session: NativeCliSession) => void; onSessionMenu: SessionMenuHandler;
  organization: SessionOrganization; selectedTags: string[]; onTagsChange: (ids: string[]) => void; onManageTags: () => void;
  stackId?: string; onStackChange: (id: string | undefined, replace?: boolean) => void;
}): React.JSX.Element {
  const { graph, loaded, busy } = organization;
  const [board, setBoard] = useState<SessionBoardState>({ todo: [], doing: [], done: [] });
  const boardRevision = useRef(0);
  useEffect(() => watchBoardMoves(backendId, saved => {
    boardRevision.current++;
    setBoard(saved);
  }), [backendId]);
  const selectedId = stackId ?? "";
  function setSelectedId(id: string, replace = false): void { onStackChange(id || undefined, replace); }
  const [editor, setEditor] = useState<StackEditorIntent>();
  const [dependency, setDependency] = useState<{ source: string; target: string }>();
  const [deletingId, setDeletingId] = useState<string>();
  const [localError, setLocalError] = useState<string>();
  const error = organization.error ?? localError;
  function setError(value: string | undefined): void { setLocalError(value); if (value === undefined) organization.clearError(); }
  const [fitToken, setFitToken] = useState(0);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffNotice, setHandoffNotice] = useState<string>();
  const active = graph.stacks.find((stack) => stack.id === selectedId);
  const deletingStack = graph.stacks.find((stack) => stack.id === deletingId);
  const available = new Map(sessions.map((session) => [session.id, session]));
  const allIds = graph.stacks.flatMap((stack) => stack.sessionIds);

  async function reload(signal?: AbortSignal): Promise<void> {
    const revision = boardRevision.current;
    const query = `backendId=${encodeURIComponent(backendId)}&token=${encodeURIComponent(token)}`;
    const response = await fetch(`/api/session-board?${query}`, { signal });
    if (!response.ok) throw new Error("Could not load Board status. Use Refresh to try again.");
    const nextBoard = await response.json() as SessionBoardState;
    if (!signal?.aborted && revision === boardRevision.current) setBoard(nextBoard);
  }
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => { void reload(controller.signal).catch((failure: unknown) => { if (!controller.signal.aborted) setError(message(failure)); }); };
    refresh();
    const timer = window.setInterval(refresh, 10000); window.addEventListener("focus", refresh);
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [backendId, token]);
  useEffect(() => { if (editor || dependency || deletingStack) return organization.holdRefresh(); }, [Boolean(editor || dependency || deletingStack), organization.holdRefresh]);
  useEffect(() => { if (loaded && deletingId && !deletingStack) setDeletingId(undefined); }, [loaded, deletingId, deletingStack]);
  useEffect(() => {
    if (loaded && !graph.stacks.some((stack) => stack.id === selectedId)) setSelectedId(graph.stacks[0]?.id ?? "", true);
  }, [graph.stacks, loaded, selectedId]);
  useEffect(() => {
    if (!loaded || !addSessionId) return;
    const owner = graph.stacks.find((stack) => stack.sessionIds.includes(addSessionId));
    setEditor({ stackId: owner?.id ?? active?.id, sessionId: addSessionId, chooseStack: true });
    setError(undefined); onIntentHandled();
  }, [addSessionId, loaded, graph.stacks, active?.id, onIntentHandled]);

  async function mutate(operation: SessionGraphOperation): Promise<SessionGraphState | undefined> {
    const result = await organization.mutate(operation);
    if (result && operation.type !== "positions.update" && operation.type !== "handoff.mode") setFitToken((current) => current + 1);
    return result;
  }

  return <section aria-label="Session Graph" className="session-graph">
    <header className="session-graph-heading"><div><h2>Graph</h2><p>{backendName} <span>·</span> {graph.stacks.length} stacks</p></div>
      <div className="session-graph-actions"><label>Stacks ({graph.stacks.length})<select aria-label="Stack" disabled={!loaded || busy || !graph.stacks.length} onChange={(event) => setSelectedId(event.target.value)} value={selectedId}>
        {!graph.stacks.length ? <option value="">No stacks yet</option> : null}{graph.stacks.map((stack) => <option key={stack.id} value={stack.id}>{stack.name} · {selectedTags.length ? `${stack.sessionIds.filter((id) => matchesSessionTags(id, graph.sessionTags, selectedTags)).length}/${stack.sessionIds.length} match` : `${stack.sessionIds.length} steps`}</option>)}
      </select></label><TagFilter label="Highlight tags" loaded={loaded} onChange={onTagsChange} onManage={onManageTags} selected={selectedTags} tags={graph.tags} /><button className="secondary compact-button" disabled={!loaded || busy} onClick={() => { setError(undefined); setEditor({}); }} type="button">+ New Stack</button><button className="secondary compact-button" disabled={busy} onClick={() => { setError(undefined); void Promise.all([reload(), organization.refresh()]).catch((failure: unknown) => setError(message(failure))); }} type="button">Refresh</button></div>
    </header>
    {error && !editor && !dependency && !deletingStack ? <p className="graph-error" role="alert">{error}</p> : null}
    {handoffNotice && !error ? <p className="graph-handoff-notice" role="status">{handoffNotice}</p> : null}
    {active ? <>
      <div className="graph-stack-summary"><div><span className="graph-stack-icon">◇</span><h3>{active.name}</h3><small>{active.sessionIds.length} steps <span>·</span> {graph.dependencies.filter((edge) => active.sessionIds.includes(edge.source) || active.sessionIds.includes(edge.target)).length} dependencies</small></div>
        <div><small className="graph-save-status" aria-live="polite">{busy ? "Saving…" : "Saved"}</small><button className="secondary compact-button" disabled={busy || !active.sessionIds.length || allIds.length < 2} onClick={() => { setError(undefined); setDependency({ source: active.sessionIds[0] ?? "", target: active.sessionIds[1] ?? allIds.find((id) => id !== active.sessionIds[0]) ?? "" }); }} type="button">Add dependency</button><button className="secondary compact-button" disabled={busy} onClick={() => { setError(undefined); setEditor({ stackId: active.id }); }} type="button">Edit Stack</button><button className="danger compact-button" disabled={busy} onClick={() => { setError(undefined); setDeletingId(active.id); }} type="button">Delete Stack</button></div>
      </div>
      <GraphCanvas board={board} busy={busy || handoffBusy} fitToken={fitToken} graph={graph} selectedTags={selectedTags} onEdit={() => setEditor({ stackId: active.id })} onOpen={onOpen} onSessionMenu={onSessionMenu} sessions={sessions} stack={active} onViewStack={setSelectedId}
        onHandoff={!supportsSessionHandoffs(backendId) ? undefined : async (edge, mode) => {
          if (handoffBusy) return; setHandoffBusy(true); setHandoffNotice(undefined); setError(undefined);
          try {
            if (!await mutate({ type: "handoff.mode", source: edge.source, target: edge.target, mode })) return;
            if (mode === "auto") setHandoffNotice("Preparing and sending the handoff…");
            let draft: HandoffSummary | undefined;
            if (mode === "review") {
              const history = await fetch(`/api/handoffs?backendId=${encodeURIComponent(backendId)}&summary=true&token=${encodeURIComponent(token)}`);
              if (!history.ok) throw new Error("Could not load saved handoffs. Try again before creating a new draft.");
              draft = (await history.json() as HandoffSummary[]).find((item) => item.source === edge.source && item.target === edge.target && item.status === "draft" && item.mode === "review");
            }
            const response = draft
              ? await fetch(`/api/handoffs/${encodeURIComponent(draft.id)}?token=${encodeURIComponent(token)}`)
              : await fetch(`/api/handoffs?token=${encodeURIComponent(token)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ backendId, source: edge.source, target: edge.target, mode }) });
            if (!response.ok) { const body = await response.json() as { message?: string }; throw new Error(body.message ?? "Could not prepare handoff."); }
            const record = await response.json() as { sourceName: string; targetName: string; status: string; warning?: string };
            if (mode === "auto") {
              if (["queued", "received", "replied"].includes(record.status)) setHandoffNotice(`Handoff queued: ${record.sourceName} → ${record.targetName}. ${record.warning ?? "Open the target session to follow its response."}`);
              else { setHandoffNotice(undefined); setError(record.warning ?? "The handoff was not sent. Open Handoffs to inspect the saved content."); }
            } else window.dispatchEvent(new CustomEvent("workbench:handoff", { detail: record }));
          } catch (failure) { setError(message(failure)); }
          finally { setHandoffBusy(false); }
        }}
        onPositions={async (positions) => { await mutate({ type: "positions.update", positions }); }} onConnect={async (source, target) => { await mutate({ type: "dependency.add", source, target }); }}
        onRemove={async (edge) => { await mutate({ type: "dependency.remove", ...edge }); }} onReset={() => { void mutate({ type: "layout.reset", stackId: active.id }); }} />
      <footer className="graph-legend"><span><i className="graph-legend-line" /> A → B means B depends on A</span><span>{selectedTags.length ? `${active.sessionIds.filter((id) => matchesSessionTags(id, graph.sessionTags, selectedTags)).length}/${active.sessionIds.length} steps highlighted · other steps keep the chain visible` : "Numbered steps follow your Stack order"}</span></footer>
    </> : <div className="graph-empty graph-first-use"><span className="graph-empty-mark">◇</span><h3>{loaded ? "Connect your sessions" : "Loading graph…"}</h3><p>Create a Stack, add related sessions, and arrange their steps.</p><button disabled={!loaded || busy} onClick={() => { setError(undefined); setEditor({}); }} type="button">+ New Stack</button></div>}
    {editor ? <StackEditor busy={busy} error={error} graph={graph} intent={editor} sessions={sessions} onClose={() => { setEditor(undefined); setError(undefined); }}
      onSave={async (stackId, name, sessionIds) => {
        const previousIds = new Set(graph.stacks.map((stack) => stack.id));
        const result = await mutate(stackId ? { type: "stack.update", stackId, name, sessionIds } : { type: "stack.create", name, sessionIds });
        if (result) { setSelectedId(stackId ?? result.stacks.find((stack) => !previousIds.has(stack.id))?.id ?? "", true); setEditor(undefined); }
      }} onDelete={async (stackId) => { if (await mutate({ type: "stack.delete", stackId })) setEditor(undefined); }} /> : null}
    {deletingStack ? <DeleteStackDialog busy={busy} error={error} onClose={() => { setDeletingId(undefined); setError(undefined); }} onDelete={async () => {
      if (await mutate({ type: "stack.delete", stackId: deletingStack.id })) { setDeletingId(undefined); setError(undefined); }
    }} stack={deletingStack} /> : null}
    {dependency ? <GraphDialog busy={busy} title="Add dependency" onClose={() => { setDependency(undefined); setError(undefined); }}>
      <form className="graph-dependency-editor" onSubmit={(event) => { event.preventDefault(); void mutate({ type: "dependency.add", ...dependency }).then((result) => { if (result) setDependency(undefined); }); }}>
        {(["source", "target"] as const).map((field) => <label key={field}>{field === "source" ? "From · prerequisite" : "To · depends on From"}<select aria-label={field === "source" ? "Prerequisite session" : "Dependent session"} disabled={busy} onChange={(event) => setDependency({ ...dependency, [field]: event.target.value })} value={dependency[field]}>
          <option disabled value="">Choose a session</option>{graph.stacks.map((stack) => <optgroup key={stack.id} label={stack.name}>{stack.sessionIds.map((id, index) => <option disabled={!available.has(id)} key={id} value={id}>{index + 1}. {available.get(id)?.displayName ?? `Unavailable · ${id.slice(0, 8)}`}</option>)}</optgroup>)}
        </select></label>)}
        <p className="graph-muted">A → B means B depends on A. Sessions from other Stacks can also be linked.</p>
        {error ? <p className="graph-error" role="alert">{error}</p> : null}
        <footer><button className="secondary compact-button" disabled={busy} onClick={() => { setDependency(undefined); setError(undefined); }} type="button">Cancel</button><button className="compact-button" disabled={busy || !dependency.source || !dependency.target || dependency.source === dependency.target || !available.has(dependency.source) || !available.has(dependency.target)} type="submit">Add dependency</button></footer>
      </form>
    </GraphDialog> : null}
  </section>;
}

function message(failure: unknown): string { return failure instanceof Error ? failure.message : String(failure); }
