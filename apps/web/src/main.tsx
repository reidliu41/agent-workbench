import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  AgentEvent,
  BackendStatus,
  BrainstormParticipant,
  BrainstormParticipantId,
  NativeCliBackendId,
  NativeCliSession,
  NativeCliSessionListResponse,
  RuntimeConfigResponse,
  ServerMessage,
  SystemDoctorResponse,
  Task,
  MoveSessionBoardRequest,
  SessionBoardState,
  SessionCustomization,
  DeleteNativeCliSessionResponse,
  DirectoryBrowserResponse,
} from "@agent-workbench/protocol";
import { SessionBoard } from "./SessionBoard";
import { AgentSelector, isVisibleAgent } from "./AgentSelector";
import { matchesSessionTags, SEARCH_QUERY_LIMIT } from "@agent-workbench/protocol";
import { useSessionSearch } from "./useSessionSearch";
import { SessionActivityProvider, SessionActivityIcon } from "./SessionActivity";
import { useSessionOrganization } from "./useSessionOrganization";
import { TagEditor } from "./TagEditor";
import { SessionTagBadges } from "./SessionTags";
import { SessionCardDetailsButton, useSessionCardDetails } from "./SessionCardDetails";
import { SessionTimestamp } from "./SessionTimestamp";
import { useWorkspaceNavigation, type WorkspaceView } from "./useWorkspaceNavigation";
import { NewSessionDialog } from "./NewSessionDialog";
import { HandoffCenter } from "./HandoffCenter";
import { PinIcon, SessionActionButton, SessionActionsMenu, type SessionMenuAnchor, type SessionMenuHandler } from "./SessionActions";
import "./styles.css";
import "./theme.css";
const NativeTerminalWorkspace = React.lazy(() => import("./NativeTerminalWorkspace"));
const SessionGraph = React.lazy(() => import("./SessionGraph"));

const token = getToken();
const brainstormParticipantOptions: Array<{ id: BrainstormParticipantId; label: string; role: string }> = [
  { id: "claude", label: "Claude Code", role: "architecture and product tradeoffs" },
  { id: "codex", label: "OpenAI Codex", role: "implementation risk and tests" },
  { id: "gemini", label: "Gemini CLI", role: "broad repo analysis and alternatives" },
  { id: "qwen", label: "Qwen Code", role: "second-opinion engineering review" },
  { id: "copilot", label: "GitHub Copilot CLI", role: "GitHub workflow and delivery ergonomics" },
];

function getToken(): string {
  const url = new URL(window.location.href);
  const fromUrl = url.searchParams.get("token");
  if (fromUrl) {
    window.localStorage.setItem("agent-workbench-token", fromUrl);
    return fromUrl;
  }
  return window.localStorage.getItem("agent-workbench-token") ?? "dev-token";
}

function sessionPageUrl(session: NativeCliSession): string {
  const url = new URL(window.location.pathname, window.location.origin);
  url.searchParams.set("token", token);
  url.searchParams.set("backend", session.backendId);
  url.searchParams.set("session", session.id);
  return url.href;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(`${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`, {
      ...init,
      headers,
    });
  } catch (error) {
    throw new Error(networkErrorMessage(error));
  }

  if (!response.ok) {
    const text = await response.text();
    throw new Error(errorMessageFromResponse(text, response.statusText));
  }

  if (response.status === 204) {
    return undefined as T;
  }
  return response.json() as Promise<T>;
}

function networkErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return [
    "Cannot reach the Agent Workbench server.",
    "",
    "The web page is loaded, but the API request failed before the server responded. If you are using SSH port forwarding, this usually means the Workbench process stopped or the forwarded port is pointing at the wrong host/port.",
    "",
    "Restart with `npm run serve -- --host 0.0.0.0 --port 3031`, then reload this page.",
    message ? `Browser error: ${message}` : undefined,
  ].filter(Boolean).join("\n");
}

function errorMessageFromResponse(text: string, fallback: string): string {
  if (!text.trim()) {
    return fallback;
  }

  try {
    const payload = JSON.parse(text) as { error?: unknown; hint?: unknown; message?: unknown };
    if (typeof payload.message === "string" && payload.message.trim()) {
      return typeof payload.hint === "string" && payload.hint.trim()
        ? `${payload.message}\n\n${payload.hint}`
        : payload.message;
    }
    if (typeof payload.error === "string" && payload.error.trim()) {
      return payload.error;
    }
  } catch {
    return text;
  }

  return text;
}

const loadSessionBoard = (backendId: string) => api<SessionBoardState>(`/api/session-board?backendId=${encodeURIComponent(backendId)}`);
const moveSessionBoard = (move: MoveSessionBoardRequest) => api<SessionBoardState>("/api/session-board", { method: "PATCH", body: JSON.stringify(move) });
const browseSessionDirectories = (path?: string, signal?: AbortSignal) => api<DirectoryBrowserResponse>(`/api/filesystem/directories${path ? `?path=${encodeURIComponent(path)}` : ""}`, { signal });

