import React, { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { NativeCliSession, ServerMessage, SessionActivity } from "@agent-workbench/protocol";
import { VoiceIndicator } from "./VoiceApproval";
import { SessionIcon } from "./SessionActions";

function activityStore() {
  let active = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    working(session: { backendId: string; id: string; taskId?: string }) {
      return active.has(session.backendId + ":" + session.id) || Boolean(session.taskId && active.has(session.backendId + ":" + session.taskId));
    },
    replace(items: SessionActivity[]) {
      const next = new Set(items.flatMap((item) => [item.backendId + ":" + item.sessionId, item.backendId + ":" + item.taskId]));
      if (next.size === active.size && [...next].every((id) => active.has(id))) return;
      active = next;
      for (const listener of listeners) listener();
    },
  };
}
const inactive = activityStore();
const ActivityContext = createContext(inactive);

// Read the existing activity snapshot on demand without subscribing a terminal to repaints.
export function useActivityLookup() {
  return useContext(ActivityContext).working;
}

/** A single metadata-only subscription. Only icons whose boolean changes render;
 * no terminal streams, catalog refreshes or animation timers reach React. */
export function SessionActivityProvider({ backendId, token, children }: { backendId: string; token: string; children: React.ReactNode }): React.JSX.Element {
  const store = useMemo(activityStore, []);
  useEffect(() => {
    if (backendId !== "codex" && backendId !== "claude" && backendId !== "opencode" && backendId !== "all") return;
    let disposed = false, socket: WebSocket | undefined, retry: number | undefined, failures = 0;
    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const current = new WebSocket(`${protocol}//${window.location.host}/ws?activity=1&token=${encodeURIComponent(token)}`);
      socket = current;
      current.addEventListener("open", () => {
        if (!disposed) current.send(JSON.stringify({ type: "subscribe.activity", backendId }));
      });
      current.addEventListener("message", (event) => {
        if (disposed || socket !== current) return;
        try {
          const message = JSON.parse(String(event.data)) as ServerMessage;
          if (message.type !== "session.activity" || !Array.isArray(message.activity)) return;
          failures = 0;
          store.replace(message.activity.filter((item) => (backendId === "all" || item.backendId === backendId) && typeof item.sessionId === "string" && typeof item.taskId === "string"));
        } catch { /* Ignore unrelated/unsupported gateway messages. */ }
      });
      current.addEventListener("close", (event) => {
        if (disposed || socket !== current) return;
        store.replace([]);
        if (event.code !== 1008) retry = window.setTimeout(connect, Math.min(15_000, 1000 * 2 ** Math.min(failures++, 4)));
      });
    };
    connect();
    return () => { disposed = true; if (retry !== undefined) window.clearTimeout(retry); socket?.close(); store.replace([]); };
  }, [backendId, token, store]);
  return <ActivityContext.Provider value={store}>{children}</ActivityContext.Provider>;
}

export function useWorkingCount(sessions: NativeCliSession[]) {
  const store = useContext(ActivityContext);
  return useSyncExternalStore(store.subscribe, () => sessions.reduce((n, session) => n + Number(store.working(session)), 0));
}

export function SessionActivityIcon({ session }: { session: NativeCliSession }): React.JSX.Element {
  const store = useContext(ActivityContext);
  const working = useSyncExternalStore(store.subscribe, () => store.working(session));
  return <><SessionIcon icon={session.customization?.icon} working={working} /><VoiceIndicator session={session} /></>;
}
