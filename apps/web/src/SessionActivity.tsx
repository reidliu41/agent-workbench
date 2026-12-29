import type {
  ActivityAction,
  ActivityEntry,
  ActivityUpdate,
  NativeCliSession,
  ServerMessage,
  SessionActivity,
} from "@agent-workbench/protocol";
import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { LoginError, openSocket } from "./gatewayAuth";
import { SessionIcon } from "./SessionActions";

const ActivityPanel = React.lazy(() => import("./ActivityPanel"));

function centerStore() {
  let socket: WebSocket | undefined;
  let expanded = false;
  let backendId = "";
  let unread: number | undefined;
  let working = 0;
  let entries: ActivityEntry[] | undefined;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  function subscribe() {
    if (socket?.readyState !== 1) return;
    socket.send(
      JSON.stringify({
        type: "subscribe.activity",
        backendId,
        center: expanded ? "open" : "badge",
      }),
    );
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    unread: () => unread,
    working: () => working,
    entries: () => entries,
    scope(backend: string) {
      if (backendId === backend) return;
      backendId = backend;
      subscribe();
    },
    connect(current?: WebSocket) {
      socket = current;
      if (current) subscribe();
      else {
        entries = undefined;
        unread = undefined;
        working = 0;
        notify();
      }
    },
    expand(value: boolean) {
      expanded = value;
      entries = undefined;
      subscribe();
    },
    update(change: ActivityUpdate) {
      if (typeof change.unread === "number") unread = Math.max(0, change.unread);
      if (typeof change.working === "number") working = Math.max(0, change.working);
      if (expanded && Array.isArray(change.entries)) {
        if (change.reset) {
          entries = change.entries;
        } else {
          const replaced = new Set([
            ...(change.removed ?? []),
            ...change.entries.map((item) => item.id),
          ]);
          entries = [
            ...change.entries,
            ...(entries ?? []).filter((item) => !replaced.has(item.id)),
          ];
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
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    working(session: { backendId: string; id: string; taskId?: string }) {
      return (
        active.has(`${session.backendId}:${session.id}`) ||
        Boolean(session.taskId && active.has(`${session.backendId}:${session.taskId}`))
      );
    },
    replace(items: SessionActivity[]) {
      const next = new Set(
        items.flatMap((item) => [
          `${item.backendId}:${item.sessionId}`,
          `${item.backendId}:${item.taskId}`,
        ]),
      );
      if (next.size === active.size && [...next].every((id) => active.has(id))) return;
      active = next;
      for (const listener of listeners) listener();
    },
  };
}

const inactive = activityStore();
const ActivityContext = createContext(inactive);

// Read the existing activity snapshot on demand without subscribing a
// terminal to repaints.
export function useActivityLookup() {
  return useContext(ActivityContext).working;
}

export function SessionActivityProvider({
  backendId,
  token,
  children,
}: {
  backendId: string;
  token: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const store = useMemo(activityStore, []);
  const scope = useRef(backendId);
  // Keep pulses scoped to the visible catalogs. Other agents affect only
  // the bell counts unless the user has opened the panel.
  useEffect(() => {
    scope.current = backendId;
    store.center.scope(backendId);
  }, [backendId, store]);
  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | undefined;
    let retry: number | undefined;
    let failures = 0;
    const controller = new AbortController();
    const reconnect = (): void => {
      retry = window.setTimeout(connect, Math.min(15_000, 1000 * 2 ** Math.min(failures++, 4)));
    };
    const connect = async (): Promise<void> => {
      if (disposed) return;
      let current: WebSocket;
      try {
        current = await openSocket(token, "/ws?activity=1", controller.signal);
      } catch (error) {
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
          if (
            message.type === "activity.center" &&
            message.center &&
            typeof message.center.unread === "number"
          ) {
            failures = 0;
            store.center.update(message.center);
            return;
          }
          if (message.type !== "session.activity" || !Array.isArray(message.activity)) return;
          failures = 0;
          store.replace(
            message.activity.filter(
              (item) =>
                (scope.current === "all" || item.backendId === scope.current) &&
                typeof item.sessionId === "string" &&
                typeof item.taskId === "string",
            ),
          );
        } catch {
          // Ignore unrelated or unsupported gateway messages.
        }
      });
      current.addEventListener("close", (event) => {
        if (disposed || socket !== current) return;
        store.center.connect();
        store.replace([]);
        if (event.code !== 1008) reconnect();
      });
    };
    void connect();
    return () => {
      disposed = true;
      controller.abort();
      if (retry !== undefined) window.clearTimeout(retry);
      socket?.close();
      store.center.connect();
      store.replace([]);
    };
  }, [token, store]);
  return <ActivityContext.Provider value={store}>{children}</ActivityContext.Provider>;
}

// A single metadata-only subscription. Only icons whose boolean changes
// render; terminal streams never reach React state.
export function useSessionWorking(session: { backendId: string; id: string; taskId?: string }) {
  const store = useContext(ActivityContext);
  return useSyncExternalStore(store.subscribe, () => store.working(session));
}

export function SessionActivityIcon({ session }: { session: NativeCliSession }): React.JSX.Element {
  const working = useSessionWorking(session);
  return <SessionIcon icon={session.customization?.icon} working={working} />;
}

export function ActivityButton({
  sessions,
  onOpen,
  onChange,
}: {
  sessions: NativeCliSession[];
  onOpen: (entry: ActivityEntry) => void;
  onChange: (input: ActivityAction) => Promise<void>;
}): React.JSX.Element | null {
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
  const label = `Activity${working ? ` · ${working} working` : ""}${unread ? ` · ${unread} unread` : ""}`;
  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={label}
        className="secondary compact-button activity-trigger"
        onClick={() => setOpen((value) => !value)}
        ref={trigger}
        title={label}
        type="button"
      >
        <svg
          aria-hidden="true"
          fill="none"
          height="18"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.8"
          viewBox="0 0 24 24"
          width="18"
        >
          <path d="M3 17c2-2 2.5-4 2.5-8a6.5 6.5 0 0 1 13 0c0 4 .5 6 2.5 8H3ZM9.5 20a3 3 0 0 0 5 0" />
        </svg>
        {unread ? <b>{unread > 99 ? "99+" : unread}</b> : null}
        {working ? <span aria-hidden="true" className="activity-pulse" /> : null}
      </button>
      {open ? (
        <React.Suspense fallback={null}>
          <ActivityPanel
            center={center}
            onChange={onChange}
            onClose={close}
            onOpen={onOpen}
            sessions={sessions}
            trigger={trigger}
          />
        </React.Suspense>
      ) : null}
    </>
  );
}

export type ActivityStore = ReturnType<typeof centerStore>;
