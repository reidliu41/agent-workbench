import type { SessionGraphOperation, SessionGraphState } from "@agent-workbench/protocol";
import { emptySessionGraph } from "@agent-workbench/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, isAuthError } from "./auth";

export interface SessionOrganization {
  graph: SessionGraphState;
  loaded: boolean;
  busy: boolean;
  error?: string;
  refresh: () => Promise<void>;
  mutate: (operation: SessionGraphOperation) => Promise<SessionGraphState | undefined>;
  clearError: () => void;
  holdRefresh: () => () => void;
}

export function useSessionOrganization(backendId: string, token: string): SessionOrganization {
  const [graph, setGraph] = useState<SessionGraphState>(emptySessionGraph);
  const graphRef = useRef(graph);
  const [loadedFor, setLoadedFor] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const busyRef = useRef(false);
  const locks = useRef(0);
  const epoch = useRef(0);
  const reads = useRef(0);
  const loadedRef = useRef(false);
  loadedRef.current = loadedFor === backendId;
  const clearError = useCallback(() => setError(undefined), []);
  const holdRefresh = useCallback(() => {
    locks.current++;
    return () => {
      locks.current--;
    };
  }, []);
  const load = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      const version = ++reads.current,
        generation = epoch.current;
      const response = await apiFetch(
        `/api/session-graph?backendId=${encodeURIComponent(backendId)}`,
        { signal },
        token,
      );
      if (!response.ok)
        throw Object.assign(
          new Error("Could not load Stacks and tags. Use Refresh to try again."),
          {
            status: response.status,
          },
        );
      const next = (await response.json()) as SessionGraphState;
      if (!signal?.aborted && version === reads.current && generation === epoch.current) {
        graphRef.current = next;
        setGraph(next);
        setLoadedFor(backendId);
      }
    },
    [backendId, token],
  );
  useEffect(() => {
    epoch.current++;
    reads.current++;
    loadedRef.current = false;
    busyRef.current = false;
    setLoadedFor(undefined);
    setBusy(false);
    setError(undefined);
    const controller = new AbortController();
    let pollingStopped = false;
    const refresh = () => {
      if (pollingStopped || busyRef.current || locks.current) return;
      void load(controller.signal).catch((failure: unknown) => {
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
      epoch.current++;
      reads.current++;
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [load]);
  const refresh = useCallback(async () => {
    setError(undefined);
    try {
      await load();
    } catch (failure) {
      setError(message(failure));
    }
  }, [load]);
  const mutate = useCallback(
    async (operation: SessionGraphOperation): Promise<SessionGraphState | undefined> => {
      if (!loadedRef.current || busyRef.current) return;
      const generation = epoch.current;
      busyRef.current = true;
      setBusy(true);
      setError(undefined);
      reads.current++;
      try {
        const response = await apiFetch(
          "/api/session-graph",
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ backendId, revision: graphRef.current.revision, operation }),
          },
          token,
        );
        if (!response.ok) {
          const failure = (await response.json().catch(() => ({}))) as { message?: string };
          if (response.status === 409) {
            await load();
            throw new Error(
              "Stacks or tags changed in another window. The latest version is loaded; review your edits and save again.",
            );
          }
          throw new Error(failure.message ?? "Could not save this change.");
        }
        const result = (await response.json()) as SessionGraphState;
        if (generation === epoch.current) {
          graphRef.current = result;
          setGraph(result);
          return result;
        }
        return undefined;
      } catch (failure) {
        if (generation === epoch.current) setError(message(failure));
        return undefined;
      } finally {
        if (generation === epoch.current) {
          busyRef.current = false;
          setBusy(false);
        }
      }
    },
    [backendId, token, load],
  );
  return {
    graph: loadedFor === backendId ? graph : emptySessionGraph(),
    loaded: loadedFor === backendId,
    busy,
    error,
    refresh,
    mutate,
    clearError,
    holdRefresh,
  };
}

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
