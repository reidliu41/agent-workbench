import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { NativeCliSession, Task } from "@agent-workbench/protocol";
import { mobile } from "./mobile";
import type { useWorkspaceNavigation } from "./useWorkspaceNavigation";

interface Pane {
  session: NativeCliSession;
  task?: Task;
  error?: string;
}

type OpenTask = (session: NativeCliSession, signal: AbortSignal) => Promise<Task>;

export function useSessionPanes(navigation: ReturnType<typeof useWorkspaceNavigation>, sessions: NativeCliSession[], loaded: boolean, openTask: OpenTask) {
  const { route: { backendId, view, sessionId }, getRoute, getPaneIds, navigate } = navigation;
  const [panes, setPanes] = useState<Pane[]>([]);
  const requests = useRef(new Map<string, AbortController>());

  // Retain mounted terminals behind Board and Graph. Loading those pages directly
  // must not start any hidden CLI processes.
  useLayoutEffect(() => {
    if (view !== "session" || !loaded) return;
    if (!sessionId) {
      if (panes.length) setPanes([]);
      return;
    }
    const ids = mobile ? [sessionId] : getPaneIds();
    const next: Pane[] = [];
    let selected: string | undefined;
    for (const id of ids) {
      const previous = panes.find(p => p.session.backendId === backendId && (p.session.id === id || p.task?.id === id));
      const session = sessions.find(s => s.id === id || s.taskId === id) ?? previous?.session;
      if (!session) continue;
      if (id === sessionId) selected = session.id;
      if (!next.some(p => p.session.id === session.id)) next.push(previous?.session === session ? previous : { ...previous, session });
    }
    if (next.length !== panes.length || next.some((p, i) => panes[i] !== p)) setPanes(next);
    if (selected !== sessionId || next.length !== ids.length) {
      navigate({ sessionId: selected ?? next[0]?.session.id }, { replace: true, paneIds: next.map(p => p.session.id) });
    }
  }, [backendId, view, sessionId, loaded, sessions, navigation.ui.paneIds, getPaneIds, navigate, panes]);

  useLayoutEffect(() => {
    setPanes([]);
    return () => {
      for (const controller of requests.current.values()) controller.abort();
      requests.current.clear();
    };
  }, [backendId]);

  useEffect(() => {
    // Each pane owns its request. Closing a loading pane cannot resurrect it
    // or invalidate an unrelated open that finishes in a different order.
    for (const [id, controller] of requests.current) {
      if (!panes.some(p => p.session.id === id)) {
        controller.abort();
        requests.current.delete(id);
      }
    }
    if (view !== "session" || !loaded) return;
    for (const { session, task, error } of panes) {
      if (task || error || requests.current.has(session.id) || !getPaneIds().includes(session.id)) continue;
      const controller = new AbortController();
      requests.current.set(session.id, controller);
      const settle = (result: Partial<Pane>) => {
        if (controller.signal.aborted) return;
        requests.current.delete(session.id);
        if (getRoute().view !== "session" || !getPaneIds().includes(session.id)) return;
        setPanes(current => current.map(p => p.session.id === session.id ? { ...p, ...result } : p));
      };
      void openTask(session, controller.signal).then(task => settle({ task }), failure =>
        settle({ error: failure instanceof Error ? failure.message : String(failure) }));
    }
  }, [panes, view, loaded, openTask, getRoute, getPaneIds]);

  function select(id: string, append = false, created?: Pane) {
    const current = getRoute();
    const ids = mobile ? [] : getPaneIds();
    const existing = ids.includes(id);
    const next = existing ? ids : append || !ids.length ? [...ids, id] : ids.map(item => item === current.sessionId ? id : item);
    if (created) setPanes(items => [...items.filter(p => next.includes(p.session.id) && p.session.id !== id), created]);
    if (existing && panes.some(p => p.session.id === id && p.error)) retry(id);
    if (existing && current.sessionId === id && current.view === "session") return;
    navigate({ view: "session", sessionId: id, returnView: undefined }, {
      replace: (existing || append) && current.view === "session", paneIds: next,
    });
  }

  function focus(id: string) {
    const route = getRoute();
    if (route.view === "session" && route.sessionId !== id && getPaneIds().includes(id)) {
      navigate({ sessionId: id }, { replace: true });
    }
  }

  function remove(ids: Set<string>) {
    const current = getRoute();
    if (current.backendId !== backendId) return;
    const before = getPaneIds();
    const next = before.filter(id => !ids.has(id));
    if (before.length !== next.length) {
      const index = Math.max(0, before.indexOf(current.sessionId!));
      const selected = next.includes(current.sessionId!) ? current.sessionId : next[Math.min(index, next.length - 1)];
      navigate({ sessionId: selected }, { replace: true, paneIds: next });
    }
    setPanes(current => current.filter(p => !ids.has(p.session.id) && !ids.has(p.task?.id ?? "")));
  }

  function retry(id: string) {
    setPanes(current => current.map(p => p.session.id === id ? { session: p.session } : p));
  }

  function update(task: Task) {
    setPanes(current => current.map(p => p.task?.id === task.id ? { ...p, task } : p));
  }

  return { panes, select, focus, remove, update, retry };
}
