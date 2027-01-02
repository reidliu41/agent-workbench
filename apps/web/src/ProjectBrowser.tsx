import React, { useEffect, useMemo, useState } from "react";
import { SEARCH_QUERY_LIMIT, type BackendStatus, type NativeCliSession } from "@agent-workbench/protocol";
import { AgentSelector, agents } from "./AgentSelector";
import { PinIcon, SessionActionButton, type SessionMenuHandler } from "./SessionActions";
import { SessionActivityIcon, useWorkingCount } from "./SessionActivity";
import { CardDetailsIcon } from "./SessionCardDetails";
import { SessionTimestamp } from "./SessionTimestamp";
import { useApprovalThreads } from "./VoiceApproval";
import type { Catalogs } from "./useSessionCatalogs";
import { sessionKey } from "./useSessionPanes";
import { useSessionSearch } from "./useSessionSearch";
import "./projects.css";

const ProjectDocs = React.lazy(() => import("./DocsPanel").then(module => ({ default: module.ProjectDocs })));

interface Folder {
  path: string;
  name: string;
  sessions: NativeCliSession[];
  lastUpdated: string;
}

function groupFolders(sessions: NativeCliSession[], pins: Set<string>) {
  const groups = new Map<string, Folder>();
  for (const session of sessions) {
    // Use the gateway's working directory. Two checkouts with the same name
    // (or different worktrees of one repository) must stay independent.
    const path = session.cwd;
    let group = groups.get(path);
    if (!group) {
      const name = path.split(path.startsWith("/") ? "/" : /[\\/]/).filter(Boolean).at(-1) || path || "Unknown folder";
      group = { path, name, sessions: [], lastUpdated: session.lastUpdated };
      groups.set(path, group);
    }
    group.sessions.push(session);
    if (session.lastUpdated > group.lastUpdated) group.lastUpdated = session.lastUpdated;
  }
  for (const group of groups.values()) group.sessions.sort((a, b) =>
    Number(!!b.customization?.pinned) - Number(!!a.customization?.pinned) || b.lastUpdated.localeCompare(a.lastUpdated));
  return [...groups.values()].sort((a, b) => Number(pins.has(b.path)) - Number(pins.has(a.path)) ||
    b.lastUpdated.localeCompare(a.lastUpdated) || a.path.localeCompare(b.path));
}

function ProjectActivity({ sessions, waiting }: { sessions: NativeCliSession[]; waiting: boolean }) {
  const count = useWorkingCount(sessions);
  return <>
    {waiting && <span className="project-waiting" title="Awaiting approval" aria-label="Awaiting approval">!</span>}
    {count > 0 && <span className="project-working" title={count + " working"} aria-label={count + " working"}>● {count}</span>}
  </>;
}

const pageSize = 50;
const labels: Record<string, string> = { codex: "Codex", claude: "Claude", opencode: "OpenCode", "brainstorm-mix": "Mix" };

interface Props {
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
  backends: BackendStatus[];
  catalogs: Catalogs;
  active?: string;
  canSplit: boolean;
  drag: Pick<ReturnType<typeof import("./SessionPane").usePaneDrag>, "start" | "end">;
  refresh: (id: string, force: boolean) => Promise<void>;
  onMenu: SessionMenuHandler;
  onOpen: (session: NativeCliSession) => void;
  onNew: (agent: string, path?: string) => void;
}

