import { LoginError, openSocket } from "./gatewayAuth";
import React, { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ActivityAction, ActivityEntry, ActivityUpdate, NativeCliSession, ServerMessage, SessionActivity } from "@agent-workbench/protocol";
import { VoiceIndicator } from "./VoiceApproval";
import { SessionIcon } from "./SessionActions";
import type { Catalogs } from "./useSessionCatalogs";

const ActivityPanel = React.lazy(() => import("./ActivityPanel"));
const noApprovals: NonNullable<ActivityUpdate["codexApprovals"]> = [];

function centerStore() {
  let socket: WebSocket | undefined, expanded = false, backendId = "";
  let unread: number | undefined;
  let working = 0;
  let entries: ActivityEntry[] | undefined;
  let approvals = noApprovals;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(listener => listener());
  function subscribe() {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({
      type: "subscribe.activity", backendId, center: expanded ? "open" : "badge",
    }));
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    unread: () => unread,
    working: () => working,
    entries: () => entries,
    approvals: () => approvals,
    scope(backend: string) {
      if (backendId === backend) return;
      backendId = backend;
      subscribe();
    },
    connect(current?: WebSocket) {
      socket = current;
      if (current) subscribe();
      else { entries = undefined; unread = undefined; working = 0; approvals = noApprovals; notify(); }
    },
    expand(value: boolean) {
      expanded = value;
      entries = undefined;
      subscribe();
    },
    update(change: ActivityUpdate) {
      unread = change.unread;
      working = change.working ?? 0;
      const pending = change.codexApprovals ?? noApprovals;
      if (pending.length !== approvals.length || pending.some((item, i) => item.id !== approvals[i]?.id)) approvals = pending;
      if (expanded && change.entries) {
        if (change.reset) entries = change.entries;
        else if (entries) {
          const replaced = new Set([...(change.removed ?? []), ...change.entries.map(item => item.id)]);
          entries = [...change.entries, ...entries.filter(item => !replaced.has(item.id))];
        }
      }
      notify();
    },
  };
}

function activityStore() {
  let active = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    center: centerStore(),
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

export function usePendingCodexApprovals() {
  const { center } = useContext(ActivityContext);
  return useSyncExternalStore(center.subscribe, center.approvals);
}

// Read the existing activity snapshot on demand without subscribing a terminal to repaints.
export function useActivityLookup() {
  return useContext(ActivityContext).working;
}

export function useSessionWorking(session: { backendId: string; id: string; taskId?: string }) {
  const store = useContext(ActivityContext);
  return useSyncExternalStore(store.subscribe, () => store.working(session));
}

/** A single metadata-only subscription. Only icons whose boolean changes render;
 * no terminal streams, catalog refreshes or animation timers reach React. */
export function SessionActivityProvider({ backendId, token, children }: { backendId: string; token: string; children: React.ReactNode }): React.JSX.Element {
  const store = useMemo(activityStore, []);
  // Keep pulses scoped to the visible catalogs. Other agents affect only
  // the bell counts unless the user has opened the panel.
  useEffect(() => store.center.scope(backendId), [backendId, store]);
  useEffect(() => {
    let disposed = false, socket: WebSocket | undefined, retry: number | undefined, failures = 0;
    const controller = new AbortController();
    const reconnect = () => {
      retry = window.setTimeout(connect, Math.min(15_000, 1000 * 2 ** Math.min(failures++, 4)));
    };
    async function connect() {
      if (disposed) return;
      let current: WebSocket;
      try { current = await openSocket(token, "/ws?activity=1", controller.signal); }
      catch (error) {
        if (!disposed && !(error instanceof LoginError)) reconnect();
        return;
      }
      socket = current;
      current.addEventListener("open", () => {
        if (!disposed && socket === current) store.center.connect(current);
      });
      current.addEventListener("message", (event) => {
        if (disposed || socket !== current) return;
        try {
          const message = JSON.parse(String(event.data)) as ServerMessage;
          if (message.type === "activity.center" && message.center) {
            failures = 0;
            store.center.update(message.center);
            return;
          }
          if (message.type !== "session.activity" || !Array.isArray(message.activity)) return;
          failures = 0;
          store.replace(message.activity.filter((item) => typeof item.sessionId === "string" && typeof item.taskId === "string"));
        } catch { /* Ignore unrelated/unsupported gateway messages. */ }
      });
      current.addEventListener("close", (event) => {
        if (disposed || socket !== current) return;
        store.center.connect();
        store.replace([]);
        if (event.code !== 1008) reconnect();
      });
    }
    connect();
    return () => { disposed = true; controller.abort(); window.clearTimeout(retry); socket?.close(); store.center.connect(); store.replace([]); };
  }, [token, store]);
  return <ActivityContext.Provider value={store}>{children}</ActivityContext.Provider>;
}

export function useWorkingCount(sessions: NativeCliSession[]) {
  const store = useContext(ActivityContext);
  return useSyncExternalStore(store.subscribe, () => sessions.reduce((n, session) => n + Number(store.working(session)), 0));
}

export function SessionActivityIcon({ session }: { session: NativeCliSession }): React.JSX.Element {
  const working = useSessionWorking(session);
  return <><SessionIcon icon={session.customization?.icon} working={working} /><VoiceIndicator session={session} working={working} /></>;
}

export function ActivityButton({ catalogs, onOpen, onChange }: {
  catalogs: Catalogs;
  onOpen: (entry: ActivityEntry) => void;
  onChange: (input: ActivityAction) => Promise<void>;
}) {
  const { center } = useContext(ActivityContext);
  const unread = useSyncExternalStore(center.subscribe, center.unread);
  const working = useSyncExternalStore(center.subscribe, center.working);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = React.useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!open) return;
    center.expand(true);
    return () => center.expand(false);
  }, [center, open]);
  if (unread === undefined && !open) return null;
  const label = "Activity" + (working ? ` · ${working} working` : "") + (unread ? ` · ${unread} unread` : "");
  return <>
    <button ref={trigger} type="button" className="secondary activity-trigger" aria-label={label} title={label}
      aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(value => !value)}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 17c2-2 2.5-4 2.5-8a6.5 6.5 0 0 1 13 0c0 4 .5 6 2.5 8H3ZM9.5 20a3 3 0 0 0 5 0"/>
      </svg>
      {!!unread && <b>{unread > 99 ? "99+" : unread}</b>}
      {!!working && <span className="activity-pulse" aria-hidden="true" />}
    </button>
    {open && <React.Suspense fallback={null}><ActivityPanel center={center} trigger={trigger} catalogs={catalogs}
      onClose={close} onOpen={onOpen} onChange={onChange} /></React.Suspense>}
  </>;
}

export type ActivityStore = ReturnType<typeof centerStore>;
