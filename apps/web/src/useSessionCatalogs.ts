import { useCallback, useEffect, useRef, useState } from "react";
import type { NativeCliSession, NativeCliSessionListResponse } from "@agent-workbench/protocol";
import { agents } from "./AgentSelector";

export type Catalogs = Record<string, { sessions?: NativeCliSession[]; loading?: boolean; error?: string }>;
const empty: NativeCliSession[] = [];

export function useSessionCatalogs(backend: string, projects: boolean, paneIds: string[],
  load: (id: string, force: boolean, signal: AbortSignal) => Promise<NativeCliSessionListResponse>) {
  const [catalogs, setCatalogs] = useState<Catalogs>({});
  const requests = useRef(new Map<string, AbortController>());
  const refresh = useCallback(async (id: string, force = false, quiet = false) => {
    const previous = requests.current.get(id);
    if (previous && !force) return;
    previous?.abort();
    const controller = new AbortController();
    requests.current.set(id, controller);
    if (!quiet) setCatalogs(all => ({ ...all, [id]: { ...all[id], loading: true, error: undefined } }));
    try {
      const result = await load(id, force, controller.signal);
      if (!controller.signal.aborted) setCatalogs(all => ({ ...all, [id]: { sessions: result.sessions } }));
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      setCatalogs(all => ({ ...all, [id]: { sessions: all[id]?.sessions,
        error: quiet && all[id]?.sessions ? all[id].error : message } }));
    } finally {
      if (requests.current.get(id) === controller) requests.current.delete(id);
    }
  }, [load]);

  // Only the active agent uses the regular Sessions timer. Other catalogs
  // are fetched once on entry, on explicit refresh, or to restore a split.
  const wanted = [...new Set([backend, ...paneIds.map(key => key.split(":")[0]!),
    ...(projects ? agents.map(a => a.id) : [])])].sort().join(",");
  useEffect(() => {
    const ids = wanted.split(",");
    for (const [id, request] of requests.current) if (!ids.includes(id)) {
      request.abort();
      requests.current.delete(id);
    }
    setCatalogs(all => Object.keys(all).every(id => ids.includes(id)) ? all :
      Object.fromEntries(Object.entries(all).filter(([id]) => ids.includes(id))));
    for (const id of ids) if (!catalogs[id]) void refresh(id);
  }, [wanted, refresh]);
  useEffect(() => {
    const refreshActive = () => void refresh(backend, false, true);
    const timer = window.setInterval(refreshActive, 10_000);
    window.addEventListener("focus", refreshActive);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refreshActive); };
  }, [backend, refresh]);
  useEffect(() => () => {
    for (const request of requests.current.values()) request.abort();
    requests.current.clear();
  }, []);

  function update(id: string, edit: (items: NativeCliSession[]) => NativeCliSession[]) {
    requests.current.get(id)?.abort();
    requests.current.delete(id);
    setCatalogs(all => ({ ...all, [id]: { sessions: edit(all[id]?.sessions ?? []) } }));
  }

  return { catalogs, sessions: catalogs[backend]?.sessions ?? empty, refresh, update };
}
