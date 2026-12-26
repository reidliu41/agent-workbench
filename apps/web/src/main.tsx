import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  LaunchOptions,
  PullStart,
  MixMemberOptions,
  BackendStatus,
  NativeCliBackendId,
  NativeCliSession,
  NativeCliSessionListResponse,
  RuntimeConfigResponse,
  SystemDoctorResponse,
  Task,
  MoveSessionBoardRequest,
  SessionBoardState,
  SessionCustomization,
  DeleteNativeCliSessionResponse,
  DirectoryBrowserResponse,
} from "@agent-workbench/protocol";
import { SessionBoard } from "./SessionBoard";
import { notifyBoardMove } from "./boardMoves";
import { useGatewayFeatures } from "./useGatewayFeatures";
import { RichMessage } from "./RichMessage";
import { AgentSelector, isVisibleAgent } from "./AgentSelector";
import { matchesSessionTags, SEARCH_QUERY_LIMIT } from "@agent-workbench/protocol";
import { useSessionSearch } from "./useSessionSearch";
import { ActivityButton, SessionActivityProvider, SessionActivityIcon } from "./SessionActivity";
import { useSessionOrganization } from "./useSessionOrganization";
import { TagEditor } from "./TagEditor";
import { SessionTagBadges } from "./SessionTags";
import { SessionCardDetailsButton, useSessionCardDetails } from "./SessionCardDetails";
import { SessionTimestamp } from "./SessionTimestamp";
import { useSessionCatalogs } from "./useSessionCatalogs";
import { sessionKey, useSessionPanes } from "./useSessionPanes";
import { revealOpenPane, SessionPane, usePaneDrag } from "./SessionPane";
import { useWorkspaceNavigation, type WorkspaceView } from "./useWorkspaceNavigation";
import { NewSessionDialog, type NewSessionOptions } from "./NewSessionDialog";
import { HandoffCenter } from "./HandoffCenter";
import { PinIcon, SessionActionButton, SessionActionsMenu, type SessionMenuAnchor, type SessionMenuHandler } from "./SessionActions";
import { VoiceProvider, VoiceSettings } from "./VoiceApproval";
import "./styles.css";
import "./theme.css";
import { mobile, mobileTokenKey, prepareMobile } from "./mobile";
import { MobileLogin, MobileNavigation } from "./MobileControls";
import "./mobile.css";
import "./sessionPanes.css";
const NativeTerminalWorkspace = React.lazy(() => import("./NativeTerminalWorkspace"));
import { linkPull } from "./pulls/api";
import { passPrompt } from "./pulls/session";
const PullWorkspace = React.lazy(() => import("./pulls/Workspace"));
const LinkDialog = React.lazy(() => import("./pulls/Dialogs").then(m => ({ default: m.PullInput })));
const ProjectBrowser = React.lazy(() => import("./ProjectBrowser"));
const SessionGraph = React.lazy(() => import("./SessionGraph"));
const CapturePanel = React.lazy(() => import("./CapturePanel"));
const BackupSettings = React.lazy(() => import("./BackupSettings"));

const token = getToken();
if (mobile) prepareMobile();
const MixWorkspace = React.lazy(() => import("./MixWorkspace"));

function getToken(): string {
  const url = new URL(window.location.href);
  const fromUrl = url.searchParams.get("token");
  if (mobile) {
    if (fromUrl) window.localStorage.setItem(mobileTokenKey, fromUrl);
    return fromUrl || window.localStorage.getItem(mobileTokenKey) || window.localStorage.getItem("agent-workbench-token") || "";
  }
  if (fromUrl) {
    window.localStorage.setItem("agent-workbench-token", fromUrl);
    return fromUrl;
  }
  return window.localStorage.getItem("agent-workbench-token") ?? "dev-token";
}

function sessionPageUrl(session: NativeCliSession): string {
  const url = new URL(window.location.pathname, window.location.origin);
  if (!mobile) url.searchParams.set("token", token);
  url.searchParams.set("backend", session.backendId);
  url.searchParams.set("session", session.id);
  return url.href;
}

