import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { ActivityAction, ActivityEntry, ActivityState } from "@agent-workbench/protocol";
import { agents } from "./AgentSelector";
import type { ActivityStore } from "./SessionActivity";
import { SessionTimestamp } from "./SessionTimestamp";
import type { Catalogs } from "./useSessionCatalogs";
import "./activityPanel.css";

const filters = ["All", "Needs you", "Working", "Finished", "Failed"] as const;
const labels = { working: "Working", approval: "Waiting for approval", input: "Waiting for input", finished: "Finished", failed: "Failed" };
const group = { working: "Working", approval: "Needs you", input: "Needs you", finished: "Finished", failed: "Failed" };
const priority = { approval: 0, input: 0, working: 1, finished: 2, failed: 2 };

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
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[icon]} /></svg>;
}

export default function ActivityPanel({ center, trigger, catalogs, onChange, onClose, onOpen }: {
  center: ActivityStore;
  trigger: React.RefObject<HTMLButtonElement | null>;
  catalogs: Catalogs;
  onChange: (action: ActivityAction) => Promise<void>;
  onClose: () => void;
  onOpen: (entry: ActivityEntry) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<typeof filters[number]>("All");
  const [error, setError] = useState(false);
  const entries = useSyncExternalStore(center.subscribe, center.entries);
  const names = useMemo(() => {
    const titles = new Map<string, string>();
    for (const catalog of Object.values(catalogs)) for (const session of catalog.sessions ?? []) {
      titles.set(session.backendId + ":" + session.id, session.displayName);
    }
    return titles;
  }, [catalogs]);
  const rows = useMemo(() => entries?.filter(item => filter === "All" || group[item.state] === filter)
    .sort((a, b) => priority[a.state] - priority[b.state] || b.at.localeCompare(a.at)), [entries, filter]);
  const needs = entries?.filter(item => group[item.state] === "Needs you").length ?? 0;

  useLayoutEffect(() => {
    const layout = () => {
      const button = trigger.current;
      if (!panel.current || !button) return;
      const title = button.closest(".brand")?.querySelector("h1");
      const bottom = Math.max(button.getBoundingClientRect().bottom, title?.getBoundingClientRect().bottom ?? 0);
      panel.current.style.setProperty("--activity-top", (bottom + 8) + "px");
    };
    layout();
    panel.current?.focus({ preventScroll: true });
    window.addEventListener("resize", layout);
    return () => window.removeEventListener("resize", layout);
  }, [trigger]);

  useEffect(() => {
    const outside = (event: Event) => {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("popstate", onClose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("popstate", onClose);
    };
  }, [trigger, onClose]);

  function change(action: ActivityAction) {
    setError(false);
    void onChange(action).catch(() => setError(true));
  }

  return createPortal(<div ref={panel} tabIndex={-1} role="dialog" aria-label="Activity" className="activity-panel">
    <header>
      <strong>Activity</strong>
      <button type="button" className="secondary" disabled={!entries?.some(item => priority[item.state] === 2 && !item.read)}
        title="Mark finished and failed turns as read" onClick={() => change({ action: "readAll" })}>Mark all read</button>
      <button type="button" className="secondary" aria-label="Close activity" onClick={() => { onClose(); trigger.current?.focus(); }}>×</button>
    </header>
    <div className="activity-filters" role="group" aria-label="Filter activity">
      {filters.map(name => <button type="button" key={name} aria-pressed={filter === name} onClick={() => setFilter(name)}>
        {name}{name === "Needs you" && !!needs && <b>{needs}</b>}
      </button>)}
    </div>
    {error && <p role="alert">Could not update activity. Try again.</p>}
    <div key={filter} className="activity-items">
      {!rows ? <p>Connecting…</p> : !rows.length ? <p>{filter === "All"
        ? "No activity yet. Work in a session to see updates here across all agents." : "No matching activity."}</p> :
        rows.map(item => {
          const title = names.get(item.backendId + ":" + item.sessionId) || item.title;
          const mark = item.read ? "Mark unread" : "Mark read";
          const mute = item.muted ? "Unmute session" : "Mute session";
          const history = priority[item.state] === 2;
          return <div key={item.id} className="activity-item" data-state={item.state} data-muted={item.muted}>
            <button type="button" className="activity-open" title={`Open ${title} · ${item.sessionId}`} onClick={() => {
              if (history && !item.read) change({ action: "read", id: item.id });
              onClose();
              onOpen(item);
            }}>
              <span className="activity-symbol"><Glyph icon={item.state} /></span>
              <span className="activity-description">
                <strong>{!item.read && !item.muted && <i aria-label="Unread" />}{title}</strong>
                <span>{labels[item.state]}{item.muted && <small>Muted</small>}</span>
                <small>{agents.find(agent => agent.id === item.backendId)?.name} · <SessionTimestamp value={item.at} /></small>
              </span>
            </button>
            {history && <button type="button" className="activity-action" aria-label={mark} title={mark}
              onClick={() => change({ action: item.read ? "unread" : "read", id: item.id })}>
              <Glyph icon={item.read ? "unread" : "read"} />
            </button>}
            <button type="button" className="activity-action" aria-label={mute} title={mute}
              onClick={() => change({ action: item.muted ? "unmute" : "mute", id: item.id })}>
              <Glyph icon={item.muted ? "unmute" : "mute"} />
            </button>
          </div>;
        })}
    </div>
  </div>, document.body);
}
