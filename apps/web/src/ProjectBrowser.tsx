import { type NativeCliSession, SEARCH_QUERY_LIMIT } from "@agent-workbench/protocol";
import { Badge, Button } from "@madronis/react";
import { ChevronDown, ChevronRight, Columns2, Folder, Plus, RefreshCw } from "lucide-react";
import type React from "react";
import { useMemo, useState } from "react";
import { groupSessionsByProject, projectSessionKey } from "./projects";
import { SessionTimestamp } from "./SessionTimestamp";
import { useSessionSearch } from "./useSessionSearch";
import "./projects.css";

const agents = ["claude", "codex", "hermes", "opencode"] as const;

export default function ProjectBrowser({
  sessions,
  loading,
  error,
  onOpen,
  onSplit,
  onNew,
  onRefresh,
}: {
  sessions: NativeCliSession[];
  loading: boolean;
  error?: string;
  onOpen: (session: NativeCliSession) => void;
  onSplit?: (session: NativeCliSession) => void;
  onNew?: (backendId: string, cwd: string) => void;
  onRefresh: () => void;
}): React.JSX.Element {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const sources = useMemo(
    () => sessions.filter((session) => filter === "all" || session.backendId === filter),
    [sessions, filter],
  );
  const results = useSessionSearch(sources, query);
  const groups = useMemo(() => groupSessionsByProject(results), [results]);
  return (
    <section aria-label="Projects" className="project-browser">
      <header className="project-browser-heading">
        <div>
          <h2>Projects</h2>
          <p>Sessions grouped by working directory across agents.</p>
        </div>
        <Button
          aria-label="Refresh projects"
          className="secondary compact-button"
          disabled={loading}
          onClick={onRefresh}
          size="sm"
          variant="secondary"
        >
          <RefreshCw
            aria-hidden="true"
            className={loading ? "animate-spin" : undefined}
            size={14}
          />
          Refresh
        </Button>
      </header>
      <div className="project-tools">
        <select
          aria-label="Project agent"
          onChange={(event) => setFilter(event.target.value)}
          value={filter}
        >
          <option value="all">All agents</option>
          {agents.map((agent) => (
            <option key={agent} value={agent}>
              {agent}
            </option>
          ))}
        </select>
        <input
          aria-label="Search projects and sessions"
          className="session-search"
          maxLength={SEARCH_QUERY_LIMIT}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search projects and sessions…"
          type="search"
          value={query}
        />
      </div>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <small aria-live="polite">
        {groups.length} {groups.length === 1 ? "project" : "projects"} · {results.length}{" "}
        {results.length === 1 ? "session" : "sessions"}
      </small>
      <div aria-busy={loading} className="project-list">
        {!groups.length ? (
          <p className="empty">
            {loading
              ? "Loading projects…"
              : query
                ? "No matching projects or sessions."
                : "No sessions for this selection."}
          </p>
        ) : null}
        {groups.map((group) => {
          const isOpen = expanded.has(group.path) || Boolean(query.trim());
          return (
            <section className="project-group" data-project-path={group.path} key={group.path}>
              <header>
                <Button
                  aria-expanded={isOpen}
                  aria-label={`${isOpen ? "Collapse" : "Expand"} project ${group.path}`}
                  className="project-toggle"
                  onClick={() =>
                    setExpanded((current) => {
                      const next = new Set(current);
                      if (next.has(group.path)) next.delete(group.path);
                      else next.add(group.path);
                      return next;
                    })
                  }
                  size="sm"
                  variant="ghost"
                >
                  {isOpen ? (
                    <ChevronDown aria-hidden="true" size={15} />
                  ) : (
                    <ChevronRight aria-hidden="true" size={15} />
                  )}
                  <Folder aria-hidden="true" size={16} />
                  <strong>{group.name}</strong>
                  <Badge tone="neutral">{group.sessions.length}</Badge>
                </Button>
                {onNew ? (
                  <Button
                    aria-label={`New session in ${group.path}`}
                    className="secondary compact-button"
                    onClick={() => onNew("codex", group.path)}
                    size="sm"
                    variant="secondary"
                  >
                    <Plus aria-hidden="true" size={14} />
                    New
                  </Button>
                ) : null}
              </header>
              <div className="project-meta">
                <span title={group.path}>{group.path}</span>
                <SessionTimestamp value={group.lastUpdated} />
              </div>
              {isOpen ? (
                <div className="project-rows">
                  {group.sessions.map((session) => (
                    <article className="project-session" key={projectSessionKey(session)}>
                      <div className="project-session-title">
                        <strong>{session.displayName}</strong>
                        <small>
                          {session.backendName}
                          {session.profile ? ` · ${session.profile}` : ""}
                        </small>
                      </div>
                      <div className="project-session-actions">
                        <Button
                          className="secondary compact-button"
                          onClick={() => onOpen(session)}
                          size="sm"
                          variant="secondary"
                        >
                          Open
                        </Button>
                        {onSplit ? (
                          <Button
                            aria-label={`Compare ${session.displayName}`}
                            className="secondary compact-button"
                            onClick={() => onSplit(session)}
                            size="sm"
                            variant="secondary"
                          >
                            <Columns2 aria-hidden="true" size={13} />
                            Compare
                          </Button>
                        ) : null}
                      </div>
                    </article>
                  ))}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </section>
  );
}
