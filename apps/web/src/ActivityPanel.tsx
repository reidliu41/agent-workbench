import type {
  ActivityAction,
  ActivityEntry,
  ActivityState,
  NativeCliSession,
} from "@agent-workbench/protocol";
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { agents } from "./components/AgentSelector";
import type { ActivityStore } from "./SessionActivity";
import { SessionTimestamp } from "./SessionTimestamp";
import "./activityPanel.css";

const filters = ["All", "Needs you", "Working", "Finished", "Failed"] as const;
const labels: Record<ActivityState, string> = {
  working: "Working",
  approval: "Waiting for approval",
  input: "Waiting for input",
  finished: "Finished",
  failed: "Failed",
};
const group: Record<ActivityState, (typeof filters)[number]> = {
  working: "Working",
  approval: "Needs you",
  input: "Needs you",
  finished: "Finished",
  failed: "Failed",
};
const priority: Record<ActivityState, number> = {
  approval: 0,
  input: 0,
  working: 1,
  finished: 2,
  failed: 2,
};

function activityKey(item: { backendId: string; profile?: string; sessionId: string }): string {
  return `${item.backendId}:${item.profile ?? ""}:${item.sessionId}`;
}

function Glyph({ icon }: { icon: ActivityState | "mute" | "unmute" | "read" | "unread" }) {
  const paths = {
    working: "M2 12h5l3-8 4 16 3-8h5",
    approval: "M12 3 4 6v6q0 5 8 9 8-4 8-9V6z M12 8v5m0 3v.2",
    input: "M5 4h14q2 0 2 2v10q0 2-2 2H9l-6 4V6q0-2 2-2 M8 9h8m-8 4h5",
    finished: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M8 12l3 3 5-6",
    failed: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M9 9l6 6m0-6-6 6",
    mute: "M3 17c2-2 2.5-4 2.5-8a6.5 6.5 0 0 1 13 0c0 4 .5 6 2.5 8H3ZM9.5 20a3 3 0 0 0 5 0",
    unmute: "M3 3l18 18M6 6c-1 4 0 8-3 11h14M10 3q8-2 8.5 6l.5 4M9.5 20a3 3 0 0 0 5 0",
    read: "M4 12l5 5L20 6",
    unread: "M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  };
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height="17"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
      width="17"
    >
      <path d={paths[icon]} />
    </svg>
  );
}

