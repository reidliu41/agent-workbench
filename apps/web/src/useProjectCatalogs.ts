import type { NativeCliSession, NativeCliSessionListResponse } from "@agent-workbench/protocol";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "./auth";

const projectBackends = ["claude", "codex", "hermes", "opencode"] as const;

export function useProjectCatalogs(
  active: boolean,
  token: string,
): {
  sessions: NativeCliSession[];
  loading: boolean;
  error?: string;
  refresh: () => void;
} {
  const [revision, setRevision] = useState(0);
  const [sessions, setSessions] = useState<NativeCliSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    void revision;
    if (!active) return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    void Promise.all(
      projectBackends.map(async (backendId) => {
        try {
          const response = await apiFetch(
            `/api/native-sessions?backendId=${backendId}`,
            {
              cache: "no-store",
              signal: controller.signal,
            },
            token,
          );
          if (!response.ok) throw new Error(`${backendId} catalog returned ${response.status}.`);
          const result = (await response.json()) as NativeCliSessionListResponse;
          return { sessions: result.sessions, error: undefined };
        } catch (failure) {
          if (controller.signal.aborted) return { sessions: [] };
          return {
            sessions: [],
            error: failure instanceof Error ? failure.message : String(failure),
          };
        }
      }),
    ).then((results) => {
      if (controller.signal.aborted) return;
      setSessions(results.flatMap((result) => result.sessions));
      const failures = results.flatMap((result) => (result.error ? [result.error] : []));
      if (failures.length) setError(failures.join(" "));
      setLoading(false);
    });
    return () => controller.abort();
  }, [active, token, revision]);

  return { sessions, loading, error, refresh };
}