function App(): React.JSX.Element {
  const navigation = useWorkspaceNavigation();
  const { backendId, view, sessionId, tags: selectedTags } = navigation.route;
  const organization = useSessionOrganization(backendId, token);
  const sidebarCards = useSessionCardDetails("sidebar", backendId);
  const boardCards = useSessionCardDetails("board", backendId);
  const [tagEditor, setTagEditor] = useState<{ session?: NativeCliSession }>();
  const [backends, setBackends] = useState<BackendStatus[]>([]);
  const [sessions, setSessions] = useState<NativeCliSession[]>([]);
  const [sessionMenu, setSessionMenu] = useState<(SessionMenuAnchor & { backendId: string; sessionId: string })>();
  const [selectedTask, setSelectedTask] = useState<Task>();
  const { search } = navigation.ui;
  const setSearch = navigation.setSearch;
  const sessionSearch = useSessionSearch(sessions, search);
  const [loading, setLoading] = useState(false);
  const [catalogBackendId, setCatalogBackendId] = useState<string>();
  const catalogLoaded = catalogBackendId === backendId;
  const [openingId, setOpeningId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [creationWarning, setCreationWarning] = useState<{ backendId: string; sessionId: string; message: string }>();
  const [error, setError] = useState<string>();
  const [folderDialog, setFolderDialog] = useState(false);
  const returnView = navigation.route.returnView;
  const viewBeforeBoard = useRef<"session" | "settings" | "graph">(returnView === "settings" || returnView === "graph" ? returnView : "session");
  const viewBeforeGraph = useRef<"session" | "settings" | "board">(returnView === "settings" || returnView === "board" ? returnView : "session");
  const [graphSessionToAdd, setGraphSessionToAdd] = useState<string>();
  const [runtimeConfig, setRuntimeConfig] = useState<RuntimeConfigResponse>();
  const [doctor, setDoctor] = useState<SystemDoctorResponse>();
  const [doctorRunning, setDoctorRunning] = useState(false);
  const [brainstormEvents, setBrainstormEvents] = useState<AgentEvent[]>([]);
  const [brainstormParticipants, setBrainstormParticipants] = useState<BrainstormParticipantId[]>([]);
  const [brainstormNotes, setBrainstormNotes] = useState(false);
  const brainstormListRef = useRef<HTMLDivElement>(null);
  const selectionVersion = useRef(0);
  const listVersion = useRef(0);
  const openingRef = useRef<string | undefined>(undefined);
  const attemptedRestore = useRef<string | undefined>(undefined);
  const selectedTaskRef = useRef<Task | undefined>(selectedTask);
  selectedTaskRef.current = selectedTask;

  function setView(next: WorkspaceView): void {
    navigation.navigate({ view: next, returnView: (next === "board" || next === "graph") && view !== "session" ? view : undefined });
  }
  function setSelectedTags(next: string[] | ((current: string[]) => string[])): void {
    navigation.navigate({ tags: typeof next === "function" ? next(navigation.getRoute().tags) : next }, { replace: true });
  }

  useEffect(() => {
    void api<BackendStatus[]>("/api/backends").then(setBackends).catch((failure: unknown) => setError(String(failure)));
  }, []);
  useEffect(() => {
    const pop = () => { setSessionMenu(undefined); setTagEditor(undefined); setFolderDialog(false); setGraphSessionToAdd(undefined); };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  useEffect(() => { setError(undefined); }, [navigation.entryId]);
  useEffect(() => {
    if (organization.loaded && selectedTags.some((id) => !organization.graph.tags.some((tag) => tag.id === id))) setSelectedTags((current) => current.filter((id) => organization.graph.tags.some((tag) => tag.id === id)));
  }, [organization.loaded, organization.graph.tags, selectedTags]);

  useEffect(() => {
    if (view === "board") viewBeforeBoard.current = returnView === "settings" || returnView === "graph" ? returnView : "session";
    if (view === "graph") viewBeforeGraph.current = returnView === "settings" || returnView === "board" ? returnView : "session";
    if (view === "settings") void refreshSettings();
  }, [view, returnView]);

  useEffect(() => {
    // Browser Back/Forward and reloads restore a session only in its visible view.
    if (view !== "session") { attemptedRestore.current = undefined; return; }
    if (!sessionId || !catalogLoaded) return;
    const key = `${backendId}:${sessionId}`;
    if (openingRef.current === key || attemptedRestore.current === key) return;
    const task = selectedTaskRef.current;
    if (task?.backendId === backendId && (task.agentSessionId === sessionId || task.id === sessionId)) return;
    attemptedRestore.current = key;
    const session = sessions.find((item) => item.id === sessionId || item.taskId === sessionId);
    if (!session) { navigation.navigate({ sessionId: undefined }, { replace: true }); return; }
    void openSession(session, true);
  }, [view, sessionId, sessions, catalogLoaded, backendId]);

  useEffect(() => {
    selectionVersion.current++;
    openingRef.current = undefined; attemptedRestore.current = undefined;
    setSelectedTask(undefined); setOpeningId(undefined); setError(undefined);
    setSessions([]); setCatalogBackendId(undefined);
    setSessionMenu(undefined); setGraphSessionToAdd(undefined); setTagEditor(undefined); setFolderDialog(false);
    window.localStorage.setItem("agent-workbench-native-backend", backendId);
    void refreshSessions();
    const timer = window.setInterval(() => void refreshSessions(false, true), 10_000);
    const onFocus = () => { void refreshSessions(false, true); };
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      listVersion.current += 1;
    };
  }, [backendId]);

  useEffect(() => {
    if (selectedTask?.backendId !== "brainstorm-mix") return;
    let disposed = false;
    setBrainstormEvents([]);
    setBrainstormNotes(false);
    setBrainstormParticipants(selectedTask.brainstorm?.participants.filter((participant) => participant.enabled).map((participant) => participant.id) ?? []);
    void api<AgentEvent[]>(`/api/tasks/${selectedTask.id}/events`).then((events) => { if (!disposed) setBrainstormEvents(events); });
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`);
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as ServerMessage;
      if (message.type === "event" && message.event?.taskId === selectedTask.id) setBrainstormEvents((current) => [...current, message.event!]);
      if (message.type === "task.updated" && message.task?.id === selectedTask.id) updateSelectedTask(message.task);
    });
    return () => { disposed = true; socket.close(); };
  }, [selectedTask?.id]);

  async function refreshSessions(force = false, quiet = false): Promise<void> {
    const version = ++listVersion.current;
    if (!quiet) setLoading(true);
    try {
      const result = await api<NativeCliSessionListResponse>(`/api/native-sessions?backendId=${encodeURIComponent(backendId)}${force ? "&refresh=1" : ""}`);
      if (version !== listVersion.current) return;
      setSessions(result.sessions);
      setCatalogBackendId(backendId);
    } catch (failure) {
      if (version === listVersion.current && !quiet) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (version === listVersion.current) setLoading(false);
    }
  }

  function changeBackend(value: string): void {
    navigation.navigate({ backendId: value, sessionId: undefined, stackId: undefined, tags: [], view: view === "settings" ? "session" : view, returnView: undefined });
  }

  async function openSession(session: NativeCliSession, restoring = false): Promise<void> {
    if (!restoring) navigation.navigate({ backendId: session.backendId, view: "session", sessionId: session.id, returnView: undefined });
    const task = selectedTaskRef.current;
    if (task?.backendId === session.backendId && (task.agentSessionId === session.id || task.id === session.taskId)) return;
    const key = `${session.backendId}:${session.id}`;
    if (openingRef.current === key) return;
    openingRef.current = key; attemptedRestore.current = key;
    const version = ++selectionVersion.current;
    setSelectedTask(undefined);
    setOpeningId(session.id);
    setError(undefined);
    try {
      const task = await api<Task>("/api/native-sessions/open", {
        method: "POST",
        body: JSON.stringify(["codex", "claude", "opencode"].includes(session.backendId)
          ? { backendId: session.backendId, sessionId: session.id }
          : { backendId: session.backendId, taskId: session.taskId }),
      });
      const current = navigation.getRoute();
      if (version !== selectionVersion.current || current.view !== "session" || current.backendId !== session.backendId || current.sessionId !== session.id && current.sessionId !== session.taskId) return;
      setSelectedTask(task);
      navigation.navigate({ sessionId: session.id }, { replace: true });
    } catch (failure) {
      const current = navigation.getRoute();
      if (version === selectionVersion.current && current.view === "session" && (current.sessionId === session.id || current.sessionId === session.taskId)) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (version === selectionVersion.current) { openingRef.current = undefined; setOpeningId(undefined); }
    }
  }

  async function createSession(cwd: string, name?: string): Promise<void> {
    if (creatingRef.current) return;
    creatingRef.current = true;
    const version = ++selectionVersion.current;
    const sourceEntry = navigation.getEntryId();
    setCreating(true);
    setError(undefined);
    try {
      const task = await api<Task>("/api/native-sessions/open", {
        method: "POST", body: JSON.stringify({ backendId, cwd }),
      });
      let customization: SessionCustomization | undefined;
      let nameError: string | undefined;
      if (name) {
        try {
          customization = await api<SessionCustomization>("/api/native-sessions/customization", {
            method: "PATCH", body: JSON.stringify({ backendId: task.backendId, sessionId: task.agentSessionId ?? task.id, name }),
          });
          listVersion.current++;
        } catch (failure) {
          nameError = `Session created, but its name could not be saved. Use Rename to try again. ${failure instanceof Error ? failure.message : String(failure)}`;
        }
      }
      if (version !== selectionVersion.current || navigation.getEntryId() !== sourceEntry) return;
      setFolderDialog(false);
      setSelectedTask(task);
      setCreationWarning(nameError ? { backendId: task.backendId, sessionId: task.agentSessionId ?? task.id, message: nameError } : undefined);
      navigation.navigate({ backendId: task.backendId, view: "session", sessionId: task.agentSessionId ?? task.id, returnView: undefined });
      setSessions((current) => [{
        backendId: backendId as NativeCliBackendId,
        backendName: backends.find((backend) => backend.id === backendId)?.name ?? "Codex CLI",
        id: task.agentSessionId ?? task.id,
        taskId: task.id,
        cwd: task.worktreePath ?? cwd,
        displayName: customization?.name || task.title,
        originalDisplayName: task.title,
        customization,
        firstUserMessage: "",
        startTime: task.createdAt,
        lastUpdated: task.updatedAt,
        messageCount: 0,
      }, ...current.filter((session) => session.id !== task.agentSessionId && session.taskId !== task.id)]);
      void refreshSessions(true, true);
    } finally { creatingRef.current = false; setCreating(false); }
  }

  function updateSelectedTask(task: Task): void {
    setSelectedTask((current) => current?.id === task.id ? task : current);
  }

  async function saveNotes(notes: string): Promise<Task> {
    const task = selectedTaskRef.current;
    if (!task) throw new Error("Select a session first.");
    const updated = await api<Task>(`/api/sessions/${task.id}`, { method: "PATCH", body: JSON.stringify({ notes }) });
    updateSelectedTask(updated);
    return updated;
  }

  async function refreshSettings(): Promise<void> {
    setDoctorRunning(true);
    try {
      const [config, checks] = await Promise.all([
        api<RuntimeConfigResponse>("/api/runtime/config"), api<SystemDoctorResponse>("/api/system/doctor"),
      ]);
      setRuntimeConfig(config); setDoctor(checks);
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setDoctorRunning(false); }
  }

  const showSessionMenu: SessionMenuHandler = (session, event, surface) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const context = event.type === "contextmenu";
    setSessionMenu({ backendId: session.backendId, sessionId: session.id, trigger: event.currentTarget,
      x: context ? event.clientX : rect.right, y: context ? event.clientY : rect.bottom + 5, alignEnd: !context, surface });
  };

  async function saveSessionCustomization(session: NativeCliSession, patch: SessionCustomization): Promise<void> {
    const customization = await api<SessionCustomization>("/api/native-sessions/customization", {
      method: "PATCH", body: JSON.stringify({ backendId: session.backendId, sessionId: session.id, ...patch }),
    });
    // Invalidate older catalog requests so they cannot overwrite a just-saved preference.
    listVersion.current++;
    setLoading(false);
    if (patch.name !== undefined) setCreationWarning((current) => current?.backendId === session.backendId && current.sessionId === session.id ? undefined : current);
    setSessions((current) => current.map((item) => item.backendId === session.backendId && item.id === session.id
      ? { ...item, customization, originalDisplayName: item.originalDisplayName ?? item.displayName, displayName: customization.name || item.originalDisplayName || item.displayName }
      : item));
  }

  async function deleteNativeSession(session: NativeCliSession): Promise<void> {
    const version = selectionVersion.current;
    const result = await api<DeleteNativeCliSessionResponse>(`/api/native-sessions/${session.backendId}/${encodeURIComponent(session.id)}`, {
      method: "DELETE", body: JSON.stringify({ confirmedSessionId: session.id }),
    });
    const ids = new Set(result.deletedSessionIds);
    listVersion.current++;
    setLoading(false);
    setSessions((current) => current.filter((item) => item.backendId !== session.backendId || !ids.has(item.id)));
    const selected = selectedTaskRef.current;
    if (selected?.backendId === session.backendId && (ids.has(selected.agentSessionId ?? "") || result.deletedTaskIds.includes(selected.id))
      || version === selectionVersion.current && openingId && ids.has(openingId)) {
      selectionVersion.current++;
      setSelectedTask(undefined);
      selectedTaskRef.current = undefined;
      setOpeningId(undefined);
    }
    const current = navigation.getRoute();
    if (current.backendId === session.backendId && current.sessionId && (ids.has(current.sessionId) || result.deletedTaskIds.includes(current.sessionId))) navigation.navigate({ sessionId: undefined }, { replace: true });
    setError(result.warning);
    void organization.refresh();
  }

  const visibleSessions = [...sessionSearch].sort((left, right) => Number(Boolean(right.customization?.pinned)) - Number(Boolean(left.customization?.pinned)));
  const boardSessions = visibleSessions.filter((session) => matchesSessionTags(session.id, organization.graph.sessionTags, selectedTags));
  const menuSession = sessionMenu ? sessions.find((session) => session.backendId === sessionMenu.backendId && session.id === sessionMenu.sessionId) : undefined;
  const selectedSession = selectedTask ? sessions.find((session) => session.id === selectedTask.agentSessionId || session.taskId === selectedTask.id) : undefined;
  const taskMatchesRoute = Boolean(sessionId && selectedTask?.backendId === backendId && (selectedTask.agentSessionId === sessionId || selectedTask.id === sessionId));
  const activeTask = view !== "session" || taskMatchesRoute ? selectedTask : undefined;
  const restoringSession = Boolean(view === "session" && sessionId && !taskMatchesRoute && !error);
  const notes = <SessionNotesPanel key={selectedTask?.id} onSave={saveNotes} task={selectedTask} />;
  const routeSession = catalogLoaded && sessionId ? sessions.find((session) => session.id === sessionId || session.taskId === sessionId) : undefined;
  const tabTitle = view === "session"
    ? routeSession?.displayName ?? (taskMatchesRoute ? selectedTask?.title : undefined)
    : { settings: "Settings", graph: "Graph", board: "Board" }[view];

  useEffect(() => {
    document.title = tabTitle?.trim() ? `${tabTitle.trim()} · Agent Workbench` : "Agent Workbench";
  }, [tabTitle]);

  return (
    <SessionActivityProvider backendId={backendId} token={token}>
    <main className="app-shell native-shell">
      <aside className="sidebar native-sidebar">
        <div className="brand">
          <span className="brand-mark">AW</span>
          <div className="brand-copy">
            <h1>Agent <span>Workbench</span></h1>
            <nav aria-label="Workspace views" className="brand-actions">
              <button aria-pressed={view === "settings"} className="secondary compact-button" onClick={() => setView(view === "settings" ? "session" : "settings")} type="button">Settings</button>
              <button aria-label="Graph" aria-pressed={view === "graph"} className="secondary compact-button" onClick={() => {
                if (view === "graph") setView(viewBeforeGraph.current);
                else { viewBeforeGraph.current = view; setView("graph"); }
              }} type="button">Graph</button>
              <button aria-label="Board" aria-pressed={view === "board"} className="secondary compact-button" onClick={() => {
                if (view === "board") setView(viewBeforeBoard.current);
                else { viewBeforeBoard.current = view; setView("board"); }
              }} type="button">Board</button>
            </nav>
          </div>
        </div>
        <section className="native-session-browser">
          <h2>Sessions</h2>
          <AgentSelector backends={backends} onChange={changeBackend} value={backendId} />
          <input aria-label="Search sessions" className="session-search" maxLength={SEARCH_QUERY_LIMIT} onChange={(event) => setSearch(event.target.value)} placeholder="Search sessions…" title="Search names, folders, IDs and available message previews" type="search" value={search} />
          <div className="native-session-list-tools">
            <small>{loading ? "Loading sessions…" : `${visibleSessions.length} sessions`}</small>
            <SessionCardDetailsButton surface="sidebar" expanded={visibleSessions.length > 0 && visibleSessions.every((session) => sidebarCards.isExpanded(session.id))}
              disabled={loading || !visibleSessions.length} onToggle={() => sidebarCards.setAll(!visibleSessions.every((session) => sidebarCards.isExpanded(session.id)))} />
            <button aria-label="Refresh sessions" className="secondary icon-button session-refresh-button" disabled={loading} onClick={() => { setError(undefined); void refreshSessions(true); }} title="Refresh" type="button">
              <svg aria-hidden="true" fill="none" viewBox="0 0 20 20"><path d="M16.5 9a6.5 6.5 0 1 0-1.8 5.5M16.5 4.5V9H12" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" /></svg>
            </button>
            <button aria-label="New session" className="icon-button" disabled={creating || Boolean(openingId)} onClick={() => setFolderDialog(true)} title="Choose a folder for a new session" type="button">+</button>
          </div>
          <div className="native-session-list">
            {visibleSessions.map((session) => {
              const selected = Boolean(sessionId && (session.id === sessionId || session.taskId === sessionId));
              return (
                <article aria-current={selected ? "page" : undefined} className={`task-button native-session-row ${selected ? "selected" : ""} ${sidebarCards.isExpanded(session.id) ? "" : "is-collapsed"}`} data-session-id={session.id} key={`${session.backendId}:${session.id}`}
                  onClick={() => void openSession(session)} onContextMenu={(event) => showSessionMenu(session, event, "sidebar")}>
                  <button aria-current={selected ? "page" : undefined} className="native-session-row-open" title={`${session.displayName}\n${session.cwd}\n${session.id}`} type="button">
                    <span className="session-row-title"><SessionActivityIcon session={session} /><strong>{openingId === session.id ? "Opening…" : session.displayName}</strong>{session.customization?.pinned ? <span aria-label="Pinned" className="session-pinned"><PinIcon /></span> : null}</span>
                    <small>{session.cwd}</small>
                    <SessionTagBadges ids={organization.graph.sessionTags[session.id]} limit={2} tags={organization.graph.tags} />
                    <span className="session-row-meta"><SessionTimestamp value={session.lastUpdated} /><code>{session.id.slice(0, 8)}</code></span>
                  </button>
                  <SessionActionButton onMenu={showSessionMenu} session={session} surface="sidebar" />
                </article>
              );
            })}
            {!loading && visibleSessions.length === 0 ? <p className="empty">{search.trim() ? "No matching sessions." : "No saved sessions. Start a new one with +."}</p> : null}
          </div>
        </section>
      </aside>
      <section className="native-main-panel">
        {error ? <div className="error" role="alert">{error}</div> : null}
        {view === "session" && creationWarning?.backendId === backendId && creationWarning.sessionId === sessionId ? <div className="error" role="alert">{creationWarning.message}</div> : null}
        {view === "settings" ? (
          <SettingsWorkspace backends={backends} config={runtimeConfig} doctor={doctor} doctorRunning={doctorRunning} onRefresh={() => void refreshSettings()} />
        ) : null}
        {view === "board" ? <SessionBoard backendId={backendId} backendName={backends.find((backend) => backend.id === backendId)?.name ?? backendId}
          key={backendId} loading={loading || !catalogLoaded} onLoad={loadSessionBoard} onMove={moveSessionBoard} onOpen={(session) => void openSession(session)} onSessionMenu={showSessionMenu} sessions={boardSessions} cardDetails={boardCards}
          viewport={navigation.ui.boards[backendId]} restoreKey={navigation.entryId} onViewportChange={(viewport) => navigation.saveBoardViewport(backendId, viewport)}
          tags={organization.graph.tags} sessionTags={organization.graph.sessionTags} selectedTags={selectedTags} tagsLoaded={organization.loaded} onTagsChange={setSelectedTags} onManageTags={() => { organization.clearError(); setTagEditor({}); }}
          stacks={organization.graph.stacks} onViewStack={(id) => navigation.navigate({ stackId: id, view: "graph", returnView: "board" })} /> : null}
        {view === "graph" ? <React.Suspense fallback={<p className="empty">Loading Graph…</p>}><SessionGraph addSessionId={graphSessionToAdd} backendId={backendId}
          backendName={backends.find((backend) => backend.id === backendId)?.name ?? backendId} key={backendId} onIntentHandled={() => setGraphSessionToAdd(undefined)}
          onOpen={(session) => void openSession(session)} onSessionMenu={showSessionMenu} sessions={sessions} token={token} organization={organization} selectedTags={selectedTags} onTagsChange={setSelectedTags} onManageTags={() => { organization.clearError(); setTagEditor({}); }}
          stackId={navigation.route.stackId} onStackChange={(stackId, replace = false) => { if (navigation.getRoute().view === "graph") navigation.navigate({ stackId }, { replace }); }} /></React.Suspense> : null}
        <div className="native-session-view" hidden={view !== "session"}>
        {activeTask?.backendId === "brainstorm-mix" ? (
          <div className="native-terminal-workspace">
            <section className="native-session-output">
              <header className="native-session-heading"><h2>{selectedSession?.displayName ?? activeTask.title}</h2></header>
              <nav className="session-tabs"><button className={!brainstormNotes ? "selected" : ""} onClick={() => setBrainstormNotes(false)} type="button">Discussion</button><button className={brainstormNotes ? "selected" : ""} onClick={() => setBrainstormNotes(true)} type="button">Notes</button></nav>
              {brainstormNotes ? notes : <BrainstormPanel events={brainstormEvents} onSelectedParticipantsChange={setBrainstormParticipants}
                onSend={async (prompt, participants) => {
                  const updated = await api<Task>(`/api/sessions/${activeTask.id}/messages`, { method: "POST", body: JSON.stringify({ prompt, brainstormParticipants: participants }) });
                  updateSelectedTask(updated); return updated;
                }} panelRef={brainstormListRef} selectedParticipantIds={brainstormParticipants} task={activeTask} />}
            </section>
            <aside className="native-session-input"><BrainstormInspector events={brainstormEvents} selectedParticipantIds={brainstormParticipants} task={activeTask} /></aside>
          </div>
        ) : activeTask ? (
          <React.Suspense fallback={<p className="empty">Opening terminal…</p>}>
            <NativeTerminalWorkspace key={activeTask.id} onSaveSummary={saveNotes} onTaskUpdated={updateSelectedTask}
              task={selectedSession ? { ...activeTask, title: selectedSession.displayName, worktreePath: selectedSession.cwd } : activeTask} token={token} />
          </React.Suspense>
        ) : (
          <section className="native-session-empty">
            <h2>{openingId ? "Opening session…" : restoringSession ? "Restoring session…" : "Choose a session"}</h2>
            {openingId || restoringSession ? <p>Reconnecting to the selected session.</p> : <>
              <p>Select a saved session on the left to resume it, or start a new one.</p>
              <button disabled={creating} onClick={() => setFolderDialog(true)} type="button">New session</button>
              <small>Choose a working directory before starting.</small>
            </>}
          </section>
        )}
        </div>
      </section>
      {sessionMenu && menuSession ? <SessionActionsMenu anchor={sessionMenu} key={`${sessionMenu.backendId}:${sessionMenu.sessionId}:${sessionMenu.surface ?? "graph"}`} newTabUrl={sessionPageUrl(menuSession)}
        detailsExpanded={sessionMenu.surface ? (sessionMenu.surface === "sidebar" ? sidebarCards : boardCards).isExpanded(menuSession.id) : undefined}
        onToggleDetails={sessionMenu.surface ? () => (sessionMenu.surface === "sidebar" ? sidebarCards : boardCards).toggle(menuSession.id) : undefined}
        onClose={() => setSessionMenu(undefined)} onDelete={deleteNativeSession} onSave={saveSessionCustomization} onAddToStack={(session) => {
          if (view !== "graph") viewBeforeGraph.current = view;
          setGraphSessionToAdd(session.id); setView("graph"); setSessionMenu(undefined);
        }} onEditTags={(session) => { setSessionMenu(undefined); organization.clearError(); setTagEditor({ session }); }} session={menuSession} /> : null}
      {tagEditor ? <TagEditor key={tagEditor.session?.id ?? "library"} onClose={() => { setTagEditor(undefined); organization.clearError(); }} organization={organization} session={tagEditor.session} /> : null}
      {folderDialog ? <NewSessionDialog backendName={backends.find((backend) => backend.id === backendId)?.name ?? backendId} creating={creating}
        onBrowse={browseSessionDirectories} onClose={() => setFolderDialog(false)} onCreate={createSession} /> : null}
      <HandoffCenter backendId={backendId} token={token} />
    </main>
    </SessionActivityProvider>
  );
}


function SettingsWorkspace({
  backends,
  config,
  doctor,
  doctorRunning,
  onRefresh,
}: {
  backends: BackendStatus[];
  config?: RuntimeConfigResponse;
  doctor?: SystemDoctorResponse;
  doctorRunning: boolean;
  onRefresh: () => void;
}): React.JSX.Element {
  const visibleBackends = backends.filter((backend) => isVisibleAgent(backend.id));
  const commands = config?.backendCommands.filter((backend) => isVisibleAgent(backend.id)) ?? [];
  const hiddenCommands = new Set(config?.backendCommands.filter((backend) => !isVisibleAgent(backend.id)).map((backend) => backend.command));
  // Preserve prerequisite checks and commands shared with a visible agent.
  for (const name of ["node", "git", ...commands.map((backend) => backend.command)]) hiddenCommands.delete(name);
  const hiddenBackends = backends.filter((backend) => !isVisibleAgent(backend.id));
  const visibleDoctor = doctor ? { ...doctor,
    checks: doctor.checks.filter((check) => !hiddenCommands.has(check.name)),
    warnings: doctor.warnings.filter((warning) => !hiddenBackends.some((backend) => warning.startsWith(`${backend.name} `))),
  } : undefined;
  return (
    <div className="settings-workspace">
      <section className="settings-main">
        <header>
          <div>
            <h2>Settings</h2>
            <p>Read-only runtime configuration for this local Workbench process.</p>
          </div>
          <button className="secondary compact-button" disabled={doctorRunning} onClick={onRefresh} type="button">
            {doctorRunning ? "Refreshing" : "Refresh"}
          </button>
        </header>

        {config ? (
          <div className="settings-grid">
            <SettingCard label="Server" value={`${config.host}:${config.port}`} detail={config.security.allInterfaces ? "Listening on all interfaces" : "Loopback/local bind"} />
            <SettingCard label="Token" value={config.security.tokenSource} detail={config.security.tokenSource === "environment" ? "AGENT_WORKBENCH_TOKEN" : "Generated for this server process"} />
            <SettingCard label="Storage" value={config.storage.type} detail={config.storage.path} />
            <SettingCard label="Worktrees" value="Root" detail={config.worktrees.root} />
            {commands.some((backend) => backend.command === config.terminal.command) ? <SettingCard label="Terminal" value={config.terminal.command} detail="AGENT_WORKBENCH_TERMINAL_COMMAND" /> : null}
          </div>
        ) : (
          <p className="empty">Refresh to load runtime configuration.</p>
        )}

        {config ? (
          <section className="settings-section">
            <h3>Backend Commands</h3>
            <div className="settings-list">
              {commands.map((backend) => (
                <div key={backend.id}>
                  <strong>{backend.label}</strong>
                  <code>{backend.command}</code>
                  <small>{backend.envVar ?? "default"}</small>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </section>

      <aside className="settings-side">
        <h2>Backend Health</h2>
        <BackendHealthPanel backends={visibleBackends} />
        <h2>Runtime Health</h2>
        {visibleDoctor ? <SystemDoctorPanel doctor={visibleDoctor} /> : <p className="empty">Refresh to run doctor and verify prerequisites.</p>}
      </aside>
    </div>
  );
}

function BackendHealthPanel({ backends }: { backends: BackendStatus[] }): React.JSX.Element {
  if (backends.length === 0) {
    return <p className="empty">No backend configured.</p>;
  }

  return (
    <div className="backend-health-list">
      {backends.map((backend) => (
        <div className="backend-health-item" key={backend.id} title={backend.details}>
          <span className={backend.available ? "dot ok" : "dot missing"} />
          <div>
            <strong>{backend.name}</strong>
            <small>{backend.available ? "Connected" : backend.details ?? "Unavailable"}</small>
          </div>
        </div>
      ))}
    </div>
  );
}

function SettingCard({ detail, label, value }: { detail: string; label: string; value: string }): React.JSX.Element {
  return (
    <div className="setting-card">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

function SystemDoctorPanel({ doctor }: { doctor: SystemDoctorResponse }): React.JSX.Element {
  return (
    <div className="system-doctor">
      <div className="doctor-checks">
        {doctor.checks.map((check) => (
          <div className={`doctor-check ${check.ok ? "ok" : "missing"}`} key={check.name}>
            <span>{check.ok ? "OK" : "Missing"}</span>
            <strong>{check.name}</strong>
            <small>{check.output || check.details || "No output"}</small>
          </div>
        ))}
      </div>
      <div className="doctor-storage">
        <strong>Storage</strong>
        <small>{doctor.storage.path}</small>
        <span>{doctor.storage.exists ? "primary ok" : "primary missing"} · {doctor.storage.backupExists ? "backup ok" : "backup missing"}</span>
        {doctor.storage.lastRecovery ? <span>recovered from {doctor.storage.lastRecovery.source} at {doctor.storage.lastRecovery.at}</span> : null}
      </div>
      <div className="doctor-bind">
        <strong>Server</strong>
        <small>{doctor.host}:{doctor.port}</small>
      </div>
      {doctor.warnings.length > 0 ? (
        <div className="doctor-warnings">
          {doctor.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : (
        <p className="empty">No runtime warnings.</p>
      )}
    </div>
  );
}

function compactOneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 180);
}

function BrainstormPanel({
  events,
  onSend,
  onSelectedParticipantsChange,
  panelRef,
  selectedParticipantIds,
  task,
}: {
  events: AgentEvent[];
  onSend: (message: string, participants: BrainstormParticipantId[]) => Promise<Task>;
  onSelectedParticipantsChange: (participants: BrainstormParticipantId[]) => void;
  panelRef: React.RefObject<HTMLDivElement | null>;
  selectedParticipantIds: BrainstormParticipantId[];
  task: Task;
}): React.JSX.Element {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const participants = task.brainstorm?.participants ?? [];
  const brainstormEvents = events.filter((event) =>
    event.type === "user.message" ||
    event.type === "brainstorm.round.started" ||
    event.type === "brainstorm.agent.started" ||
    event.type === "brainstorm.agent.response" ||
    event.type === "brainstorm.round.finished" ||
    (event.type === "turn.finished" && event.status === "failed"),
  );
  const visibleEvents = visibleBrainstormEvents(brainstormEvents);
  const selectedSet = new Set(selectedParticipantIds);
  const mentionIds = mentionedBrainstormParticipants(draft, selectedParticipantIds);
  const effectiveParticipantIds = mentionIds.length > 0 ? mentionIds : selectedParticipantIds;

  useEffect(() => {
    setDraft("");
    setError(undefined);
  }, [task.id]);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const message = draft.trim();
    if (!message || sending || effectiveParticipantIds.length === 0) {
      return;
    }
    setSending(true);
    setError(undefined);
    try {
      await onSend(message, effectiveParticipantIds);
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="brainstorm-panel">
      <div className="brainstorm-timeline" ref={panelRef}>
        {visibleEvents.map((event, index) => (
          <BrainstormEventCard event={event} key={`${event.type}-${index}`} />
        ))}
        {visibleEvents.length === 0 ? <p className="empty">No brainstorm rounds yet.</p> : null}
      </div>

      <form className="brainstorm-composer" onSubmit={(event) => void submit(event)}>
        <div className="brainstorm-round-participants">
          {participants.map((participant) => (
            <label className={`brainstorm-round-participant ${selectedSet.has(participant.id) ? "selected" : ""}`} key={participant.id}>
              <input
                checked={selectedSet.has(participant.id)}
                disabled={sending}
                onChange={() => {
                  const next = new Set(selectedParticipantIds);
                  if (next.has(participant.id)) {
                    next.delete(participant.id);
                  } else {
                    next.add(participant.id);
                  }
                  onSelectedParticipantsChange(participants.map((option) => option.id).filter((id) => next.has(id)));
                }}
                type="checkbox"
              />
              <span>{participant.label}</span>
            </label>
          ))}
        </div>
        <textarea
          disabled={sending}
          onChange={(event) => setDraft(event.currentTarget.value)}
          placeholder="Ask the agents to compare approaches, review a plan, analyze the repo, or challenge an architecture decision."
          value={draft}
        />
        <BrainstormMentionHints
          draft={draft}
          onPick={(participantId) => setDraft((current) => insertBrainstormMention(current, participantId))}
          participants={participants.filter((participant) => selectedSet.has(participant.id))}
        />
        <div>
          {error ? (
            <span className="error-text">{error}</span>
          ) : mentionIds.length > 0 ? (
            <small>Only mentioned agents will respond: {mentionIds.map((id) => participantLabelById(id)).join(", ")}.</small>
          ) : effectiveParticipantIds.length > 0 ? (
            <small>Selected agents respond in a fixed order.</small>
          ) : (
            <small>Select at least one agent for this round.</small>
          )}
          <button disabled={sending || !draft.trim() || effectiveParticipantIds.length === 0} type="submit">
            {sending ? "Running round" : "Run brainstorm"}
          </button>
        </div>
      </form>
    </div>
  );
}

function BrainstormMentionHints({
  draft,
  onPick,
  participants,
}: {
  draft: string;
  onPick: (participantId: BrainstormParticipantId) => void;
  participants: BrainstormParticipant[];
}): React.JSX.Element | null {
  const query = currentMentionQuery(draft);
  if (query === undefined) {
    return null;
  }
  const matches = participants
    .filter((participant) => brainstormParticipantAliases(participant.id).some((alias) => alias.startsWith(query.toLowerCase())))
    .slice(0, 5);
  if (matches.length === 0) {
    return null;
  }
  return (
    <div className="brainstorm-mention-hints">
      {matches.map((participant) => (
        <button className="secondary compact-button" key={participant.id} onClick={() => onPick(participant.id)} type="button">
          @{participant.id}
        </button>
      ))}
    </div>
  );
}

function visibleBrainstormEvents(events: AgentEvent[]): AgentEvent[] {
  const completed = new Set<string>();
  for (const event of events) {
    if (event.type === "brainstorm.agent.response") {
      completed.add(`${event.roundId}:${event.participant.id}`);
    }
  }
  return events.filter((event) => {
    if (event.type !== "brainstorm.agent.started") {
      return true;
    }
    return !completed.has(`${event.roundId}:${event.participant.id}`);
  });
}

function mentionedBrainstormParticipants(text: string, selectedParticipantIds: BrainstormParticipantId[]): BrainstormParticipantId[] {
  const selected = new Set(selectedParticipantIds);
  const lower = text.toLowerCase();
  return brainstormParticipantOptions
    .map((participant) => participant.id)
    .filter((id) => selected.has(id) && brainstormParticipantAliases(id).some((alias) => lower.includes(`@${alias}`)));
}

function currentMentionQuery(text: string): string | undefined {
  const match = text.match(/(?:^|\s)@([a-z0-9_-]*)$/i);
  return match ? match[1]?.toLowerCase() ?? "" : undefined;
}

function insertBrainstormMention(text: string, participantId: BrainstormParticipantId): string {
  if (/(?:^|\s)@[a-z0-9_-]*$/i.test(text)) {
    return text.replace(/(?:^|\s)@[a-z0-9_-]*$/i, (match) => `${match.startsWith(" ") ? " " : ""}@${participantId} `);
  }
  return `${text}${text.endsWith(" ") || text.length === 0 ? "" : " "}@${participantId} `;
}

function brainstormParticipantAliases(id: BrainstormParticipantId): string[] {
  if (id === "gemini") {
    return ["gemini", "gemini-cli"];
  }
  if (id === "codex") {
    return ["codex", "openai", "openai-codex"];
  }
  if (id === "claude") {
    return ["claude", "claude-code"];
  }
  if (id === "qwen") {
    return ["qwen", "qwen-code"];
  }
  return ["copilot", "github-copilot"];
}

function participantLabelById(id: BrainstormParticipantId): string {
  return brainstormParticipantOptions.find((participant) => participant.id === id)?.label ?? id;
}

function BrainstormEventCard({ event }: { event: AgentEvent }): React.JSX.Element | null {
  if (event.type === "user.message") {
    return (
      <article className="brainstorm-card user">
        <span>User</span>
        <RichMessage text={event.text} />
      </article>
    );
  }
  if (event.type === "brainstorm.round.started") {
    return (
      <article className="brainstorm-card round">
        <span>Round started</span>
        <p>{event.participants.map((participant) => participant.label).join(", ")}</p>
        <details>
          <summary>Context summary</summary>
          <pre>{event.contextSummary}</pre>
        </details>
      </article>
    );
  }
  if (event.type === "brainstorm.agent.started") {
    return (
      <article className="brainstorm-card thinking">
        <span>{event.participant.label}</span>
        <div className="brainstorm-thinking">
          <span aria-hidden="true" />
          <strong>Thinking...</strong>
        </div>
      </article>
    );
  }
  if (event.type === "brainstorm.agent.response") {
    return (
      <article className={`brainstorm-card response ${event.status}`}>
        <span>{event.participant.label}</span>
        {event.status === "failed" ? <pre>{event.error}</pre> : <RichMessage text={event.content ?? ""} />}
        {event.durationMs !== undefined ? <small>{Math.round(event.durationMs / 1000)}s</small> : null}
      </article>
    );
  }
  if (event.type === "brainstorm.round.finished") {
    return (
      <article className="brainstorm-card summary">
        <span>Workbench summary</span>
        <RichMessage text={event.summary} />
      </article>
    );
  }
  if (event.type === "turn.finished" && event.status === "failed") {
    return (
      <article className="brainstorm-card response failed">
        <span>Round failed</span>
        <pre>{event.error ?? "Unknown error"}</pre>
      </article>
    );
  }
  return null;
}

function BrainstormInspector({
  events,
  selectedParticipantIds,
  task,
}: {
  events: AgentEvent[];
  selectedParticipantIds: BrainstormParticipantId[];
  task?: Task;
}): React.JSX.Element {
  const selected = new Set(selectedParticipantIds);
  const participants = (task?.brainstorm?.participants ?? []).filter((participant) => selected.has(participant.id));
  const participantStates = brainstormParticipantStates(events, participants);
  const latestResponses = [...events]
    .reverse()
    .filter((event) => event.type === "brainstorm.agent.response")
    .slice(0, participants.length);
  return (
    <div className="brainstorm-inspector">
      <div className="session-terminal-header">
        <div>
          <h3>Brainstorm Mix</h3>
          <small>Read-only multi-CLI discussion. Workbench owns the shared context and transcript.</small>
        </div>
      </div>
      <section>
        <h4>Participants</h4>
        {participants.length > 0 ? participants.map((participant) => {
          const state = participantStates.get(participant.id) ?? "idle";
          return (
            <div className="brainstorm-inspector-agent" key={participant.id}>
              <div className="brainstorm-agent-title">
                <strong>{participant.label}</strong>
                <span className={`brainstorm-agent-state ${state}`}>{brainstormParticipantStateLabel(state)}</span>
              </div>
              <small>{participant.role}</small>
            </div>
          );
        }) : <p className="empty">Select agents in Run brainstorm.</p>}
      </section>
      <section>
        <h4>Transcript</h4>
        <code>{task?.brainstorm?.transcriptPath ?? "Not created yet."}</code>
      </section>
      <section>
        <h4>Latest round</h4>
        {latestResponses.length > 0 ? (
          latestResponses.map((event) => event.type === "brainstorm.agent.response" ? (
            <div className={`brainstorm-inspector-response ${event.status}`} key={`${event.participant.id}-${event.timestamp}`}>
              <strong>{event.participant.label}</strong>
              <small>{event.status === "failed" ? event.error : compactOneLine(event.content ?? "")}</small>
            </div>
          ) : null)
        ) : (
          <p className="empty">No agent responses yet.</p>
        )}
      </section>
    </div>
  );
}

type BrainstormParticipantState = "idle" | "queued" | "running" | "done" | "failed";

function brainstormParticipantStates(events: AgentEvent[], participants: BrainstormParticipant[]): Map<string, BrainstormParticipantState> {
  const states = new Map<string, BrainstormParticipantState>();
  for (const participant of participants) {
    states.set(participant.id, "idle");
  }
  for (const event of events) {
    if (event.type === "brainstorm.round.started") {
      for (const participant of event.participants) {
        states.set(participant.id, "queued");
      }
    }
    if (event.type === "brainstorm.agent.started") {
      states.set(event.participant.id, "running");
    }
    if (event.type === "brainstorm.agent.response") {
      states.set(event.participant.id, event.status === "failed" ? "failed" : "done");
    }
  }
  return states;
}

function brainstormParticipantStateLabel(state: BrainstormParticipantState): string {
  if (state === "queued") {
    return "queued";
  }
  if (state === "running") {
    return "running";
  }
  if (state === "done") {
    return "done";
  }
  if (state === "failed") {
    return "failed";
  }
  return "ready";
}

function SessionNotesPanel({
  onSave,
  task,
}: {
  onSave: (notes: string) => Promise<Task>;
  task?: Task;
}): React.JSX.Element {
  const [draft, setDraft] = useState(task?.notes ?? "");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setDraft(task?.notes ?? "");
    setEditing(false);
    setError(undefined);
  }, [task?.id, task?.notes]);

  async function saveNotes(): Promise<void> {
    if (!task || saving) {
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const updated = await onSave(draft);
      setDraft(updated.notes ?? "");
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="session-notes-panel">
      <header>
        <div>
          <h3>Session Notes</h3>
          <p>Keep discussion notes, plans, and follow-up context with this session.</p>
        </div>
        <div className="session-notes-actions">
          {editing ? (
            <>
              <button className="secondary compact-button" disabled={saving} onClick={() => {
                setDraft(task?.notes ?? "");
                setEditing(false);
                setError(undefined);
              }} type="button">
                Cancel
              </button>
              <button className="compact-button" disabled={!task || saving} onClick={() => void saveNotes()} type="button">
                {saving ? "Saving" : "Save"}
              </button>
            </>
          ) : (
            <button className="secondary compact-button" disabled={!task} onClick={() => setEditing(true)} type="button">
              Edit
            </button>
          )}
        </div>
      </header>
      {error ? <div className="changes-feedback error">{error}</div> : null}
      {editing ? (
        <textarea
          autoFocus
          className="session-notes-editor"
          onChange={(event) => setDraft(event.currentTarget.value)}
          placeholder="Discussion notes, plans, questions, or things to remember for next time."
          value={draft}
        />
      ) : (
        <div className={`session-notes-view ${draft.trim() ? "" : "empty-notes"}`}>
          {draft.trim() ? <RichMessage className="session-notes-markdown" text={draft} /> : "No notes yet."}
        </div>
      )}
    </section>
  );
}

type RichMessageBlock =
  | { kind: "code"; language?: string; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "paragraph"; text: string };

function RichMessage({
  className,
  text,
}: {
  className?: string;
  text: string;
}): React.JSX.Element {
  const blocks = parseRichMessage(text);
  return (
    <div className={["rich-message", className].filter(Boolean).join(" ")}>
      {blocks.map((block, index) => {
        if (block.kind === "code") {
          return (
            <pre className="rich-code" key={`code-${index}`}>
              <code>{block.text}</code>
            </pre>
          );
        }
        if (block.kind === "list") {
          return (
            <ul className="rich-list" key={`list-${index}`}>
              {block.items.map((item, itemIndex) => (
                <li key={`${index}-${itemIndex}`}>{renderInlineText(item)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === "heading") {
          const HeadingTag = block.level <= 2 ? "h3" : "h4";
          return (
            <HeadingTag className="rich-heading" key={`heading-${index}`}>
              {renderInlineText(block.text)}
            </HeadingTag>
          );
        }
        return <p key={`paragraph-${index}`}>{renderInlineText(block.text)}</p>;
      })}
    </div>
  );
}

function parseRichMessage(text: string): RichMessageBlock[] {
  const normalized = normalizeRichMessageText(text);
  const blocks: RichMessageBlock[] = [];
  const paragraph: string[] = [];
  let listItems: string[] = [];
  let code: string[] = [];
  let codeLanguage: string | undefined;

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", text: paragraph.join(" ").replace(/\s+/g, " ").trim() });
      paragraph.length = 0;
    }
  };
  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push({ kind: "list", items: listItems });
      listItems = [];
    }
  };
  const flushCode = () => {
    blocks.push({ kind: "code", language: codeLanguage, text: code.join("\n") });
    code = [];
    codeLanguage = undefined;
  };

  for (const line of normalized.split(/\r?\n/)) {
    const fence = line.match(/^```(\S*)\s*$/);
    if (fence) {
      if (codeLanguage !== undefined) {
        flushCode();
      } else {
        flushParagraph();
        flushList();
        codeLanguage = fence[1] || "";
      }
      continue;
    }

    if (codeLanguage !== undefined) {
      code.push(line);
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      flushList();
      blocks.push({ kind: "heading", level: headingMatch[1]?.length ?? 3, text: headingMatch[2]?.trim() ?? "" });
      continue;
    }

    const listMatch = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      flushParagraph();
      listItems.push((listMatch[1] ?? "").trim());
      continue;
    }

    if (listItems.length > 0 && /^\s{2,}\S/.test(line)) {
      listItems[listItems.length - 1] = `${listItems[listItems.length - 1]} ${line.trim()}`;
      continue;
    }

    flushList();
    paragraph.push(line.trim());
  }

  if (codeLanguage !== undefined) {
    flushCode();
  }
  flushParagraph();
  flushList();

  return blocks.length > 0 ? blocks : [{ kind: "paragraph", text }];
}

function normalizeRichMessageText(text: string): string {
  return text
    .trim()
    .replace(/:\s+([-*]\s+)/g, ":\n$1")
    .replace(/([.!?])\s+([-*]\s+)/g, "$1\n$2")
    .replace(/(\S)\s+([-*]\s+`[^`]+`)/g, "$1\n$2")
    .replace(/([.!?])\s+(\d+\.\s+)/g, "$1\n$2");
}

function renderInlineText(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const parts = text.split(/(`[^`]+`)/g);
  for (const [partIndex, part] of parts.entries()) {
    if (!part) {
      continue;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      nodes.push(<code key={`code-${partIndex}`}>{part.slice(1, -1)}</code>);
      continue;
    }
    const linkParts = part.split(/(\[[^\]]+\]\((?:https?:\/\/|mailto:|#)[^)]+\))/g);
    for (const [linkIndex, linkPart] of linkParts.entries()) {
      if (!linkPart) {
        continue;
      }
      const linkMatch = linkPart.match(/^\[([^\]]+)\]\(((?:https?:\/\/|mailto:|#)[^)]+)\)$/);
      if (linkMatch) {
        const href = linkMatch[2] ?? "#";
        nodes.push(
          <a className="rich-link" href={href} key={`link-${partIndex}-${linkIndex}`} rel="noreferrer" target={href.startsWith("#") ? undefined : "_blank"}>
            {linkMatch[1]}
          </a>,
        );
        continue;
      }
      const boldParts = linkPart.split(/(\*\*[^*]+\*\*)/g);
      for (const [boldIndex, boldPart] of boldParts.entries()) {
        if (!boldPart) {
          continue;
        }
        if (boldPart.startsWith("**") && boldPart.endsWith("**")) {
          nodes.push(<strong key={`bold-${partIndex}-${linkIndex}-${boldIndex}`}>{boldPart.slice(2, -2)}</strong>);
        } else {
          nodes.push(boldPart);
        }
      }
    }
  }
  return nodes;
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
