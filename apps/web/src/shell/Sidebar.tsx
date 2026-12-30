import type { BackendStatus, NativeCliSession, SessionGraphState } from "@agent-workbench/protocol";
import { SEARCH_QUERY_LIMIT } from "@agent-workbench/protocol";
import { MadronisEmblem } from "@madronis/icons";
import { Badge } from "@madronis/react";
import { Command, Plus, RefreshCw } from "lucide-react";
import type React from "react";
import { AgentSelector } from "../components/AgentSelector";
import type { SessionMenuHandler } from "../SessionActions";
import { type SessionCardDetails, SessionCardDetailsButton } from "../SessionCardDetails";
import { SessionRow } from "../SessionRow";
import { SessionTagBadges } from "../SessionTags";
import type { WorkspaceView } from "../useWorkspaceNavigation";
import { ViewMenu } from "../ViewMenu";

// Icon paths follow the upstream Views dropdown shapes.
const settings = [
  "settings",
  "Settings",
  "M3 6h5m4 0h9 M8 4h4v4H8z M3 17h10m4 0h4 M13 15h4v4h-4z",
] as const;
const graph = [
  "graph",
  "Graph",
  "M5 7a2 2 0 1 0 0.001 0.001M19 17a2 2 0 1 0 0.001 0.001M7 7h10a4 4 0 0 1 0 8h-6",
] as const;
const board = ["board", "Board", "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"] as const;
const projects = [
  "projects",
  "Projects",
  "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
] as const;
const prs = [
  "prs",
  "Pull requests",
  "M6 4v9m0 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm0 0h5a4 4 0 0 1 4 4v1M18 8v6m0 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
] as const;
const sidebarViews = [settings, graph, board, projects, prs] as const;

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
  onSelectView: (view: WorkspaceView) => void;
  onSaveSession: (session: NativeCliSession, patch: { name?: string }) => Promise<void>;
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
  onSelectView,
  onSaveSession,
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
            <ViewMenu
              active={view === "session" ? undefined : view}
              groupLabel="Workspace views"
              label="Views"
              select={onSelectView}
              views={sidebarViews}
            />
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
              <SessionRow
                expanded={sidebarCards.isExpanded(session.id)}
                key={`${session.backendId}:${session.id}`}
                onMenu={onSessionMenu}
                onOpen={onOpenSession}
                onSave={onSaveSession}
                opening={openingId === session.id}
                selected={selected}
                session={session}
              >
                {session.backendId === "hermes" && session.profile ? (
                  <Badge className="min-w-0 shrink-0 px-1.5 py-0 text-[10px]" tone="accent">
                    {session.profile}
                  </Badge>
                ) : null}
                <SessionTagBadges
                  ids={organizationGraph.sessionTags[session.id]}
                  limit={2}
                  tags={organizationGraph.tags}
                />
              </SessionRow>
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
