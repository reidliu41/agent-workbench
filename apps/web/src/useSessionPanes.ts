import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { NativeCliSession, Task } from "@agent-workbench/protocol";
import { mobile } from "./mobile";
import type { Catalogs } from "./useSessionCatalogs";
import type { useWorkspaceNavigation } from "./useWorkspaceNavigation";

interface Pane {
  session: NativeCliSession;
  task?: Task;
  error?: string;
}

type OpenTask = (session: NativeCliSession, signal: AbortSignal) => Promise<Task>;
export const sessionKey = (session: Pick<NativeCliSession, "backendId" | "id">) => session.backendId + ":" + session.id;

export function useSessionPanes(navigation: ReturnType<typeof useWorkspaceNavigation>, catalogs: Catalogs, openTask: OpenTask) {
  const { route: { backendId, view, sessionId }, getRoute, getPaneIds, navigate } = navigation;
  const [panes, setPanes] = useState<Pane[]>([]);
  const [side, setSide] = useState<{ view: "prs" | "notes"; key: string }>();
  const sideKey = side?.key;
  const sidePane = view === side?.view && sideKey ? panes.find(p => sessionKey(p.session) === sideKey) : undefined;
  const requests = useRef(new Map<string, AbortController>());

  // A side pane borrows an already mounted terminal when possible. It never
  // replaces the user's normal session selection or saved split layout.
  function showSidePane(session?: NativeCliSession, task?: Task) {
    const key = session && sessionKey(session);
    if (key === sideKey) return;
    const saved = getPaneIds();
    setSide(key && (view === "prs" || view === "notes") ? { view, key } : undefined);
    setPanes(current => {
      const next = current.filter(p => sessionKey(p.session) !== sideKey || saved.includes(sessionKey(p.session)));
      if (session && !next.some(p => sessionKey(p.session) === key)) next.push({ session, task });
      return next;
    });
  }

  function selectKey(key: string | undefined, next: string[], replace: boolean) {
    const route = getRoute();
    const agent = key ? key.slice(0, key.indexOf(":")) : route.backendId;
    navigate({ view: route.view, backendId: agent, sessionId: key?.slice(key.indexOf(":") + 1),
      ...(agent !== route.backendId && { tags: [], stackId: undefined }) }, { replace, paneIds: next });
  }

  // Retain mounted terminals behind Board and Graph. Restore each pane from
  // its own catalog, including when another agent has an identical session ID.
  useLayoutEffect(() => {
    if (side && view !== side.view) showSidePane();
    if (view !== "session") {
      // Keep the visible title, icon and launch settings in sync after edits.
      if (sidePane) {
        const { backendId, id } = sidePane.session;
        const session = catalogs[backendId]?.sessions?.find(s => s.id === id);
        if (session && session !== sidePane.session) setPanes(items => items.map(p => p === sidePane ? { ...p, session } : p));
      }
      return;
    }
    if (!sessionId) {
      if (panes.length) setPanes([]);
      return;
    }
    const current = backendId + ":" + sessionId;
    const keys = mobile ? [current] : getPaneIds();
    const next: Pane[] = [];
    let selected: string | undefined;
    let pending = false;
    for (const key of keys) {
      const split = key.indexOf(":"), agent = key.slice(0, split), id = key.slice(split + 1);
      const previous = panes.find(p => p.session.backendId === agent && (p.session.id === id || p.task?.id === id));
      const catalog = catalogs[agent];
      const session = catalog?.sessions?.find(s => s.id === id || s.taskId === id) ?? previous?.session;
      if (!session) {
        if (!catalog?.sessions) pending = true;
        continue;
      }
      const canonical = sessionKey(session);
      if (key === current) selected = canonical;
      if (!next.some(p => sessionKey(p.session) === canonical)) next.push(previous?.session === session ? previous : { ...previous, session });
    }
    if (next.length !== panes.length || next.some((p, i) => panes[i] !== p)) setPanes(next);
    if (!pending && (selected !== current || next.length !== keys.length)) {
      const resolved = next.map(p => sessionKey(p.session));
      selectKey(selected ?? resolved[0], resolved, true);
    }
  }, [backendId, view, sessionId, catalogs, navigation.ui.paneIds, getPaneIds, navigate, panes, side, sideKey, sidePane]);

  useLayoutEffect(() => () => {
    for (const controller of requests.current.values()) controller.abort();
    requests.current.clear();
  }, []);

  useEffect(() => {
    for (const [key, controller] of requests.current) {
      if (!panes.some(p => sessionKey(p.session) === key) || ((view === "prs" || view === "notes") && key !== sideKey)) {
        controller.abort();
        requests.current.delete(key);
      }
    }
    if (view !== "session" && !sidePane) return;
    const keys = sidePane ? [sessionKey(sidePane.session)] : getPaneIds();
    for (const { session, task, error } of panes) {
      const key = sessionKey(session);
      if (task || error || requests.current.has(key) || !keys.includes(key)) continue;
      const controller = new AbortController();
      requests.current.set(key, controller);
      const settle = (result: Partial<Pane>) => {
        if (controller.signal.aborted) return;
        requests.current.delete(key);
        const target = getRoute().view;
        const attached = target === side?.view && key === sideKey;
        if (!attached && (target !== "session" || !getPaneIds().includes(key))) return;
        setPanes(current => current.map(p => sessionKey(p.session) === key ? { ...p, ...result } : p));
      };
      void openTask(session, controller.signal).then(task => settle({ task }), failure =>
        settle({ error: failure instanceof Error ? failure.message : String(failure) }));
    }
  }, [panes, view, openTask, getRoute, getPaneIds, sidePane, sideKey, side]);

  function select(session: NativeCliSession, append = false, task?: Task) {
    selectSession(session, append, task && { session, task });
  }

  function selectSession(session: Pick<NativeCliSession, "backendId" | "id">, append = false, ready?: Pane) {
    const current = getRoute();
    const ids = mobile ? [] : getPaneIds();
    const key = sessionKey(session);
    const active = current.backendId + ":" + current.sessionId;
    const existing = ids.includes(key);
    const next = existing ? ids : append || !ids.length ? [...ids, key] : ids.map(item => item === active ? key : item);
    if (ready) setPanes(items => [...items.filter(p => next.includes(sessionKey(p.session)) && sessionKey(p.session) !== key), ready]);
    if (existing && panes.some(p => sessionKey(p.session) === key && p.error)) retry(session);
    if (existing && active === key && current.view === "session") return;
    navigate({ view: "session", sessionId: session.id, backendId: session.backendId, returnView: undefined,
      ...(current.backendId !== session.backendId && { tags: [], stackId: undefined }) }, {
      replace: (existing || append) && current.view === "session", paneIds: next,
    });
  }

  function focus(session: NativeCliSession) {
    const route = getRoute(), key = sessionKey(session), keys = getPaneIds();
    if (route.view === "session" && route.backendId + ":" + route.sessionId !== key && keys.includes(key)) {
      selectKey(key, keys, true);
    }
  }

  function remove(agent: string, ids: Set<string>) {
    const current = getRoute(), before = getPaneIds();
    const removed = new Set([...ids].map(id => agent + ":" + id));
    if (sideKey && removed.has(sideKey)) setSide(undefined);
    const next = before.filter(key => !removed.has(key));
    if (before.length !== next.length) {
      const active = current.backendId + ":" + current.sessionId;
      const index = Math.max(0, before.indexOf(active));
      const selected = next.includes(active) ? active : next[Math.min(index, next.length - 1)];
      selectKey(selected, next, true);
    }
    setPanes(current => current.filter(p => !removed.has(sessionKey(p.session))));
  }

  function retry(session: Pick<NativeCliSession, "backendId" | "id">) {
    setPanes(current => current.map(p => sessionKey(p.session) === sessionKey(session) ? { session: p.session } : p));
  }

  function update(task: Task) {
    setPanes(current => current.map(p => p.task?.id === task.id ? { ...p, task } : p));
  }

  return { panes, sidePane, showSidePane, select, selectSession, focus, remove, update, retry };
}