// Open during the click while the browser still permits it. The session ID
// arrives asynchronously, and the user may leave the loading page meanwhile.
function reserveSessionTab() {
  const tab = window.open("about:blank", "_blank");
  if (!tab) throw new Error("The browser blocked the new tab. Allow pop-ups or uncheck “Open in new tab” and try again.");
  tab.opener = null;
  const placeholder = tab.document;
  placeholder.title = "Opening session…";
  placeholder.body.style.cssText = "background:#0f1416;color:#c7d4ce;font:14px system-ui;margin:24px";
  placeholder.body.textContent = placeholder.title;
  const pending = () => {
    try { return !tab.closed && tab.document === placeholder; }
    catch { return false; } // The tab navigated to another origin.
  };
  return {
    open(session: NativeCliSession, prompt?: string) {
      if (!pending()) return false;
      if (prompt && session.taskId) {
        try { passPrompt(session.taskId, prompt, tab); }
        catch { tab.location.replace(sessionPageUrl(session)); return false; }
      }
      tab.location.replace(sessionPageUrl(session));
      return true;
    },
    close() { if (pending()) tab.close(); },
  };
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

  if (mobile && path === "/api/backends" && response.status === 401) {
    root.render(<MobileLogin />);
    throw new Error("Check the Workbench token.");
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

function loadLaunchOptions(backendId: string, sessionId?: string) {
  const params = new URLSearchParams({ backendId });
  if (sessionId) params.set("sessionId", sessionId);
  return api<LaunchOptions>(`/api/native-sessions/launch-options?${params}`);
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

const loadSessionBoard = (backendId: string, signal?: AbortSignal) => api<SessionBoardState>(`/api/session-board?backendId=${encodeURIComponent(backendId)}`, { signal });
const moveSessionBoard = (move: MoveSessionBoardRequest) => api<SessionBoardState>("/api/session-board", { method: "PATCH", body: JSON.stringify(move) });
async function placeSession(move: MoveSessionBoardRequest) {
  const board = await moveSessionBoard(move);
  notifyBoardMove(move.backendId, board);
}
function browseSessionDirectories(path?: string, signal?: AbortSignal, allowMissing = false) {
  const query = path ? `?path=${encodeURIComponent(path)}${allowMissing ? "&allowMissing=1" : ""}` : "";
  return api<DirectoryBrowserResponse>(`/api/filesystem/directories${query}`, { signal });
}

function loadSessionTask(session: NativeCliSession, signal: AbortSignal): Promise<Task> {
  return api<Task>("/api/native-sessions/open", {
    method: "POST", signal,
    body: JSON.stringify(["codex", "claude", "opencode"].includes(session.backendId)
      ? { backendId: session.backendId, sessionId: session.id }
      : { backendId: session.backendId, taskId: session.taskId }),
  });
}

const noSessions: NativeCliSession[] = [];
function loadCatalog(id: string, force: boolean, signal: AbortSignal) {
  return api<NativeCliSessionListResponse>(`/api/native-sessions?backendId=${encodeURIComponent(id)}${force ? "&refresh=1" : ""}`, { signal });
}

const sidebarPreference = "agent-workbench.sidebar-collapsed";

function WorkspaceSidebar({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return !mobile && localStorage.getItem(sidebarPreference) === "true"; }
    catch { return false; }
  });
  const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
  function toggle() {
    setCollapsed(!collapsed);
    try { localStorage.setItem(sidebarPreference, String(!collapsed)); }
    catch { /* Keep the control usable without browser storage. */ }
  }
  return <>
    <aside className="sidebar native-sidebar" id="workspace-sidebar" hidden={collapsed}>{children}</aside>
    {!mobile && <button className="workspace-sidebar-toggle" type="button" title={label} aria-label={label}
      aria-expanded={!collapsed} aria-controls="workspace-sidebar" onClick={toggle}>
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor">
        <path d="M7.15 4.3a1 1 0 0 1 1.7 0l4 6.2A1 1 0 0 1 12 12H4a1 1 0 0 1-.85-1.5Z" />
      </svg>
    </button>}
  </>;
}

function App(): React.JSX.Element {
  const navigation = useWorkspaceNavigation();
  const { backendId, view, sessionId, tags: selectedTags } = navigation.route;
  const organization = useSessionOrganization(backendId, token);
  const sidebarCards = useSessionCardDetails("sidebar", backendId);
  const boardCards = useSessionCardDetails("board", backendId);
  const [tagEditor, setTagEditor] = useState<{ session?: NativeCliSession }>();
  const [backends, setBackends] = useState<BackendStatus[]>([]);
  const [linkSession,setLinkSession] = useState<NativeCliSession>();
  const [projects, setProjects] = useState(false);
  const { catalogs, sessions, refresh, update } = useSessionCatalogs(backendId, projects, navigation.getPaneIds(), loadCatalog);
  const [sessionMenu, setSessionMenu] = useState<(SessionMenuAnchor & { backendId: string; sessionId: string })>();
  const { search } = navigation.ui;
  const setSearch = navigation.setSearch;
  const sessionSearch = useSessionSearch(projects && view !== "board" ? noSessions : sessions, search);
  const loading = Boolean(catalogs[backendId]?.loading);
  const catalogLoaded = Boolean(catalogs[backendId]?.sessions);
  const layout = useSessionPanes(navigation, catalogs, loadSessionTask);
  const panes = layout.panes;
  const review = layout.review;
  const split = !!review || panes.length > 1;
  const mixed = split && panes.some(p => p.session.backendId !== backendId);
  const activeKey = review ? sessionKey(review.session) : sessionId && backendId + ":" + sessionId;
  const canSplit = !mobile && view === "session" && Boolean(sessionId && panes.length);
  const drag = usePaneDrag(canSplit, panes.map(p => sessionKey(p.session)), session => openSession(session, true));
  const activePane = panes.find(p => sessionKey(p.session) === activeKey);
  const openingId = activePane && !activePane.task && !activePane.error ? activePane.session.id : undefined;
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [creationWarning, setCreationWarning] = useState<{ backendId: string; sessionId: string; message: string }>();
  const [actionError, setError] = useState<string>();
  const error = actionError ?? (projects ? undefined : catalogs[backendId]?.error);
  const [folderDialog, setFolderDialog] = useState<false | { agent: string; path?: string; pull?:PullStart }>(false);
  const creationBackend = folderDialog ? folderDialog.agent : backendId;
  const returnView = navigation.route.returnView;
  const viewBeforeBoard = useRef<"session" | "settings" | "graph" | "prs">(returnView === "prs" || returnView === "settings" || returnView === "graph" ? returnView : "session");
  const viewBeforeGraph = useRef<"session" | "settings" | "board" | "prs">(returnView === "prs" || returnView === "settings" || returnView === "board" ? returnView : "session");
  const [graphSessionToAdd, setGraphSessionToAdd] = useState<string>();
  const [runtimeConfig, setRuntimeConfig] = useState<RuntimeConfigResponse>();
  const [doctor, setDoctor] = useState<SystemDoctorResponse>();
  const [doctorRunning, setDoctorRunning] = useState(false);
  const mix = backendId === "brainstorm-mix";
  // Fetch once while opening the workspace, so every pane starts with the same toolbar.
  const terminalFeatures = useGatewayFeatures((!mix || mixed) && (panes.length > 0 || (view === "session" && !!sessionId)));
  const mixReady = backends.some(item => item.id === "brainstorm-mix" && item.capabilities.includes("cancel"));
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
    const pop = () => { setLinkSession(undefined); setSessionMenu(undefined); setTagEditor(undefined); setFolderDialog(false); setGraphSessionToAdd(undefined); };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  useEffect(() => { setError(undefined); }, [navigation.entryId]);
  useEffect(() => {
    if (organization.loaded && selectedTags.some((id) => !organization.graph.tags.some((tag) => tag.id === id))) setSelectedTags((current) => current.filter((id) => organization.graph.tags.some((tag) => tag.id === id)));
  }, [organization.loaded, organization.graph.tags, selectedTags]);

  useEffect(() => {
    if (view === "board") viewBeforeBoard.current = returnView === "prs" || returnView === "settings" || returnView === "graph" ? returnView : "session";
    if (view === "graph") viewBeforeGraph.current = returnView === "prs" || returnView === "settings" || returnView === "board" ? returnView : "session";
    if (view === "settings") void refreshSettings();
  }, [view, returnView]);

  useEffect(() => {
    setError(undefined);
    setSessionMenu(undefined); setGraphSessionToAdd(undefined); setTagEditor(undefined); setFolderDialog(false);
    window.localStorage.setItem("agent-workbench-native-backend", backendId);
  }, [backendId]);

  function changeBackend(value: string): void {
    navigation.navigate({ backendId: value, sessionId: undefined, stackId: undefined, tags: [], view: view === "settings" ? "session" : view, returnView: undefined });
  }

  const activity = <ActivityButton catalogs={catalogs} onChange={input =>
    api<void>("/api/activity", { method: "PATCH", body: JSON.stringify(input) })}
    onOpen={item => {
      const session = { backendId: item.backendId, id: item.sessionId };
      layout.selectSession(session);
      requestAnimationFrame(() => {
        const pane = document.querySelector<HTMLElement>(`.session-pane[data-agent="${session.backendId}"][data-session-id="${CSS.escape(session.id)}"]`);
        if (!pane || pane.dataset.active !== "true") return;
        pane.scrollIntoView({ inline: "nearest", block: "nearest" });
        pane.querySelector(".native-session-output .native-terminal-surface")?.dispatchEvent(new Event("aw-show-activity"));
      });
    }} />;

  function openSession(session: NativeCliSession, append = false): void {
    layout.select(session, append);
    if (split && view === "session") revealOpenPane(session);
  }

  function openPullSession(session: NativeCliSession, task?: Task) {
    if (view === "prs" && !mobile) {
      if (review && sessionKey(session) === activeKey) revealOpenPane(session);
      else layout.showReview(session, task);
    } else layout.select(session, false, task);
  }

  async function createSession({ cwd, createCwd, name, settings, launch, column, openInNewTab, openToRight }: NewSessionOptions): Promise<void> {
    if (creatingRef.current) return;
    const backendId = creationBackend;
    const mix = backendId === "brainstorm-mix";
    creatingRef.current = true;
    const sourceEntry = navigation.getEntryId();
    setCreating(true);
    setError(undefined);
    let tab: ReturnType<typeof reserveSessionTab> | undefined;
    try {
      if (openInNewTab) tab = reserveSessionTab();
      const task = await api<Task>("/api/native-sessions/open", {
        method: "POST", body: JSON.stringify({ backendId, cwd, createCwd, ...(mix ? { title: name, mix: settings } : launch) }),
      });
      let customization: SessionCustomization | undefined = launch && { launch: launch.launch };
      const warnings: string[] = [];
      const id = task.agentSessionId ?? task.id;
      if (name && !mix) {
        try {
          customization = await api<SessionCustomization>("/api/native-sessions/customization", {
            method: "PATCH", body: JSON.stringify({ backendId: task.backendId, sessionId: id, name }),
          });
        } catch (failure) {
          warnings.push(`Session created, but its name could not be saved. Use Rename to try again. ${failure instanceof Error ? failure.message : String(failure)}`);
        }
      }
      // To do is implicit. Only explicit placements need a board write.
      if (column !== "todo") {
        try {
          await placeSession({ backendId: task.backendId, sessionId: id, column });
        } catch {
          // The session already exists. Retrying creation would duplicate it.
          warnings.push("Session created, but its column could not be confirmed. Check Board to move it.");
        }
      }
      const pull = folderDialog && folderDialog.pull;
      let prompt: string | undefined;
      if (pull) {
        try {
          const pullLinks = await linkPull(api, { repo:pull.repo, number:pull.number, backendId, sessionId:id, folder:cwd });
          Object.assign(task, { pullLinks });
          prompt = pull.prompt;
        } catch (failure) {
          warnings.push("Session created without a PR link. Use Link PR to retry. " + String(failure));
        }
      }
      if (navigation.getEntryId() !== sourceEntry) return;
      setFolderDialog(false);
      const session: NativeCliSession = {
        backendId: backendId as NativeCliBackendId,
        backendName: backends.find((backend) => backend.id === backendId)?.name ?? "Codex CLI",
        id,
        taskId: task.id,
        cwd: task.worktreePath ?? cwd,
        displayName: customization?.name || task.title,
        originalDisplayName: task.title,
        customization,
        firstUserMessage: "",
        startTime: task.createdAt,
        lastUpdated: task.updatedAt,
        messageCount: 0,
      };
      update(backendId, (current) => [session, ...current.filter(item => item.id !== session.id && item.taskId !== task.id)]);
      if (!openInNewTab || openToRight) {
        setCreationWarning(warnings.length ? { backendId: task.backendId, sessionId: session.id, message: warnings.join(" ") } : undefined);
        if (prompt && !tab) passPrompt(task.id,prompt);
        if (pull && !openToRight) openPullSession(session, task);
        else layout.select(session, openToRight, task);
      }
      if (tab) {
        const opened = tab.open(session, prompt);
        tab = undefined;
        if (!opened && prompt) setError("Session created. The new tab could not receive the PR prompt. Open the session and send it manually.");
        else if (!openToRight && !opened) setError("Session created. The new tab was closed or changed. Open the session from Sessions.");
        else if (!openToRight && warnings.length) setError(warnings.join(" "));
      }
      // An explicit move already loaded the catalog to verify the new session.
      void refresh(backendId, column === "todo" || warnings.length > 0, true);
    } finally {
      tab?.close();
      creatingRef.current = false;
      setCreating(false);
    }
  }

  async function saveNotes(task: Task, notes: string): Promise<Task> {
    const updated = await api<Task>(`/api/sessions/${task.id}`, { method: "PATCH", body: JSON.stringify({ notes }) });
    layout.update(updated);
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
    if (patch.name !== undefined) setCreationWarning((current) => current?.backendId === session.backendId && current.sessionId === session.id ? undefined : current);
    if (!catalogs[session.backendId]?.sessions && review?.session === session) {
      await refresh(session.backendId, true, true);
      return;
    }
    update(session.backendId, (current) => current.map((item) => item.backendId === session.backendId && item.id === session.id
      ? { ...item, customization, originalDisplayName: item.originalDisplayName ?? item.displayName, displayName: customization.name || item.originalDisplayName || item.displayName }
      : item));
  }

  async function deleteNativeSession(session: NativeCliSession): Promise<void> {
    const result = await api<DeleteNativeCliSessionResponse>(`/api/native-sessions/${session.backendId}/${encodeURIComponent(session.id)}`, {
      method: "DELETE", body: JSON.stringify({ confirmedSessionId: session.id }),
    });
    const ids = new Set(result.deletedSessionIds);
    update(session.backendId, (current) => current.filter((item) => item.backendId !== session.backendId || !ids.has(item.id)));
    layout.remove(session.backendId, new Set([...ids, ...result.deletedTaskIds]));
    setError(result.warning);
    if (session.backendId === backendId) void organization.refresh();
  }

  const visibleSessions = [...sessionSearch].sort((left, right) => Number(Boolean(right.customization?.pinned)) - Number(Boolean(left.customization?.pinned)));
  const boardSessions = visibleSessions.filter((session) => matchesSessionTags(session.id, organization.graph.sessionTags, selectedTags));
  const menuSession = sessionMenu ? catalogs[sessionMenu.backendId]?.sessions?.find(s => s.id === sessionMenu.sessionId)
    ?? (review && sessionKey(review.session) === sessionMenu.backendId + ":" + sessionMenu.sessionId ? review.session : undefined) : undefined;
  const detailsSurface = projects && sessionMenu?.surface === "sidebar" ? undefined : sessionMenu?.surface;
  const restoringSession = Boolean(view === "session" && sessionId && !activePane && !error);
  const routeSession = catalogLoaded && sessionId ? sessions.find((session) => session.id === sessionId || session.taskId === sessionId) : undefined;
  const tabTitle = view === "session"
    ? routeSession?.displayName ?? activePane?.session.displayName
    : { settings: "Settings", graph: "Graph", board: "Board", prs: "Pull requests" }[view];

  useEffect(() => {
    document.title = tabTitle?.trim() ? `${tabTitle.trim()} · Agent Workbench` : "Agent Workbench";
  }, [tabTitle]);

  return (
    <VoiceProvider token={token} sessions={catalogs.codex?.sessions ?? sessions}>
    <SessionActivityProvider backendId={projects || mixed ? "all" : backendId} token={token}>
    <main className="app-shell native-shell" data-mobile-view={mobile ? view === "session" && sessionId ? "detail" : view : undefined}>
      <WorkspaceSidebar>
        <div className="brand">
          <span className="brand-mark">AW</span>
          {(!mobile || !sessionId || view !== "session") && activity}
          <div className="brand-copy">
            <h1>Agent <span>Workbench</span></h1>
            {!mobile && <nav aria-label="Workspace views" className="brand-actions">
              <button aria-pressed={view === "settings"} className="secondary compact-button" onClick={() => setView(view === "settings" ? "session" : "settings")} type="button">Settings</button>
              <button aria-label="Graph" aria-pressed={view === "graph"} className="secondary compact-button" onClick={() => {
                if (view === "graph") setView(viewBeforeGraph.current);
                else { viewBeforeGraph.current = view; setView("graph"); }
              }} type="button">Graph</button>
              <button aria-label="Board" aria-pressed={view === "board"} className="secondary compact-button" onClick={() => {
                if (view === "board") setView(viewBeforeBoard.current);
                else { viewBeforeBoard.current = view; setView("board"); }
              }} type="button">Board</button>
              <button title="Pull requests" aria-pressed={view === "prs"} className="secondary compact-button" onClick={() => setView(view === "prs" ? "session" : "prs")} type="button">PR</button>
            </nav>}
          </div>
        </div>
        <section className="native-session-browser">
          <h2 className="session-browser-tabs">
            <button type="button" aria-pressed={!projects} onClick={() => { setSessionMenu(undefined); setProjects(false); }}>Sessions</button>
            <button type="button" aria-pressed={projects} onClick={() => { setSessionMenu(undefined); setProjects(true); }}>Projects</button>
          </h2>
          {projects ? <React.Suspense fallback={<p className="empty">Loading projects…</p>}>
            <ProjectBrowser api={api} backends={backends} catalogs={catalogs} active={activeKey} canSplit={canSplit} drag={drag}
              refresh={refresh} onMenu={showSessionMenu} onOpen={openSession} onNew={(agent, path) => setFolderDialog({ agent, path })} />
          </React.Suspense> : <>
          <AgentSelector backends={backends} onChange={changeBackend} value={backendId} />
          <input aria-label="Search sessions" className="session-search" maxLength={SEARCH_QUERY_LIMIT} onChange={(event) => setSearch(event.target.value)} placeholder="Search sessions…" title="Search names, folders, IDs and available message previews" type="search" value={search} />
          <div className="native-session-list-tools">
            <small>{loading ? "Loading sessions…" : `${visibleSessions.length} sessions`}</small>
            <SessionCardDetailsButton surface="sidebar" expanded={visibleSessions.length > 0 && visibleSessions.every((session) => sidebarCards.isExpanded(session.id))}
              disabled={loading || !visibleSessions.length} onToggle={() => sidebarCards.setAll(!visibleSessions.every((session) => sidebarCards.isExpanded(session.id)))} />
            <button aria-label="Refresh sessions" className="secondary icon-button session-refresh-button" disabled={loading} onClick={() => { setError(undefined); void refresh(backendId, true); }} title="Refresh" type="button">
              <svg aria-hidden="true" fill="none" viewBox="0 0 20 20"><path d="M16.5 9a6.5 6.5 0 1 0-1.8 5.5M16.5 4.5V9H12" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" /></svg>
            </button>
            <button aria-label={mix ? "New Mix" : "New session"} className="icon-button" disabled={creating || Boolean(openingId) || (mix && !mixReady)} onClick={() => setFolderDialog({ agent: backendId })} title={mix ? "New Mix" : "Choose a folder for a new session"} type="button">+</button>
          </div>
          {mobile && error && view === "session" && !sessionId && <div className="error" role="alert">{error}</div>}
          <div className="native-session-list">
            {visibleSessions.map((session) => {
              const selected = review ? sessionKey(session) === activeKey : Boolean(sessionId && (session.id === sessionId || session.taskId === sessionId));
              return (
                <article aria-current={selected ? "page" : undefined} className={`task-button native-session-row ${selected ? "selected" : ""} ${sidebarCards.isExpanded(session.id) ? "" : "is-collapsed"}`} data-session-id={session.id} key={`${session.backendId}:${session.id}`}
                  draggable={canSplit} onDragStart={event => drag.start(event, session)} onDragEnd={drag.end}
                  onClick={() => openSession(session)} onContextMenu={(event) => showSessionMenu(session, event, "sidebar")}>
                  <button aria-current={selected ? "page" : undefined} className="native-session-row-open" title={`${session.displayName}\n${session.cwd}\n${session.id}${canSplit && !selected ? "\nDrag to the workspace to open side by side" : ""}`} type="button">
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
          </>}
        </section>
      </WorkspaceSidebar>
      <section className={review ? "native-main-panel with-pr-session" : "native-main-panel"}>
        {mobile && view === "session" && sessionId && <header className="mobile-session-bar">
          <div className="mobile-back"><button type="button" className="secondary" onClick={() => navigation.navigate({ view: "session", sessionId: undefined, returnView: undefined })}>
            <span aria-hidden="true">‹</span> {projects ? "Projects" : "Sessions"}
          </button></div>
          <strong>{backends.find(item => item.id === backendId)?.name ?? backendId}</strong>
          {activity}
        </header>}
        {error ? <div className="error" role="alert">{error}</div> : null}
        {(view === "session" || review) && creationWarning && creationWarning.backendId + ":" + creationWarning.sessionId === activeKey ? <div className="error" role="alert">{creationWarning.message}</div> : null}
        {view === "prs" && <React.Suspense fallback={<p className="empty">Loading pull requests…</p>}>
          <PullWorkspace api={api} sessions={Object.values(catalogs).flatMap(c=>c.sessions ?? [])} agent={backendId}
            review={review?.session} closeReview={() => layout.showReview()}
            open={session=>openPullSession(session)} start={pull=>setFolderDialog({agent:pull.agent,path:pull.path,pull})}/>
        </React.Suspense>}
        {view === "settings" ? (
          <SettingsWorkspace agent={backendId} backends={backends} config={runtimeConfig} doctor={doctor} doctorRunning={doctorRunning} onRefresh={() => void refreshSettings()} />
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
        <div className="native-session-view" hidden={view !== "session" && !review} {...drag.target}>
        {mix && !mixed && !mixReady ? <p className="empty">{backends.length ? "Restart the Workbench gateway to enable Mix." : "Loading Mix…"}</p>
        : panes.length && (view !== "session" || sessionId) ? (
          <div className={split ? "session-pane-strip is-split" : "session-pane-strip"}>
            {panes.map(pane => {
              const { session, task, error: paneError } = pane;
              const visible = view === "session" || pane === review;
              return <SessionPane key={sessionKey(session)} session={session} active={sessionKey(session) === activeKey} mixed={mixed}
                split={split} visible={visible} onFocus={() => layout.focus(session)} onMenu={showSessionMenu}
                onClose={() => pane === review ? layout.showReview() : layout.remove(session.backendId, new Set([session.id]))}>
                {paneError ? <div className="error" role="alert">{paneError} <button type="button" onClick={() => layout.retry(session)}>Retry</button></div>
                  : !task ? <p className="empty">Opening session…</p>
                  : <React.Suspense fallback={<p className="empty">Opening session…</p>}>
                    {task.backendId === "brainstorm-mix"
                      ? <MixWorkspace id={task.id} visible={view === "session"} title={session.displayName}
                        notes={<SessionNotesPanel task={task} onSave={text => saveNotes(task, text)} />} token={token} api={api}
                        onDeleted={() => { layout.remove(session.backendId, new Set([session.id])); void refresh(session.backendId, true); }} />
                      : <NativeTerminalWorkspace api={api} visible={visible} features={terminalFeatures} network={session.customization?.launch?.network} onSaveSummary={text => saveNotes(task, text)} onTaskUpdated={layout.update}
                        task={{ ...task, title: session.displayName, worktreePath: session.cwd }} token={token} />}
                  </React.Suspense>}
              </SessionPane>;
            })}
          </div>
        ) : (
          <section className="native-session-empty">
            <h2>{openingId ? "Opening session…" : restoringSession ? "Restoring session…" : mix ? "Start a group discussion" : "Choose a session"}</h2>
            {openingId || restoringSession ? <p>Reconnecting to the selected session.</p> : <>
              <p>{mix ? "Bring Codex and Claude together in one conversation." : "Select a saved session on the left to resume it, or start a new one."}</p>
              <button disabled={creating} onClick={() => setFolderDialog({ agent: backendId })} type="button">{mix ? "New Mix" : "New session"}</button>
              <small>Choose a working directory before starting.</small>
            </>}
          </section>
        )}
        {drag.preview}
        </div>
      </section>
      {mobile && !(view === "session" && sessionId) && <MobileNavigation view={view}
        onChange={next => next === "session" ? navigation.navigate({ view: next, sessionId: undefined, returnView: undefined }) : setView(next)} />}
      {sessionMenu && menuSession ? <SessionActionsMenu loadLaunchOptions={loadLaunchOptions} anchor={sessionMenu} key={`${sessionMenu.backendId}:${sessionMenu.sessionId}:${sessionMenu.surface ?? "graph"}`} newTabUrl={sessionPageUrl(menuSession)}
        onLinkPull={session=>{ setSessionMenu(undefined);setLinkSession(session); }}
        loadBoard={loadSessionBoard} onMove={placeSession}
        onSplit={canSplit && sessionMenu.surface === "sidebar" && !panes.some(p => sessionKey(p.session) === sessionKey(menuSession))
          ? () => openSession(menuSession, true) : undefined}
        detailsExpanded={detailsSurface ? (detailsSurface === "sidebar" ? sidebarCards : boardCards).isExpanded(menuSession.id) : undefined}
        onToggleDetails={detailsSurface ? () => (detailsSurface === "sidebar" ? sidebarCards : boardCards).toggle(menuSession.id) : undefined}
        onClose={() => setSessionMenu(undefined)} onDelete={deleteNativeSession} onSave={saveSessionCustomization} onAddToStack={menuSession.backendId === backendId ? (session) => {
          if (view !== "graph") viewBeforeGraph.current = view;
          setGraphSessionToAdd(session.id); setView("graph"); setSessionMenu(undefined);
        } : undefined} onEditTags={menuSession.backendId === backendId ? (session) => { setSessionMenu(undefined); organization.clearError(); setTagEditor({ session }); } : undefined} session={menuSession} /> : null}
      {tagEditor ? <TagEditor key={tagEditor.session?.id ?? "library"} onClose={() => { setTagEditor(undefined); organization.clearError(); }} organization={organization} session={tagEditor.session} /> : null}
      {linkSession && <React.Suspense fallback={null}><LinkDialog api={api} session={linkSession} close={()=>setLinkSession(undefined)}/></React.Suspense>}
      {folderDialog ? <NewSessionDialog pull={folderDialog.pull} key={creationBackend} backendId={creationBackend} initialPath={folderDialog.path} loadLaunchOptions={loadLaunchOptions} loadMixOptions={creationBackend === "brainstorm-mix" ? () => api<MixMemberOptions>("/api/mix/member-options") : undefined} backendName={backends.find((backend) => backend.id === creationBackend)?.name ?? creationBackend} creating={creating}
        canSplit={canSplit || (!!folderDialog.pull && !mobile && !!sessionId && !!panes.length)} onBrowse={browseSessionDirectories} onClose={() => setFolderDialog(false)} onCreate={createSession} /> : null}
      <HandoffCenter backendId={backendId} token={token} />
    </main>
    </SessionActivityProvider>
    </VoiceProvider>
  );
}


function SettingsWorkspace({
  agent,
  backends,
  config,
  doctor,
  doctorRunning,
  onRefresh,
}: {
  agent: string;
  backends: BackendStatus[];
  config?: RuntimeConfigResponse;
  doctor?: SystemDoctorResponse;
  doctorRunning: boolean;
  onRefresh: () => void;
}): React.JSX.Element {
  const visibleBackends = backends.filter((backend) => isVisibleAgent(backend.id));
  const features = useGatewayFeatures();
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
            <p>Runtime configuration and local storage for this Workbench.</p>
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

        <React.Suspense fallback={null}><BackupSettings enabled={features.backup === 1} live={features.backupProgress === 1} agent={agent} token={token} /></React.Suspense>
        <VoiceSettings features={features} />
        {features.capture === 1 && <React.Suspense fallback={null}><CapturePanel token={token} /></React.Suspense>}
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

const root = createRoot(document.getElementById("root")!);
root.render(
  <React.StrictMode>
    {mobile && !token ? <MobileLogin /> : <App />}
  </React.StrictMode>,
);
