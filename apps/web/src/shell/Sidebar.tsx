import type { BackendStatus, NativeCliSession, SessionGraphState } from "@agent-workbench/protocol";
import { SEARCH_QUERY_LIMIT } from "@agent-workbench/protocol";
import { MadronisEmblem } from "@madronis/icons";
import { Badge } from "@madronis/react";
import { Columns3, Command, FolderKanban, Network, Plus, RefreshCw, Settings } from "lucide-react";
import type React from "react";
import { AgentSelector } from "../components/AgentSelector";
import { PinIcon, SessionActionButton, type SessionMenuHandler } from "../SessionActions";
import { SessionActivityIcon } from "../SessionActivity";
import { type SessionCardDetails, SessionCardDetailsButton } from "../SessionCardDetails";
import { SessionTagBadges } from "../SessionTags";
import { SessionTimestamp } from "../SessionTimestamp";
import type { WorkspaceView } from "../useWorkspaceNavigation";

export interface SidebarProps {
  activitySlot?: React.ReactNode;
  backendId: string;
  backends: BackendStatus[];
  creating: boolean;
  loading: boolean;
  onChangeBackend: (backendId: string) => void;
  onNewSession: () => void;
  onOpenCommandPalette: () => void;
  onOpenSession: (session: NativeCliSession) => void;
  onRefreshSessions: () => void;
  onSelectBoard: () => void;
  onSelectGraph: () => void;
  onSelectProjects?: () => void;
  onSelectSettings: () => void;
  onSearchChange: (value: string) => void;
  onSessionMenu: SessionMenuHandler;
  openingId?: string;
  organizationGraph: SessionGraphState;
  search: string;
  sessionId?: string;
  sidebarCards: SessionCardDetails;
  themeSlot?: React.ReactNode;
  view: WorkspaceView;
  visibleSessions: NativeCliSession[];
}

