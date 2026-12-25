import type {
  HandoffSummary,
  NativeCliSession,
  SessionBoardState,
  SessionGraphOperation,
  SessionGraphState,
} from "@agent-workbench/protocol";
import { matchesSessionTags, supportsSessionHandoffs } from "@agent-workbench/protocol";
import { Alert, Button, Card } from "@madronis/react";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, isAuthError } from "./auth";
import { watchBoardMoves } from "./boardMoves";
import { GraphCanvas } from "./GraphCanvas";
import { GraphDialog } from "./GraphDialog";
import type { SessionMenuHandler } from "./SessionActions";
import { TagFilter } from "./SessionTags";
import { DeleteStackDialog, StackEditor, type StackEditorIntent } from "./StackEditor";
import type { SessionOrganization } from "./useSessionOrganization";

export default function SessionGraph({
  backendId,
  backendName,
  token,
  sessions,
  addSessionId,
  onIntentHandled,
  onOpen,
  onSessionMenu,
  organization,
  selectedTags,
  onTagsChange,
  onManageTags,
  stackId,
  onStackChange,
}: {
  backendId: string;
  backendName: string;
  token: string;
  sessions: NativeCliSession[];
  addSessionId?: string;
  onIntentHandled: () => void;
  onOpen: (session: NativeCliSession) => void;
  onSessionMenu: SessionMenuHandler;
  organization: SessionOrganization;
  selectedTags: string[];
  onTagsChange: (ids: string[]) => void;
  onManageTags: () => void;
  stackId?: string;
  onStackChange: (id: string | undefined, replace?: boolean) => void;
}): React.JSX.Element {
  const { graph, loaded, busy, clearError, holdRefresh } = organization;
  const [board, setBoard] = useState<SessionBoardState>({ todo: [], doing: [], done: [] });
  const boardRevision = useRef(0);
  useEffect(
    () =>
      watchBoardMoves(backendId, (saved) => {
        boardRevision.current++;
        setBoard(saved);
      }),
    [backendId],
  );
  const selectedId = stackId ?? "";
  const onStackChangeRef = useRef(onStackChange);
  onStackChangeRef.current = onStackChange;
  const setSelectedId = useCallback((id: string, replace = false): void => {
    onStackChangeRef.current(id || undefined, replace);
  }, []);
  const [editor, setEditor] = useState<StackEditorIntent>();
  const [dependency, setDependency] = useState<{ source: string; target: string }>();
  const [deletingId, setDeletingId] = useState<string>();
  const [localError, setLocalError] = useState<string>();
  const error = organization.error ?? localError;
  const setError = useCallback(
    (value: string | undefined): void => {
      setLocalError(value);
      if (value === undefined) clearError();
    },
    [clearError],
  );
  const [fitToken, setFitToken] = useState(0);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffNotice, setHandoffNotice] = useState<string>();
  const active = graph.stacks.find((stack) => stack.id === selectedId);
  const deletingStack = graph.stacks.find((stack) => stack.id === deletingId);
  const available = new Map(sessions.map((session) => [session.id, session]));
  const allIds = graph.stacks.flatMap((stack) => stack.sessionIds);
  const modalOpen = Boolean(editor || dependency || deletingStack);

  const reload = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      const revision = boardRevision.current;
      const query = `backendId=${encodeURIComponent(backendId)}`;
      const response = await apiFetch(`/api/session-board?${query}`, { signal }, token);
      if (!response.ok)
        throw Object.assign(new Error("Could not load Board status. Use Refresh to try again."), {
          status: response.status,
        });
      const nextBoard = (await response.json()) as SessionBoardState;
      if (!signal?.aborted && revision === boardRevision.current) setBoard(nextBoard);
    },
    [backendId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    let pollingStopped = false;
    const refresh = () => {
      if (pollingStopped) return;
      void reload(controller.signal).catch((failure: unknown) => {
        if (isAuthError(failure)) pollingStopped = true;
        if (!controller.signal.aborted) setError(message(failure));
      });
    };
    refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 10000);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [reload, setError]);

  useEffect(() => {
    if (modalOpen) return holdRefresh();
  }, [modalOpen, holdRefresh]);

  useEffect(() => {
    if (loaded && deletingId && !deletingStack) setDeletingId(undefined);
  }, [loaded, deletingId, deletingStack]);

  useEffect(() => {
    if (loaded && !graph.stacks.some((stack) => stack.id === selectedId)) {
      setSelectedId(graph.stacks[0]?.id ?? "", true);
    }
  }, [graph.stacks, loaded, selectedId, setSelectedId]);

  useEffect(() => {
    if (!loaded || !addSessionId) return;
    const owner = graph.stacks.find((stack) => stack.sessionIds.includes(addSessionId));
    setEditor({ stackId: owner?.id ?? active?.id, sessionId: addSessionId, chooseStack: true });
    setError(undefined);
    onIntentHandled();
  }, [addSessionId, loaded, graph.stacks, active?.id, onIntentHandled, setError]);

  async function mutate(operation: SessionGraphOperation): Promise<SessionGraphState | undefined> {
    const result = await organization.mutate(operation);
    if (result && operation.type !== "positions.update" && operation.type !== "handoff.mode") {
      setFitToken((current) => current + 1);
    }
    return result;
  }

  return (
    <section aria-label="Session Graph" className="session-graph">
      <header className="session-graph-heading">
        <div>
          <h2>Graph</h2>
          <p>
            {backendName} <span>·</span> {graph.stacks.length} stacks
          </p>
        </div>
        <div className="session-graph-actions">
          <label>
            Stacks ({graph.stacks.length})
            <select
              aria-label="Stack"
              disabled={!loaded || busy || !graph.stacks.length}
              onChange={(event) => setSelectedId(event.target.value)}
              value={selectedId}
            >
              {!graph.stacks.length ? <option value="">No stacks yet</option> : null}
              {graph.stacks.map((stack) => (
                <option key={stack.id} value={stack.id}>
                  {stack.name} ·{" "}
                  {selectedTags.length
                    ? `${stack.sessionIds.filter((id) => matchesSessionTags(id, graph.sessionTags, selectedTags)).length}/${stack.sessionIds.length} match`
                    : `${stack.sessionIds.length} steps`}
                </option>
              ))}
            </select>
          </label>
          <TagFilter
            label="Highlight tags"
            loaded={loaded}
            onChange={onTagsChange}
            onManage={onManageTags}
            selected={selectedTags}
            tags={graph.tags}
          />
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
            disabled={!loaded || busy}
            onClick={() => {
              setError(undefined);
              setEditor({});
            }}
            size="sm"
            variant="secondary"
          >
            + New Stack
          </Button>
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
            disabled={busy}
            onClick={() => {
              setError(undefined);
              void Promise.all([reload(), organization.refresh()]).catch((failure: unknown) =>
                setError(message(failure)),
              );
            }}
            size="sm"
            variant="secondary"
          >
            Refresh
          </Button>
        </div>
      </header>
      {error && !editor && !dependency && !deletingStack ? (
        <Alert className="graph-error px-3 py-2 text-xs" description={error} tone="danger" />
      ) : null}
      {handoffNotice && !error ? (
        <Alert
          className="graph-handoff-notice px-3 py-2 text-xs"
          description={handoffNotice}
          role="status"
          tone="info"
        />
      ) : null}
      {active ? (
        <>
          <Card className="graph-stack-summary" surface="surface">
            <div>
              <span className="graph-stack-icon">◇</span>
              <h3>{active.name}</h3>
              <small>
                {active.sessionIds.length} steps <span>·</span>{" "}
                {
                  graph.dependencies.filter(
                    (edge) =>
                      active.sessionIds.includes(edge.source) ||
                      active.sessionIds.includes(edge.target),
                  ).length
                }{" "}
                dependencies
              </small>
            </div>
            <div>
              <small aria-live="polite" className="graph-save-status">
                {busy ? "Saving…" : "Saved"}
              </small>
              <Button
                className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                disabled={busy || !active.sessionIds.length || allIds.length < 2}
                onClick={() => {
                  setError(undefined);
                  setDependency({
                    source: active.sessionIds[0] ?? "",
                    target:
                      active.sessionIds[1] ??
                      allIds.find((id) => id !== active.sessionIds[0]) ??
                      "",
                  });
                }}
                size="sm"
                variant="secondary"
              >
                Add dependency
              </Button>
              <Button
                className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                disabled={busy}
                onClick={() => {
                  setError(undefined);
                  setEditor({ stackId: active.id });
                }}
                size="sm"
                variant="secondary"
              >
                Edit Stack
              </Button>
              <Button
                className="danger compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                disabled={busy}
                onClick={() => {
                  setError(undefined);
                  setDeletingId(active.id);
                }}
                size="sm"
                variant="danger"
              >
                Delete Stack
              </Button>
            </div>
          </Card>
          <GraphCanvas
            board={board}
            busy={busy || handoffBusy}
            fitToken={fitToken}
            graph={graph}
            onConnect={async (source, target) => {
              await mutate({ type: "dependency.add", source, target });
            }}
            onEdit={() => setEditor({ stackId: active.id })}
            onHandoff={
              !supportsSessionHandoffs(backendId)
                ? undefined
                : async (edge, mode) => {
                    if (handoffBusy) return;
                    setHandoffBusy(true);
                    setHandoffNotice(undefined);
                    setError(undefined);
                    try {
                      if (
                        !(await mutate({
                          type: "handoff.mode",
                          source: edge.source,
                          target: edge.target,
                          mode,
                        }))
                      ) {
                        return;
                      }
                      if (mode === "auto") {
                        setHandoffNotice("Preparing and sending the handoff…");
                      }
                      let draft: HandoffSummary | undefined;
                      if (mode === "review") {
                        const history = await apiFetch(
                          `/api/handoffs?backendId=${encodeURIComponent(backendId)}&summary=true`,
                          undefined,
                          token,
                        );
                        if (!history.ok) {
                          throw new Error(
                            "Could not load saved handoffs. Try again before creating a new draft.",
                          );
                        }
                        draft = ((await history.json()) as HandoffSummary[]).find(
                          (item) =>
                            item.source === edge.source &&
                            item.target === edge.target &&
                            item.status === "draft" &&
                            item.mode === "review",
                        );
                      }
                      const response = draft
                        ? await apiFetch(
                            `/api/handoffs/${encodeURIComponent(draft.id)}`,
                            undefined,
                            token,
                          )
                        : await apiFetch(
                            "/api/handoffs",
                            {
                              method: "POST",
                              headers: { "content-type": "application/json" },
                              body: JSON.stringify({
                                backendId,
                                source: edge.source,
                                target: edge.target,
                                mode,
                              }),
                            },
                            token,
                          );
                      if (!response.ok) {
                        const body = (await response.json().catch(() => ({}))) as {
                          message?: string;
                        };
                        throw new Error(body.message ?? "Could not prepare handoff.");
                      }
                      const record = (await response.json()) as {
                        sourceName: string;
                        targetName: string;
                        status: string;
                        warning?: string;
                      };
                      if (mode === "auto") {
                        if (["queued", "received", "replied"].includes(record.status)) {
                          setHandoffNotice(
                            `Handoff queued: ${record.sourceName} → ${record.targetName}. ${record.warning ?? "Open the target session to follow its response."}`,
                          );
                        } else {
                          setHandoffNotice(undefined);
                          setError(
                            record.warning ??
                              "The handoff was not sent. Open Handoffs to inspect the saved content.",
                          );
                        }
                      } else {
                        window.dispatchEvent(
                          new CustomEvent("workbench:handoff", { detail: record }),
                        );
                      }
                    } catch (failure) {
                      setError(message(failure));
                    } finally {
                      setHandoffBusy(false);
                    }
                  }
            }
            onOpen={onOpen}
            onPositions={async (positions) => {
              await mutate({ type: "positions.update", positions });
            }}
            onRemove={async (edge) => {
              await mutate({ type: "dependency.remove", ...edge });
            }}
            onReset={() => {
              void mutate({ type: "layout.reset", stackId: active.id });
            }}
            onSessionMenu={onSessionMenu}
            onViewStack={setSelectedId}
            selectedTags={selectedTags}
            sessions={sessions}
            stack={active}
          />
          <footer className="graph-legend">
            <span>
              <i className="graph-legend-line" /> A → B means B depends on A
            </span>
            <span>
              {selectedTags.length
                ? `${active.sessionIds.filter((id) => matchesSessionTags(id, graph.sessionTags, selectedTags)).length}/${active.sessionIds.length} steps highlighted · other steps keep the chain visible`
                : "Numbered steps follow your Stack order"}
            </span>
          </footer>
        </>
      ) : (
        <Card className="graph-empty graph-first-use" surface="inset">
          <span className="graph-empty-mark">◇</span>
          <h3>{loaded ? "Connect your sessions" : "Loading graph…"}</h3>
          <p>Create a Stack, add related sessions, and arrange their steps.</p>
          <Button
            disabled={!loaded || busy}
            onClick={() => {
              setError(undefined);
              setEditor({});
            }}
            size="sm"
            variant="primary"
          >
            + New Stack
          </Button>
        </Card>
      )}
      {editor ? (
        <StackEditor
          busy={busy}
          error={error}
          graph={graph}
          intent={editor}
          onClose={() => {
            setEditor(undefined);
            setError(undefined);
          }}
          onDelete={async (targetStackId) => {
            if (await mutate({ type: "stack.delete", stackId: targetStackId })) {
              setEditor(undefined);
            }
          }}
          onSave={async (targetStackId, name, sessionIds) => {
            const previousIds = new Set(graph.stacks.map((stack) => stack.id));
            const result = await mutate(
              targetStackId
                ? { type: "stack.update", stackId: targetStackId, name, sessionIds }
                : { type: "stack.create", name, sessionIds },
            );
            if (result) {
              setSelectedId(
                targetStackId ??
                  result.stacks.find((stack) => !previousIds.has(stack.id))?.id ??
                  "",
                true,
              );
              setEditor(undefined);
            }
          }}
          sessions={sessions}
        />
      ) : null}
      {deletingStack ? (
        <DeleteStackDialog
          busy={busy}
          error={error}
          onClose={() => {
            setDeletingId(undefined);
            setError(undefined);
          }}
          onDelete={async () => {
            if (await mutate({ type: "stack.delete", stackId: deletingStack.id })) {
              setDeletingId(undefined);
              setError(undefined);
            }
          }}
          stack={deletingStack}
        />
      ) : null}
      {dependency ? (
        <GraphDialog
          busy={busy}
          onClose={() => {
            setDependency(undefined);
            setError(undefined);
          }}
          title="Add dependency"
        >
          <form
            className="graph-dependency-editor"
            onSubmit={(event) => {
              event.preventDefault();
              void mutate({ type: "dependency.add", ...dependency }).then((result) => {
                if (result) setDependency(undefined);
              });
            }}
          >
            {(["source", "target"] as const).map((field) => (
              <label key={field}>
                {field === "source" ? "From · prerequisite" : "To · depends on From"}
                <select
                  aria-label={field === "source" ? "Prerequisite session" : "Dependent session"}
                  disabled={busy}
                  onChange={(event) =>
                    setDependency({ ...dependency, [field]: event.target.value })
                  }
                  value={dependency[field]}
                >
                  <option disabled value="">
                    Choose a session
                  </option>
                  {graph.stacks.map((stack) => (
                    <optgroup key={stack.id} label={stack.name}>
                      {stack.sessionIds.map((id, index) => (
                        <option disabled={!available.has(id)} key={id} value={id}>
                          {index + 1}.{" "}
                          {available.get(id)?.displayName ?? `Unavailable · ${id.slice(0, 8)}`}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            ))}
            <p className="graph-muted">
              A → B means B depends on A. Sessions from other Stacks can also be linked.
            </p>
            {error ? (
              <Alert className="graph-error px-3 py-2 text-xs" description={error} tone="danger" />
            ) : null}
            <footer>
              <Button
                className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                disabled={busy}
                onClick={() => {
                  setDependency(undefined);
                  setError(undefined);
                }}
                size="sm"
                variant="secondary"
              >
                Cancel
              </Button>
              <Button
                className="compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                disabled={
                  busy ||
                  !dependency.source ||
                  !dependency.target ||
                  dependency.source === dependency.target ||
                  !available.has(dependency.source) ||
                  !available.has(dependency.target)
                }
                size="sm"
                type="submit"
                variant="primary"
              >
                Add dependency
              </Button>
            </footer>
          </form>
        </GraphDialog>
      ) : null}
    </section>
  );
}

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