export default function ProjectBrowser({ api, backends, catalogs, active, canSplit, drag, refresh, onMenu, onOpen, onNew }: Props) {
  const [docs, setDocs] = useState<string>();
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [pins, setPins] = useState(new Set<string>());
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [adding, setAdding] = useState<string>();
  const waiting = useApprovalThreads();
  const sources = filter === "all" ? agents : agents.filter(a => a.id === filter);
  const loading = sources.some(a => !catalogs[a.id] || catalogs[a.id]?.loading);
  const sessions = useMemo(() => agents.flatMap(a =>
    filter === "all" || filter === a.id ? catalogs[a.id]?.sessions ?? [] : []), [filter, catalogs]);
  const results = useSessionSearch(sessions, query);
  const groups = useMemo(() => groupFolders(results, pins), [results, pins]);
  const [limits, setLimits] = useState(new Map<string, number>());
  const [expanded, setExpanded] = useState(new Map<string, boolean>());
  const open = (group: Folder) => expanded.get(group.path) ??
    (Boolean(query.trim()) || group.sessions.some(s => sessionKey(s) === active));
  const allOpen = groups.length > 0 && groups.every(open);

  useEffect(() => {
    const abort = new AbortController();
    void api<string[]>("/api/project-pins", { signal: abort.signal }).then(paths => {
      if (!abort.signal.aborted) setPins(new Set(paths));
    }).catch(() => { if (!abort.signal.aborted) setNotice("Project pins unavailable. Check your gateway."); });
    return () => abort.abort();
  }, [api]);

  async function pin(path: string, pinned: boolean) {
    setSaving(true);
    try {
      const paths = await api<string[]>("/api/project-pins", { method: "PATCH", body: JSON.stringify({ path, pinned }) });
      setPins(new Set(paths));
      setNotice("");
    } catch { setNotice("Could not save project pin. Check your gateway."); }
    finally { setSaving(false); }
  }

  return <>
    {docs && <React.Suspense fallback={null}><ProjectDocs project={docs} api={api} close={() => setDocs(undefined)} /></React.Suspense>}
    <AgentSelector filter backends={backends} value={filter} onChange={id => { setFilter(id); setAdding(undefined); setLimits(new Map()); }} />
    <input type="search" aria-label="Search projects and sessions" className="session-search" maxLength={SEARCH_QUERY_LIMIT}
      placeholder="Search projects and sessions…" value={query} onChange={event => { setQuery(event.target.value); setExpanded(new Map()); setLimits(new Map()); }} />
    <div className="native-session-list-tools">
      <small aria-live="polite">{groups.length} {groups.length === 1 ? "project" : "projects"} · {results.length} {results.length === 1 ? "session" : "sessions"}</small>
      <button type="button" className="secondary compact-button session-card-details-toggle" disabled={!groups.length}
        aria-label={allOpen ? "Collapse all projects" : "Expand all projects"} title={allOpen ? "Collapse all projects" : "Expand all projects"}
        onClick={() => setExpanded(new Map(groups.map(g => [g.path, !allOpen])))}>
        <CardDetailsIcon expanded={allOpen} />
      </button>
      <button type="button" className="secondary icon-button session-refresh-button" disabled={loading} title="Refresh projects"
        aria-label="Refresh projects" onClick={() => sources.forEach(a => void refresh(a.id, true))}>
        <svg aria-hidden="true" fill="none" viewBox="0 0 20 20"><path d="M16.5 9a6.5 6.5 0 1 0-1.8 5.5M16.5 4.5V9H12" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" /></svg>
      </button>
    </div>
    <div className="native-session-list project-list" aria-busy={loading}>
      {notice && <small role="status">{notice}</small>}
      {sources.map(a => catalogs[a.id]?.error && <div className="project-issue" key={a.id} title={catalogs[a.id]?.error}>
        {a.name} unavailable <button className="secondary compact-button" type="button" onClick={() => void refresh(a.id, true)}>Retry</button>
      </div>)}
      {!groups.length && <p className="empty">{loading ? "Loading projects…" : query ? "No matching projects or sessions." : "No sessions for this selection."}</p>}
      {groups.map(group => {
        const { path, name } = group;
        const isOpen = open(group), pinned = pins.has(path);
        // Only mount the first page of a long folder. Keep a selected older
        // session reachable without rendering every intervening card.
        const limit = limits.get(path) ?? pageSize;
        const visible = isOpen ? group.sessions.slice(0, limit) : [];
        if (isOpen && active && group.sessions.length > limit) {
          const index = group.sessions.findIndex(s => sessionKey(s) === active);
          if (index >= limit) visible.push(group.sessions[index]!);
        }
        const hasApproval = !!waiting && group.sessions.some(s => s.backendId === "codex" && waiting?.has(s.id));
        return <section className="project-group" key={path} data-project-path={path}>
          <div className="project-heading">
            <button type="button" className="project-toggle" aria-expanded={isOpen} title={path}
              onClick={() => setExpanded(current => new Map(current).set(path, !isOpen))}>
              <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
                <path d="M2 5a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v9H2Z" />
                {isOpen && <path d="M2 16l2-7h15l-2 7Z" fill="var(--aw-panel)" />}
              </svg>
              <strong>{name}</strong>
              <ProjectActivity sessions={group.sessions} waiting={hasApproval} />
              <span className="project-count">{group.sessions.length}</span>
            </button>
            {isOpen && path && <button className="project-docs-open" type="button" title="Project documents"
              aria-label={"Documents in " + path} onClick={() => setDocs(path)}>Docs</button>}
            <button type="button" className="project-pin" aria-pressed={pinned} title={pinned ? "Unpin project" : "Pin project"}
              aria-label={(pinned ? "Unpin " : "Pin ") + path} disabled={!path || saving} onClick={() => void pin(path, !pinned)}><PinIcon /></button>
            <button type="button" className="project-new" aria-label={"New session in " + path} title="New session here" disabled={!path}
              aria-expanded={adding === path} onClick={() => {
                if (filter !== "all") { setExpanded(current => new Map(current).set(path, true)); onNew(filter, path); }
                else setAdding(adding === path ? undefined : path);
              }}>+</button>
          </div>
          <div className="project-meta"><span title={path} dir="rtl"><bdi>{path}</bdi></span><SessionTimestamp value={group.lastUpdated} /></div>
          {adding === path && <div role="group" aria-label="Choose agent for new session" className="project-agents">
            {agents.map(a => <button type="button" className="secondary compact-button" key={a.id}
              disabled={!backends.some(b => b.id === a.id)} onClick={() => { setAdding(undefined); setExpanded(current => new Map(current).set(path, true)); onNew(a.id, path); }}>{a.name}</button>)}
          </div>}
          {isOpen && <div className="project-rows">
            {visible.map(s => {
              const selected = active === sessionKey(s);
              return <article className="project-session" key={sessionKey(s)} data-session-id={s.id} data-agent={s.backendId}
                draggable={canSplit} onDragStart={event => drag.start(event, s)} onDragEnd={drag.end}
                onContextMenu={event => onMenu(s, event, "sidebar")} aria-current={selected ? "page" : undefined}>
                <button type="button" className="project-open" title={[s.displayName, path, s.id].join("\n")} onClick={() => onOpen(s)}>
                  <SessionActivityIcon session={s} /><span className="project-title">{s.displayName}</span>
                  {s.customization?.pinned && <PinIcon />}
                  {s.backendId === "codex" && waiting?.has(s.id) && <span className="project-waiting" title="Awaiting approval">!</span>}
                  <small>{labels[s.backendId]}</small>
                </button>
                <SessionActionButton session={s} onMenu={onMenu} surface="sidebar" />
              </article>;
            })}
            {visible.length < group.sessions.length && <button type="button" className="secondary compact-button project-more"
              onClick={() => setLimits(current => new Map(current).set(path, limit + pageSize))}>
              Show more · {group.sessions.length - visible.length} remaining
            </button>}
          </div>}
        </section>;
      })}
    </div>
  </>;
}