export default function ActivityPanel({
  center,
  trigger,
  sessions,
  onChange,
  onClose,
  onOpen,
}: {
  center: ActivityStore;
  trigger: RefObject<HTMLButtonElement | null>;
  sessions: NativeCliSession[];
  onChange: (action: ActivityAction) => Promise<void>;
  onClose: () => void;
  onOpen: (entry: ActivityEntry) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<(typeof filters)[number]>("All");
  const [error, setError] = useState(false);
  const entries = useSyncExternalStore(center.subscribe, center.entries);
  const names = useMemo(() => {
    const titles = new Map<string, string>();
    for (const session of sessions) {
      titles.set(
        activityKey({
          backendId: session.backendId,
          sessionId: session.id,
          profile: session.profile,
        }),
        session.displayName,
      );
    }
    return titles;
  }, [sessions]);
  const rows = useMemo(
    () =>
      entries
        ?.filter((item) => filter === "All" || group[item.state] === filter)
        .sort(
          (left, right) =>
            priority[left.state] - priority[right.state] || right.at.localeCompare(left.at),
        ),
    [entries, filter],
  );
  const needs = entries?.filter((item) => group[item.state] === "Needs you").length ?? 0;

  useLayoutEffect(() => {
    const layout = () => {
      const button = trigger.current;
      if (!panel.current || !button) return;
      const title = button.closest(".brand")?.querySelector("h1");
      const bottom = Math.max(
        button.getBoundingClientRect().bottom,
        title?.getBoundingClientRect().bottom ?? 0,
      );
      const top = Math.max(10, Math.min(bottom + 8, window.innerHeight - 160));
      panel.current.style.setProperty("--activity-top", `${top}px`);
    };
    layout();
    panel.current?.focus({ preventScroll: true });
    window.addEventListener("resize", layout);
    return () => window.removeEventListener("resize", layout);
  }, [trigger]);

  useEffect(() => {
    const outside = (event: Event) => {
      if (
        !panel.current?.contains(event.target as Node) &&
        !trigger.current?.contains(event.target as Node)
      )
        onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("popstate", onClose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("popstate", onClose);
    };
  }, [trigger, onClose]);

  function change(action: ActivityAction) {
    setError(false);
    void onChange(action).catch(() => setError(true));
  }

  return createPortal(
    <div aria-label="Activity" className="activity-panel" ref={panel} role="dialog" tabIndex={-1}>
      <header>
        <strong>Activity</strong>
        <button
          className="secondary"
          disabled={!entries?.some((item) => priority[item.state] === 2 && !item.read)}
          onClick={() => change({ action: "readAll" })}
          title="Mark finished and failed turns as read"
          type="button"
        >
          Mark all read
        </button>
        <button
          aria-label="Close activity"
          className="secondary"
          onClick={() => {
            onClose();
            trigger.current?.focus();
          }}
          type="button"
        >
          ×
        </button>
      </header>
      <fieldset aria-label="Filter activity" className="activity-filters">
        {filters.map((name) => (
          <button
            aria-pressed={filter === name}
            key={name}
            onClick={() => setFilter(name)}
            type="button"
          >
            {name}
            {name === "Needs you" && needs ? <b>{needs}</b> : null}
          </button>
        ))}
      </fieldset>
      {error ? <p role="alert">Could not update activity. Try again.</p> : null}
      <div className="activity-items" key={filter}>
        {!rows ? (
          <p>Connecting…</p>
        ) : !rows.length ? (
          <p>
            {filter === "All"
              ? "No activity yet. Work in a session to see updates here across all agents."
              : "No matching activity."}
          </p>
        ) : (
          rows.map((item) => {
            const title = names.get(activityKey(item)) || item.title;
            const mark = item.read ? "Mark unread" : "Mark read";
            const mute = item.muted ? "Unmute session" : "Mute session";
            const history = priority[item.state] === 2;
            const agent =
              agents.find((candidate) => candidate.id === item.backendId)?.name ?? item.backendId;
            return (
              <div
                className="activity-item"
                data-muted={item.muted}
                data-state={item.state}
                key={item.id}
              >
                <button
                  aria-label={`Open ${title}: ${labels[item.state]}${item.muted ? ", muted" : ""}${!item.read && !item.muted ? ", unread" : ""}`}
                  className="activity-open"
                  onClick={() => {
                    if (history && !item.read) change({ action: "read", id: item.id });
                    onClose();
                    onOpen(item);
                  }}
                  title={`Open ${title} · ${item.sessionId}`}
                  type="button"
                >
                  <span className="activity-symbol">
                    <Glyph icon={item.state} />
                  </span>
                  <span className="activity-description">
                    <strong>
                      {!item.read && !item.muted ? <i aria-hidden="true" /> : null}
                      {title}
                    </strong>
                    <span>
                      {labels[item.state]}
                      {item.muted ? <small>Muted</small> : null}
                    </span>
                    <small>
                      {agent}
                      {item.profile ? ` · ${item.profile}` : ""} ·{" "}
                      <SessionTimestamp value={item.at} />
                    </small>
                  </span>
                </button>
                {history ? (
                  <button
                    aria-label={mark}
                    className="activity-action"
                    onClick={() => change({ action: item.read ? "unread" : "read", id: item.id })}
                    title={mark}
                    type="button"
                  >
                    <Glyph icon={item.read ? "unread" : "read"} />
                  </button>
                ) : null}
                <button
                  aria-label={mute}
                  className="activity-action"
                  onClick={() => change({ action: item.muted ? "unmute" : "mute", id: item.id })}
                  title={mute}
                  type="button"
                >
                  <Glyph icon={item.muted ? "unmute" : "mute"} />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>,
    document.body,
  );
}