export function Sidebar({
  activitySlot,
  backendId,
  backends,
  creating,
  loading,
  onChangeBackend,
  onNewSession,
  onOpenCommandPalette,
  onOpenSession,
  onRefreshSessions,
  onSearchChange,
  onSelectBoard,
  onSelectGraph,
  onSelectProjects = () => undefined,
  onSelectSettings,
  onSessionMenu,
  openingId,
  organizationGraph,
  search,
  sessionId,
  sidebarCards,
  themeSlot,
  view,
  visibleSessions,
}: SidebarProps): React.JSX.Element {
  return (
    <aside className="sidebar native-sidebar">
      <div className="brand">
        <span aria-hidden="true" className="brand-mark">
          <MadronisEmblem size={32} />
        </span>
        <div className="brand-copy">
          <div className="flex items-center justify-between gap-2">
            <h1>
              Agent <span>Workbench</span>
            </h1>
            <div className="flex items-center gap-1">
              {activitySlot}
              <button
                aria-label="Open command palette"
                className="secondary compact-button"
                onClick={onOpenCommandPalette}
                title="Command palette (Ctrl+K)"
                type="button"
              >
                <Command aria-hidden="true" size={13} />
              </button>
              {themeSlot}
            </div>
          </div>
          <nav aria-label="Workspace views" className="brand-actions">
            <button
              aria-pressed={view === "settings"}
              className="secondary compact-button"
              onClick={onSelectSettings}
              type="button"
            >
              <Settings aria-hidden="true" size={13} />
              <span>Settings</span>
            </button>
            <button
              aria-label="Graph"
              aria-pressed={view === "graph"}
              className="secondary compact-button"
              onClick={onSelectGraph}
              type="button"
            >
              <Network aria-hidden="true" size={13} />
              <span>Graph</span>
            </button>
            <button
              aria-label="Projects"
              aria-pressed={view === "projects"}
              className="secondary compact-button"
              onClick={onSelectProjects}
              type="button"
            >
              <FolderKanban aria-hidden="true" size={13} />
              <span>Projects</span>
            </button>
            <button
              aria-label="Board"
              aria-pressed={view === "board"}
              className="secondary compact-button"
              onClick={onSelectBoard}
              type="button"
            >
              <Columns3 aria-hidden="true" size={13} />
              <span>Board</span>
            </button>
          </nav>
        </div>
      </div>

      <section className="native-session-browser">
        <h2>Sessions</h2>
        <AgentSelector backends={backends} onChange={onChangeBackend} value={backendId} />
        <input
          aria-label="Search sessions"
          className="session-search"
          maxLength={SEARCH_QUERY_LIMIT}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="Search sessions…"
          title="Search names, folders, IDs and available message previews"
          type="search"
          value={search}
        />
        <div className="native-session-list-tools">
          <small>{loading ? "Loading sessions…" : `${visibleSessions.length} sessions`}</small>
          <SessionCardDetailsButton
            disabled={loading || !visibleSessions.length}
            expanded={
              visibleSessions.length > 0 &&
              visibleSessions.every((session) => sidebarCards.isExpanded(session.id))
            }
            onToggle={() =>
              sidebarCards.setAll(
                !visibleSessions.every((session) => sidebarCards.isExpanded(session.id)),
              )
            }
            surface="sidebar"
          />
          <button
            aria-label="Refresh sessions"
            className="secondary compact-button"
            disabled={loading}
            onClick={onRefreshSessions}
            type="button"
          >
            <RefreshCw
              aria-hidden="true"
              className={loading ? "animate-spin" : undefined}
              size={13}
            />
            <span>Refresh</span>
          </button>
          <button
            aria-label="New session"
            className="icon-button"
            disabled={creating || Boolean(openingId)}
            onClick={onNewSession}
            title="Choose a folder for a new session"
            type="button"
          >
            <Plus aria-hidden="true" size={15} />
          </button>
        </div>

        <div className="native-session-list">
          {visibleSessions.map((session) => {
            const selected = Boolean(
              sessionId && (session.id === sessionId || session.taskId === sessionId),
            );
            return (
              <article
                aria-current={selected ? "page" : undefined}
                className={`task-button native-session-row ${selected ? "selected" : ""} ${sidebarCards.isExpanded(session.id) ? "" : "is-collapsed"}`}
                data-session-id={session.id}
                key={`${session.backendId}:${session.id}`}
                onContextMenu={(event) => onSessionMenu(session, event, "sidebar")}
              >
                <button
                  aria-current={selected ? "page" : undefined}
                  className="native-session-row-open"
                  onClick={() => onOpenSession(session)}
                  title={`${session.displayName}\n${session.cwd}\n${session.id}`}
                  type="button"
                >
                  <span className="session-row-title">
                    <SessionActivityIcon session={session} />
                    <strong>{openingId === session.id ? "Opening…" : session.displayName}</strong>
                    {session.backendId === "hermes" && session.profile ? (
                      <Badge className="min-w-0 shrink-0 px-1.5 py-0 text-[10px]" tone="accent">
                        {session.profile}
                      </Badge>
                    ) : null}
                    {session.customization?.pinned ? (
                      <span aria-label="Pinned" className="session-pinned" role="img">
                        <PinIcon />
                      </span>
                    ) : null}
                  </span>
                  <small>{session.cwd}</small>
                  <SessionTagBadges
                    ids={organizationGraph.sessionTags[session.id]}
                    limit={2}
                    tags={organizationGraph.tags}
                  />
                  <span className="session-row-meta">
                    <SessionTimestamp value={session.lastUpdated} />
                    <code>{session.id.slice(0, 8)}</code>
                  </span>
                </button>
                <SessionActionButton onMenu={onSessionMenu} session={session} surface="sidebar" />
              </article>
            );
          })}
          {!loading && visibleSessions.length === 0 ? (
            <p className="empty">
              {search.trim()
                ? "No matching sessions."
                : "No saved sessions. Start a new one with +."}
            </p>
          ) : null}
        </div>
      </section>
    </aside>
  );
}
