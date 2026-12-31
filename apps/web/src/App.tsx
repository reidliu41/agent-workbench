import type {
  ActivityEntry,
  AgentEvent,
  BackendStatus,
  BrainstormParticipantId,
  DeleteNativeCliSessionResponse,
  DirectoryBrowserResponse,
  MoveSessionBoardRequest,
  NativeCliBackendId,
  NativeCliSession,
  NativeCliSessionListResponse,
  PullStart,
  RuntimeConfigResponse,
  ServerMessage,
  SessionBoardState,
  SessionCustomization,
  SystemDoctorResponse,
  Task,
} from "@agent-workbench/protocol";
import { matchesSessionTags } from "@agent-workbench/protocol";
import { Alert, Spinner } from "@madronis/react";
import { useTheme } from "@madronis/themes";
import React, { useEffect, useRef, useState } from "react";
import { apiFetch, getToken, isAuthError } from "./auth";
import { notifyBoardMove } from "./boardMoves";
import { SessionNotesPanel } from "./components/SessionNotesPanel";
import { BrainstormInspector } from "./features/brainstorm/BrainstormInspector";
import { BrainstormPanel } from "./features/brainstorm/BrainstormPanel";
import { SettingsWorkspace } from "./features/settings/SettingsWorkspace";
import { openSocket } from "./gatewayAuth";
import { HandoffCenter } from "./HandoffCenter";
import { NewSessionDialog, type NewSessionOptions } from "./NewSessionDialog";
import ProjectBrowser from "./ProjectBrowser";
import { linkPull } from "./pulls/api";
import { passPrompt } from "./pulls/session";
import {
  SessionActionsMenu,
  type SessionMenuAnchor,
  type SessionMenuHandler,
} from "./SessionActions";
import { ActivityButton, SessionActivityProvider } from "./SessionActivity";
import { SessionBoard } from "./SessionBoard";
import { useSessionCardDetails } from "./SessionCardDetails";
import { SessionPane } from "./SessionPane";
import {
  taskMatchesRoute as matchesTaskRoute,
  nativeSessionKey,
  paneMatchesActivity,
  planActivityOpen,
  sameAgentProfile,
  sessionMatchesIdentity,
  taskMatchesSession,
} from "./sessionIdentity";
import { Sidebar } from "./shell/Sidebar";
import { WorkspaceCommandPalette } from "./shell/WorkspaceCommandPalette";
import { TagEditor } from "./TagEditor";
import { ThemeToggle } from "./theme/ThemeToggle";
import { useProjectCatalogs } from "./useProjectCatalogs";
import { useSessionOrganization } from "./useSessionOrganization";
import { useSessionSearch } from "./useSessionSearch";
import { useWorkspaceNavigation, type WorkspaceView } from "./useWorkspaceNavigation";

const NativeTerminalWorkspace = React.lazy(() => import("./NativeTerminalWorkspace"));
const SessionGraph = React.lazy(() => import("./SessionGraph"));
const PullWorkspace = React.lazy(() => import("./pulls/Workspace"));
const LinkDialog = React.lazy(() =>
  import("./pulls/Dialogs").then((m) => ({ default: m.PullInput })),
);

// Open panels are remembered per native session, which survives task re-creation.
function panelKey(task: Task): string {
  return nativeSessionKey(task.backendId, task.agentSessionId ?? task.id, task.agentSessionProfile);
}

const token = getToken();

function sessionPageUrl(session: NativeCliSession): string {
  const url = new URL(window.location.pathname, window.location.origin);
  url.searchParams.set("backend", session.backendId);
  url.searchParams.set("session", session.id);
  if (session.profile) url.searchParams.set("profile", session.profile);
  return url.href;
}

// Browsers only permit window.open during the click that starts the request,
// so the tab is reserved before the asynchronous session ID arrives. The
// opener link is cut so the reserved tab cannot reach back into this page, and
// the placeholder stays text-only until the session URL replaces it.
function reserveSessionTab(): {
  open: (url: string) => boolean;
  close: () => void;
} {
  const tab = window.open("about:blank", "_blank");
  if (!tab) {
    throw new Error(
      'The browser blocked the new tab. Allow pop-ups or uncheck "Open in new tab" and try again.',
    );
  }
  tab.opener = null;
  const placeholder = tab.document;
  placeholder.title = "Opening session...";
  const body = placeholder.body;
  if (body) body.textContent = placeholder.title;
  const pending = (): boolean => {
    try {
      return !tab.closed && tab.document === placeholder;
    } catch {
      return false; // The tab navigated to another origin.
    }
  };
  return {
    open(url: string): boolean {
      if (!pending()) return false;
      tab.location.replace(url);
      return true;
    },
    close(): void {
      if (pending()) tab.close();
    },
  };
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  let response: Response;
  try {
    response = await apiFetch(path, { ...init, headers }, token);
  } catch (error) {
    throw new Error(networkErrorMessage(error));
  }

  if (!response.ok) {
    const text = await response.text();
    throw Object.assign(new Error(errorMessageFromResponse(text, response.statusText)), {
      status: response.status,
    });
  }

  if (response.status === 204) {
    return undefined as T;
  }
  return response.json() as Promise<T>;
}

export function networkErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return [
    "Cannot reach the Mad Fleet View server.",
    "",
    "The web page is loaded, but the API request failed before the server responded. If you are using SSH port forwarding, this usually means the Mad Fleet View server process stopped or the forwarded port is pointing at the wrong host/port.",
    "",
    "Restart with `npm run serve -- --host 127.0.0.1 --port 3031`, then reload this page.",
    message ? `Browser error: ${message}` : undefined,
  ]
    .filter(Boolean)
    .join("\n");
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

const loadSessionBoard = (backendId: string, signal?: AbortSignal) =>
  api<SessionBoardState>(`/api/session-board?backendId=${encodeURIComponent(backendId)}`, {
    signal,
  });
const moveSessionBoard = (move: MoveSessionBoardRequest) =>
  api<SessionBoardState>("/api/session-board", { method: "PATCH", body: JSON.stringify(move) });
async function placeSession(move: MoveSessionBoardRequest): Promise<void> {
  const board = await moveSessionBoard(move);
  notifyBoardMove(move.backendId, board);
}
const browseSessionDirectories = (path?: string, signal?: AbortSignal, allowMissing = false) => {
  const suffix = allowMissing ? "&allowMissing=1" : "";
  const query = path ? `?path=${encodeURIComponent(path)}${suffix}` : "";
  return api<DirectoryBrowserResponse>(`/api/filesystem/directories${query}`, { signal });
};

export function mergeAgentEvents(current: AgentEvent[], incoming: AgentEvent[]): AgentEvent[] {
  const unique = new Map<string, AgentEvent>();
  for (const event of [...current, ...incoming]) unique.set(JSON.stringify(event), event);
  return [...unique.values()].sort((left, right) => {
    const difference = Date.parse(left.timestamp) - Date.parse(right.timestamp);
    return Number.isNaN(difference) ? left.timestamp.localeCompare(right.timestamp) : difference;
  });
}

export function App(): React.JSX.Element {
  const navigation = useWorkspaceNavigation();
  const { backendId, view, sessionId, profile, tags: selectedTags } = navigation.route;
  const organization = useSessionOrganization(backendId, token);
  const sidebarCards = useSessionCardDetails("sidebar", backendId);
  const boardCards = useSessionCardDetails("board", backendId);
  const { mode, setMode } = useTheme();
  const [commandOpen, setCommandOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [tagEditor, setTagEditor] = useState<{ session?: NativeCliSession }>();
  const [backends, setBackends] = useState<BackendStatus[]>([]);
  const [sessions, setSessions] = useState<NativeCliSession[]>([]);
  const [sessionMenu, setSessionMenu] = useState<
    SessionMenuAnchor & { backendId: string; sessionId: string }
  >();
  const [selectedTask, setSelectedTask] = useState<Task>();
  const [splitTask, setSplitTask] = useState<Task>();
  const [openingSplit, setOpeningSplit] = useState(false);
  const [splitChooser, setSplitChooser] = useState(false);
  const [activePane, setActivePane] = useState<"primary" | "split">("primary");
  const splitVersion = useRef(0);
  const projectCatalog = useProjectCatalogs(view === "projects" || splitChooser, token);
  const { search } = navigation.ui;
  const setSearch = navigation.setSearch;
  const sessionSearch = useSessionSearch(sessions, search);
  const [loading, setLoading] = useState(false);
  const [catalogBackendId, setCatalogBackendId] = useState<string>();
  const catalogLoaded = catalogBackendId === backendId;
  const [openingId, setOpeningId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [creationWarning, setCreationWarning] = useState<{
    backendId: string;
    sessionId: string;
    message: string;
  }>();
  const [error, setError] = useState<string>();
  const [folderDialog, setFolderDialog] = useState<
    false | { agent: string; path?: string; pull?: PullStart }
  >(false);
  const [linkSession, setLinkSession] = useState<NativeCliSession>();
  const returnView = navigation.route.returnView;
  const viewBeforeBoard = useRef<"session" | "settings" | "graph" | "projects" | "prs">(
    returnView === "settings" ||
      returnView === "graph" ||
      returnView === "projects" ||
      returnView === "prs"
      ? returnView
      : "session",
  );
  const viewBeforeGraph = useRef<"session" | "settings" | "board" | "projects" | "prs">(
    returnView === "settings" ||
      returnView === "board" ||
      returnView === "projects" ||
      returnView === "prs"
      ? returnView
      : "session",
  );
  const [graphSessionToAdd, setGraphSessionToAdd] = useState<string>();
  const [runtimeConfig, setRuntimeConfig] = useState<RuntimeConfigResponse>();
  const [doctor, setDoctor] = useState<SystemDoctorResponse>();
  const [doctorRunning, setDoctorRunning] = useState(false);
  const [brainstormEvents, setBrainstormEvents] = useState<AgentEvent[]>([]);
  const [brainstormParticipants, setBrainstormParticipants] = useState<BrainstormParticipantId[]>(
    [],
  );
  const [brainstormNotes, setBrainstormNotes] = useState(false);
  const brainstormListRef = useRef<HTMLDivElement>(null);
  const selectionVersion = useRef(0);
  const listVersion = useRef(0);
  const refreshSessionsInFlight = useRef<{ backendId: string; version: number } | undefined>(
    undefined,
  );
  const sessionPollingBlocked = useRef(false);
  const openingRef = useRef<string | undefined>(undefined);
  const attemptedRestore = useRef<string | undefined>(undefined);
  const selectedTaskRef = useRef<Task | undefined>(selectedTask);
  selectedTaskRef.current = selectedTask;

  function setView(next: WorkspaceView): void {
    navigation.navigate({
      view: next,
      returnView: (next === "board" || next === "graph") && view !== "session" ? view : undefined,
    });
  }
  function setSelectedTags(next: string[] | ((current: string[]) => string[])): void {
    navigation.navigate(
      { tags: typeof next === "function" ? next(navigation.getRoute().tags) : next },
      { replace: true },
    );
  }

  useEffect(() => {
    void api<BackendStatus[]>("/api/backends")
      .then(setBackends)
      .catch((failure: unknown) => setError(String(failure)));
  }, []);
  useEffect(() => {
    const pop = (): void => {
      setSessionMenu(undefined);
      setTagEditor(undefined);
      setFolderDialog(false);
      setGraphSessionToAdd(undefined);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  const navEntryId = navigation.entryId;
  useEffect(() => {
    void navEntryId;
    setError(undefined);
  }, [navEntryId]);
  const setSelectedTagsRef = useRef(setSelectedTags);
  setSelectedTagsRef.current = setSelectedTags;
  useEffect(() => {
    if (
      organization.loaded &&
      selectedTags.some((id) => !organization.graph.tags.some((tag) => tag.id === id))
    ) {
      setSelectedTagsRef.current((current) =>
        current.filter((id) => organization.graph.tags.some((tag) => tag.id === id)),
      );
    }
  }, [organization.loaded, organization.graph.tags, selectedTags]);

  const refreshSettingsRef = useRef(refreshSettings);
  refreshSettingsRef.current = refreshSettings;
  useEffect(() => {
    if (view === "board") {
      viewBeforeBoard.current =
        returnView === "settings" ||
        returnView === "graph" ||
        returnView === "projects" ||
        returnView === "prs"
          ? returnView
          : "session";
    }
    if (view === "graph") {
      viewBeforeGraph.current =
        returnView === "settings" ||
        returnView === "board" ||
        returnView === "projects" ||
        returnView === "prs"
          ? returnView
          : "session";
    }
    if (view === "settings") {
      void refreshSettingsRef.current();
    }
  }, [view, returnView]);

  const navigateRef = useRef(navigation.navigate);
  navigateRef.current = navigation.navigate;
  const openSessionRef = useRef(openSession);
  openSessionRef.current = openSession;
  useEffect(() => {
    if (view !== "session") {
      attemptedRestore.current = undefined;
      return;
    }
    if (!sessionId || !catalogLoaded) {
      return;
    }
    const key = nativeSessionKey(backendId, sessionId, profile);
    if (openingRef.current === key || attemptedRestore.current === key) {
      return;
    }
    const task = selectedTaskRef.current;
    if (matchesTaskRoute(task, backendId, sessionId, profile)) {
      return;
    }
    attemptedRestore.current = key;
    const session = sessions.find((item) =>
      sessionMatchesIdentity(item, backendId, sessionId, profile),
    );
    if (!session) {
      navigateRef.current({ sessionId: undefined, profile: undefined }, { replace: true });
      return;
    }
    void openSessionRef.current(session, true);
  }, [view, sessionId, sessions, catalogLoaded, backendId, profile]);

  const refreshSessionsRef = useRef(refreshSessions);
  refreshSessionsRef.current = refreshSessions;
  useEffect(() => {
    selectionVersion.current++;
    openingRef.current = undefined;
    attemptedRestore.current = undefined;
    setSelectedTask(undefined);
    setOpeningId(undefined);
    setError(undefined);
    setSessions([]);
    setCatalogBackendId(undefined);
    setSessionMenu(undefined);
    setGraphSessionToAdd(undefined);
    setTagEditor(undefined);
    setFolderDialog(false);
    try {
      window.localStorage.setItem("agent-workbench-native-backend", backendId);
    } catch {
      /* Keep navigation usable when browser storage is unavailable. */
    }
    sessionPollingBlocked.current = false;
    void refreshSessionsRef.current();
    const poll = (): void => {
      if (!sessionPollingBlocked.current && document.visibilityState === "visible") {
        void refreshSessionsRef.current(false, true);
      }
    };
    const timer = window.setInterval(poll, 10_000);
    const onFocus = (): void => {
      poll();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      listVersion.current += 1;
    };
  }, [backendId]);

  const updateSelectedTaskRef = useRef(updateSelectedTask);
  updateSelectedTaskRef.current = updateSelectedTask;
  const selectedBrainstormId =
    selectedTask?.backendId === "brainstorm-mix" ? selectedTask.id : undefined;
  useEffect(() => {
    const task = selectedTaskRef.current;
    if (!selectedBrainstormId || !task || task.id !== selectedBrainstormId) {
      return;
    }
    let disposed = false;
    const controller = new AbortController();
    setBrainstormEvents([]);
    setBrainstormNotes(false);
    setBrainstormParticipants(
      task.brainstorm?.participants.filter((participant) => participant.enabled).map((p) => p.id) ??
        [],
    );
    void api<AgentEvent[]>(`/api/tasks/${selectedBrainstormId}/events`)
      .then((events) => {
        if (!disposed) {
          setBrainstormEvents((current) => mergeAgentEvents(events, current));
        }
      })
      .catch((failure: unknown) => {
        if (!disposed) setError(failure instanceof Error ? failure.message : String(failure));
      });
    // Exchange the bearer for a single-use WebSocket ticket so the gateway
    // token never appears in a connection URL.
    void openSocket(token, "/ws", controller.signal)
      .then((socket) => {
        if (disposed) {
          socket.close();
          return;
        }
        socket.addEventListener("message", (event) => {
          let message: ServerMessage;
          try {
            message = JSON.parse(String(event.data)) as ServerMessage;
          } catch {
            return;
          }
          if (message.type === "event" && message.event?.taskId === selectedBrainstormId) {
            const nextEvent = message.event;
            setBrainstormEvents((current) => mergeAgentEvents(current, [nextEvent]));
          }
          if (message.type === "task.updated" && message.task?.id === selectedBrainstormId) {
            updateSelectedTaskRef.current(message.task);
          }
        });
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      controller.abort();
    };
  }, [selectedBrainstormId]);

  async function refreshSessions(force = false, quiet = false): Promise<void> {
    if (!force && refreshSessionsInFlight.current?.backendId === backendId) return;
    const version = ++listVersion.current;
    refreshSessionsInFlight.current = { backendId, version };
    if (!quiet) {
      setLoading(true);
    }
    try {
      const result = await api<NativeCliSessionListResponse>(
        `/api/native-sessions?backendId=${encodeURIComponent(backendId)}${force ? "&refresh=1" : ""}`,
      );
      if (version !== listVersion.current) {
        return;
      }
      setSessions(result.sessions);
      setCatalogBackendId(backendId);
    } catch (failure) {
      if (version === listVersion.current) {
        const authError = isAuthError(failure);
        if (authError) sessionPollingBlocked.current = true;
        if (!quiet || authError) {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      }
    } finally {
      if (refreshSessionsInFlight.current?.version === version) {
        refreshSessionsInFlight.current = undefined;
      }
      if (version === listVersion.current) {
        setLoading(false);
      }
    }
  }

  function changeBackend(value: string): void {
    navigation.navigate({
      backendId: value,
      sessionId: undefined,
      profile: undefined,
      stackId: undefined,
      tags: [],
      view: view === "settings" ? "session" : view,
      returnView: undefined,
    });
  }

  async function openSession(session: NativeCliSession, restoring = false): Promise<void> {
    if (taskMatchesSession(splitTask, session)) closeSplit();
    if (!restoring) {
      navigation.navigate({
        backendId: session.backendId,
        view: "session",
        sessionId: session.id,
        profile: session.profile,
        returnView: undefined,
      });
    }
    const task = selectedTaskRef.current;
    if (taskMatchesSession(task, session)) return;
    const key = nativeSessionKey(session.backendId, session.id, session.profile);
    if (openingRef.current === key) return;
    openingRef.current = key;
    attemptedRestore.current = key;
    const version = ++selectionVersion.current;
    setSelectedTask(undefined);
    setOpeningId(session.id);
    setError(undefined);
    try {
      const opened = await api<Task>("/api/native-sessions/open", {
        method: "POST",
        body: JSON.stringify(
          ["codex", "claude", "opencode", "hermes"].includes(session.backendId)
            ? { backendId: session.backendId, sessionId: session.id, profile: session.profile }
            : { backendId: session.backendId, taskId: session.taskId },
        ),
      });
      const current = navigation.getRoute();
      if (
        version !== selectionVersion.current ||
        current.view !== "session" ||
        current.backendId !== session.backendId ||
        (current.sessionId !== session.id && current.sessionId !== session.taskId) ||
        !sameAgentProfile(session.backendId, current.profile, session.profile) ||
        !sameAgentProfile(session.backendId, opened.agentSessionProfile, session.profile)
      ) {
        return;
      }
      setSelectedTask(opened);
      navigation.navigate({ sessionId: session.id }, { replace: true });
    } catch (failure) {
      const current = navigation.getRoute();
      if (
        version === selectionVersion.current &&
        current.view === "session" &&
        (current.sessionId === session.id || current.sessionId === session.taskId) &&
        sameAgentProfile(session.backendId, current.profile, session.profile)
      ) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      if (version === selectionVersion.current) {
        openingRef.current = undefined;
        setOpeningId(undefined);
      }
    }
  }

  async function openActivity(entry: ActivityEntry): Promise<void> {
    const plan = planActivityOpen(entry, sessions, splitTask);
    if (plan.target === "split") {
      setActivePane("split");
      setSplitChooser(false);
    } else {
      await openSession(plan.session);
      setActivePane("primary");
      setSplitChooser(false);
    }
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => {
        const panes = [...document.querySelectorAll<HTMLElement>(".session-pane")].filter((item) =>
          paneMatchesActivity(
            {
              agent: item.dataset.agent,
              sessionId: item.dataset.sessionId,
              profile: item.dataset.profile,
            },
            entry,
          ),
        );
        const pane = panes.find((item) => item.dataset.active === "true") ?? panes[0];
        if (!pane) return;
        pane.scrollIntoView({ block: "nearest", inline: "nearest" });
        pane
          .querySelector(".native-terminal-surface")
          ?.dispatchEvent(new Event("aw-show-activity"));
      }),
    );
  }

  const activity = (
    <ActivityButton
      onChange={(input) =>
        api<void>("/api/activity", { method: "PATCH", body: JSON.stringify(input) })
      }
      onOpen={(entry) => void openActivity(entry)}
      sessions={sessions}
    />
  );

  function closeSplit(): void {
    splitVersion.current++;
    setSplitTask(undefined);
    setOpeningSplit(false);
    setSplitChooser(false);
    setActivePane("primary");
  }

  async function openSplitSession(session: NativeCliSession): Promise<void> {
    const primary = selectedTaskRef.current;
    if (!primary || primary.backendId === "brainstorm-mix") {
      setError("Open an agent session before choosing a comparison.");
      return;
    }
    const same = (task: Task | undefined) => taskMatchesSession(task, session);
    if (same(primary)) {
      setError("That session is already open in the primary pane.");
      return;
    }
    if (same(splitTask)) {
      setActivePane("split");
      setSplitChooser(false);
      navigation.navigate({ view: "session" });
      return;
    }
    const version = ++splitVersion.current;
    setOpeningSplit(true);
    setError(undefined);
    try {
      const opened = await api<Task>("/api/native-sessions/open", {
        method: "POST",
        body: JSON.stringify({
          backendId: session.backendId,
          sessionId: session.id,
          profile: session.profile,
        }),
      });
      if (version !== splitVersion.current) return;
      setSplitTask({ ...opened, title: session.displayName, worktreePath: session.cwd });
      setActivePane("split");
      setSplitChooser(false);
      navigation.navigate({ view: "session" });
    } catch (failure) {
      if (version === splitVersion.current) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      if (version === splitVersion.current) setOpeningSplit(false);
    }
  }

  async function createSession(
    cwd: string,
    name?: string,
    options?: NewSessionOptions,
  ): Promise<void> {
    if (creatingRef.current) return;
    creatingRef.current = true;
    const version = ++selectionVersion.current;
    const sourceEntry = navigation.getEntryId();
    setCreating(true);
    setError(undefined);
    let tab: ReturnType<typeof reserveSessionTab> | undefined;
    try {
      if (options?.openInNewTab) tab = reserveSessionTab();
      const task = await api<Task>("/api/native-sessions/open", {
        method: "POST",
        body: JSON.stringify({ backendId, cwd, createCwd: options?.createCwd || undefined }),
      });
      let customization: SessionCustomization | undefined;
      const warnings: string[] = [];
      const id = task.agentSessionId ?? task.id;
      // A PR link from the pull request workspace follows the new session.
      // biome-ignore lint/complexity/useOptionalChain: Optional chaining cannot read .pull past the false sentinel in this state.
      const pull = folderDialog && folderDialog.pull;
      if (pull) {
        try {
          await linkPull(api, {
            repo: pull.repo,
            number: pull.number,
            backendId: task.backendId,
            sessionId: id,
          });
        } catch {
          warnings.push(
            `Session created, but it could not be linked to ${pull.repo} #${pull.number}. Use Link PR to retry.`,
          );
        }
      }
      // Hand the confirmed prompt only to the freshly created task. It is
      // consumed before any paste and never enters navigation URLs.
      // biome-ignore lint/complexity/useOptionalChain: Optional chaining cannot read .prompt past the false sentinel in this state.
      if (options?.prompt !== undefined && !(pull && pull.prompt)) {
        passPrompt(id, options.prompt);
      }
      if (name) {
        try {
          customization = await api<SessionCustomization>("/api/native-sessions/customization", {
            method: "PATCH",
            body: JSON.stringify({
              backendId: task.backendId,
              sessionId: task.agentSessionId ?? task.id,
              name,
            }),
          });
          listVersion.current++;
        } catch (failure) {
          const message = failure instanceof Error ? failure.message : String(failure);
          warnings.push(
            `Session created, but its name could not be saved. Use Rename to try again. ${message}`,
          );
        }
      }
      if (options && options.column !== "todo") {
        try {
          await placeSession({
            backendId: task.backendId,
            sessionId: id,
            column: options.column,
          });
        } catch {
          warnings.push(
            "Session created, but its board column could not be confirmed. Check Board to move it.",
          );
        }
      }
      if (version !== selectionVersion.current || navigation.getEntryId() !== sourceEntry) return;
      const opened = { ...task, title: customization?.name || task.title };
      const openToRight = Boolean(
        options?.openToRight &&
          selectedTaskRef.current &&
          selectedTaskRef.current.backendId !== "brainstorm-mix",
      );
      const createdSession: NativeCliSession = {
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
        profile: task.agentSessionProfile,
      };
      setFolderDialog(false);
      if (!options?.openInNewTab || openToRight) {
        if (openToRight) {
          splitVersion.current++;
          setSplitTask(opened);
          setActivePane("split");
          navigation.navigate({ view: "session" });
          if (warnings.length) setError(warnings.join(" "));
        } else {
          setSelectedTask(opened);
          setCreationWarning(
            warnings.length
              ? { backendId: task.backendId, sessionId: id, message: warnings.join(" ") }
              : undefined,
          );
          navigation.navigate({
            backendId: task.backendId,
            view: "session",
            sessionId: id,
            profile: task.agentSessionProfile,
            returnView: undefined,
          });
        }
      }
      if (tab) {
        const openedInTab = tab.open(sessionPageUrl(createdSession));
        tab = undefined;
        if (!openToRight && !openedInTab) {
          setError(
            "Session created. The new tab was closed or changed. Open the session from Sessions.",
          );
        } else if (!openToRight && warnings.length) {
          setError(warnings.join(" "));
        }
      }
      setSessions((current) => [
        createdSession,
        ...current.filter(
          (session) => session.id !== task.agentSessionId && session.taskId !== task.id,
        ),
      ]);
      void refreshSessions(true, true);
    } finally {
      tab?.close();
      creatingRef.current = false;
      setCreating(false);
    }
  }

  function updateSelectedTask(task: Task): void {
    setSelectedTask((current) => (current?.id === task.id ? task : current));
  }

  async function saveNotes(notes: string): Promise<Task> {
    const task = selectedTaskRef.current;
    if (!task) {
      throw new Error("Select a session first.");
    }
    const updated = await api<Task>(`/api/sessions/${task.id}`, {
      method: "PATCH",
      body: JSON.stringify({ notes }),
    });
    updateSelectedTask(updated);
    return updated;
  }

  async function saveTaskNotes(task: Task, notes: string): Promise<Task> {
    const updated = await api<Task>(`/api/sessions/${task.id}`, {
      method: "PATCH",
      body: JSON.stringify({ notes }),
    });
    setSelectedTask((current) => (current?.id === updated.id ? updated : current));
    setSplitTask((current) => (current?.id === updated.id ? updated : current));
    return updated;
  }

  async function refreshSettings(): Promise<void> {
    setDoctorRunning(true);
    try {
      const [config, checks] = await Promise.all([
        api<RuntimeConfigResponse>("/api/runtime/config"),
        api<SystemDoctorResponse>("/api/system/doctor"),
      ]);
      setRuntimeConfig(config);
      setDoctor(checks);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setDoctorRunning(false);
    }
  }

  const showSessionMenu: SessionMenuHandler = (session, event, surface) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const context = event.type === "contextmenu";
    setSessionMenu({
      backendId: session.backendId,
      sessionId: session.id,
      trigger: event.currentTarget,
      x: context ? event.clientX : rect.right,
      y: context ? event.clientY : rect.bottom + 5,
      alignEnd: !context,
      surface,
    });
  };

  async function saveSessionCustomization(
    session: NativeCliSession,
    patch: SessionCustomization,
  ): Promise<void> {
    const customization = await api<SessionCustomization>("/api/native-sessions/customization", {
      method: "PATCH",
      body: JSON.stringify({ backendId: session.backendId, sessionId: session.id, ...patch }),
    });
    listVersion.current++;
    setLoading(false);
    if (patch.name !== undefined) {
      setCreationWarning((current) =>
        current?.backendId === session.backendId && current.sessionId === session.id
          ? undefined
          : current,
      );
    }
    setSessions((current) =>
      current.map((item) =>
        item.backendId === session.backendId && item.id === session.id
          ? {
              ...item,
              customization,
              originalDisplayName: item.originalDisplayName ?? item.displayName,
              displayName: customization.name || item.originalDisplayName || item.displayName,
            }
          : item,
      ),
    );
  }

  async function deleteNativeSession(session: NativeCliSession): Promise<void> {
    const version = selectionVersion.current;
    const result = await api<DeleteNativeCliSessionResponse>(
      `/api/native-sessions/${session.backendId}/${encodeURIComponent(session.id)}`,
      {
        method: "DELETE",
        body: JSON.stringify({ confirmedSessionId: session.id, profile: session.profile }),
      },
    );
    const ids = new Set(result.deletedSessionIds);
    if (
      splitTask?.backendId === session.backendId &&
      (ids.has(splitTask.agentSessionId ?? "") || result.deletedTaskIds.includes(splitTask.id)) &&
      (session.backendId !== "hermes" || splitTask.agentSessionProfile === session.profile)
    ) {
      closeSplit();
    }
    listVersion.current++;
    setLoading(false);
    setSessions((current) =>
      current.filter((item) => item.backendId !== session.backendId || !ids.has(item.id)),
    );
    const selected = selectedTaskRef.current;
    if (
      (selected?.backendId === session.backendId &&
        (ids.has(selected.agentSessionId ?? "") || result.deletedTaskIds.includes(selected.id))) ||
      (version === selectionVersion.current && openingId && ids.has(openingId))
    ) {
      selectionVersion.current++;
      setSelectedTask(undefined);
      selectedTaskRef.current = undefined;
      setOpeningId(undefined);
    }
    const current = navigation.getRoute();
    if (
      current.backendId === session.backendId &&
      current.sessionId &&
      (ids.has(current.sessionId) || result.deletedTaskIds.includes(current.sessionId))
    ) {
      navigation.navigate({ sessionId: undefined }, { replace: true });
    }
    setError(result.warning);
    void organization.refresh();
  }

  const visibleSessions = [...sessionSearch].sort(
    (left, right) =>
      Number(Boolean(right.customization?.pinned)) - Number(Boolean(left.customization?.pinned)),
  );
  const boardSessions = visibleSessions.filter((session) =>
    matchesSessionTags(session.id, organization.graph.sessionTags, selectedTags),
  );
  const menuSession = sessionMenu
    ? sessions.find(
        (session) =>
          session.backendId === sessionMenu.backendId && session.id === sessionMenu.sessionId,
      )
    : undefined;
  const selectedSession = selectedTask
    ? sessions.find((session) =>
        sessionMatchesIdentity(
          session,
          selectedTask.backendId,
          selectedTask.agentSessionId ?? selectedTask.id,
          selectedTask.agentSessionProfile,
        ),
      )
    : undefined;
  const selectedTaskMatchesRoute = Boolean(
    sessionId && matchesTaskRoute(selectedTask, backendId, sessionId, profile),
  );
  const activeTask = view !== "session" || selectedTaskMatchesRoute ? selectedTask : undefined;
  const restoringSession = Boolean(
    view === "session" && sessionId && !selectedTaskMatchesRoute && !error,
  );
  const notes = <SessionNotesPanel key={selectedTask?.id} onSave={saveNotes} task={selectedTask} />;
  const routeSession =
    catalogLoaded && sessionId
      ? sessions.find((session) => sessionMatchesIdentity(session, backendId, sessionId, profile))
      : undefined;
  const routeTitle =
    routeSession?.displayName ?? (selectedTaskMatchesRoute ? selectedTask?.title : undefined);
  const tabTitle =
    view === "session"
      ? routeTitle
      : {
          settings: "Settings",
          graph: "Graph",
          board: "Board",
          projects: "Projects",
          prs: "Pull requests",
        }[view];

  useEffect(() => {
    document.title = tabTitle?.trim() ? `${tabTitle.trim()} · Agent Workbench` : "Agent Workbench";
  }, [tabTitle]);

  const workspace = (
    <main className={`app-shell native-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      {sidebarCollapsed ? (
        <button
          aria-label="Show sidebar"
          className="secondary compact-button sidebar-restore-button"
          onClick={() => setSidebarCollapsed(false)}
          title="Show sidebar"
          type="button"
        >
          Sessions
        </button>
      ) : (
        <Sidebar
          activitySlot={activity}
          backendId={backendId}
          backends={backends}
          creating={creating}
          loading={loading}
          onChangeBackend={changeBackend}
          onNewSession={() => setFolderDialog({ agent: backendId })}
          onOpenCommandPalette={() => setCommandOpen(true)}
          onOpenSession={(session) => void openSession(session)}
          onRefreshSessions={() => {
            sessionPollingBlocked.current = false;
            setError(undefined);
            void refreshSessions(true);
          }}
          onSaveSession={saveSessionCustomization}
          onSearchChange={setSearch}
          onSelectView={(next) => {
            if (next !== view) {
              if (next === "board" && view !== "board") viewBeforeBoard.current = view;
              if (next === "graph" && view !== "graph") viewBeforeGraph.current = view;
              setView(next);
            } else if (next === "graph") setView(viewBeforeGraph.current);
            else if (next === "board") setView(viewBeforeBoard.current);
            else setView("session");
          }}
          onSessionMenu={showSessionMenu}
          openingId={openingId}
          organizationGraph={organization.graph}
          search={search}
          sessionId={sessionId}
          sidebarCards={sidebarCards}
          themeSlot={<ThemeToggle />}
          view={view}
          visibleSessions={visibleSessions}
        />
      )}

      <section className="native-main-panel">
        {error ? <Alert description={error} tone="danger" /> : null}
        {view === "session" &&
        creationWarning?.backendId === backendId &&
        creationWarning.sessionId === sessionId ? (
          <Alert description={creationWarning.message} tone="warning" />
        ) : null}
        {view === "settings" ? (
          <SettingsWorkspace
            backends={backends}
            config={runtimeConfig}
            doctor={doctor}
            agent={backendId}
            doctorRunning={doctorRunning}
            onRefresh={() => void refreshSettings()}
            token={token}
          />
        ) : null}
        {view === "board" ? (
          <SessionBoard
            backendId={backendId}
            backendName={backends.find((backend) => backend.id === backendId)?.name ?? backendId}
            cardDetails={boardCards}
            key={backendId}
            loading={loading || !catalogLoaded}
            onLoad={loadSessionBoard}
            onManageTags={() => {
              organization.clearError();
              setTagEditor({});
            }}
            onMove={moveSessionBoard}
            onOpen={(session) => void openSession(session)}
            onSessionMenu={showSessionMenu}
            onTagsChange={setSelectedTags}
            onViewStack={(id) =>
              navigation.navigate({ stackId: id, view: "graph", returnView: "board" })
            }
            onViewportChange={(viewport) => navigation.saveBoardViewport(backendId, viewport)}
            restoreKey={navigation.entryId}
            selectedTags={selectedTags}
            sessionTags={organization.graph.sessionTags}
            sessions={boardSessions}
            stacks={organization.graph.stacks}
            tags={organization.graph.tags}
            tagsLoaded={organization.loaded}
            viewport={navigation.ui.boards[backendId]}
          />
        ) : null}
        {view === "graph" ? (
          <React.Suspense
            fallback={
              <div className="empty flex items-center gap-2 p-6">
                <Spinner label="Loading Graph" size="sm" />
                <span>Loading Graph…</span>
              </div>
            }
          >
            <SessionGraph
              addSessionId={graphSessionToAdd}
              backendId={backendId}
              backendName={backends.find((backend) => backend.id === backendId)?.name ?? backendId}
              key={backendId}
              onIntentHandled={() => setGraphSessionToAdd(undefined)}
              onManageTags={() => {
                organization.clearError();
                setTagEditor({});
              }}
              onOpen={(session) => void openSession(session)}
              onSessionMenu={showSessionMenu}
              onStackChange={(stackId, replace = false) => {
                if (navigation.getRoute().view === "graph") {
                  navigation.navigate({ stackId }, { replace });
                }
              }}
              onTagsChange={setSelectedTags}
              organization={organization}
              selectedTags={selectedTags}
              sessions={sessions}
              stackId={navigation.route.stackId}
              token={token}
            />
          </React.Suspense>
        ) : null}
        {view === "projects" ? (
          <ProjectBrowser
            error={projectCatalog.error}
            loading={projectCatalog.loading}
            onOpen={(session) => void openSession(session)}
            onRefresh={projectCatalog.refresh}
            onSplit={
              activeTask && activeTask.backendId !== "brainstorm-mix"
                ? (session) => void openSplitSession(session)
                : undefined
            }
            sessions={projectCatalog.sessions}
          />
        ) : null}
        {view === "prs" ? (
          <React.Suspense fallback={<p className="empty">Loading pull requests…</p>}>
            <PullWorkspace
              agent={backendId}
              api={api}
              closeReview={() => navigation.navigate({ view: "prs", sessionId: undefined })}
              open={(session) => void openSession(session)}
              review={selectedSession}
              sessions={sessions}
              start={(pull) => setFolderDialog({ agent: pull.agent, path: pull.path, pull })}
            />
          </React.Suspense>
        ) : null}

        <div
          className="native-session-view"
          hidden={view !== "session" && !(view === "prs" && selectedSession)}
        >
          {activeTask?.backendId === "brainstorm-mix" ? (
            <div className="native-terminal-workspace">
              <section className="native-session-output">
                <header className="native-session-heading">
                  <h2>{selectedSession?.displayName ?? activeTask.title}</h2>
                </header>
                <nav className="session-tabs">
                  <button
                    className={!brainstormNotes ? "selected" : ""}
                    onClick={() => setBrainstormNotes(false)}
                    type="button"
                  >
                    Discussion
                  </button>
                  <button
                    className={brainstormNotes ? "selected" : ""}
                    onClick={() => setBrainstormNotes(true)}
                    type="button"
                  >
                    Notes
                  </button>
                </nav>
                {brainstormNotes ? (
                  notes
                ) : (
                  <BrainstormPanel
                    events={brainstormEvents}
                    onSelectedParticipantsChange={setBrainstormParticipants}
                    onSend={async (prompt, participants) => {
                      const updated = await api<Task>(`/api/sessions/${activeTask.id}/messages`, {
                        method: "POST",
                        body: JSON.stringify({ prompt, brainstormParticipants: participants }),
                      });
                      updateSelectedTask(updated);
                      return updated;
                    }}
                    panelRef={brainstormListRef}
                    selectedParticipantIds={brainstormParticipants}
                    task={activeTask}
                  />
                )}
              </section>
              <aside className="native-session-input">
                <BrainstormInspector
                  events={brainstormEvents}
                  selectedParticipantIds={brainstormParticipants}
                  task={activeTask}
                />
              </aside>
            </div>
          ) : activeTask ? (
            <div className={`session-panes${splitTask ? " is-split" : ""}`}>
              <SessionPane
                active={activePane === "primary"}
                onFocus={() => setActivePane("primary")}
                split={Boolean(splitTask)}
                task={
                  selectedSession
                    ? { ...activeTask, title: selectedSession.displayName }
                    : activeTask
                }
              >
                <React.Suspense
                  fallback={
                    <div className="empty flex items-center gap-2 p-6">
                      <Spinner label="Opening terminal" size="sm" />
                      <span>Opening terminal…</span>
                    </div>
                  }
                >
                  <NativeTerminalWorkspace
                    api={api}
                    key={activeTask.id}
                    onSaveSummary={saveNotes}
                    onTaskUpdated={updateSelectedTask}
                    onToggleSplit={() => {
                      if (splitTask) closeSplit();
                      else setSplitChooser(true);
                    }}
                    panelMemory={navigation.panelMemory(panelKey(activeTask))}
                    splitActive={Boolean(splitTask)}
                    task={
                      selectedSession
                        ? {
                            ...activeTask,
                            title: selectedSession.displayName,
                            worktreePath: selectedSession.cwd,
                          }
                        : activeTask
                    }
                    token={token}
                  />
                </React.Suspense>
              </SessionPane>
              {splitTask ? (
                <SessionPane
                  active={activePane === "split"}
                  onClose={closeSplit}
                  onFocus={() => setActivePane("split")}
                  split
                  task={splitTask}
                >
                  <React.Suspense
                    fallback={<p className="session-pane-loading">Loading comparison…</p>}
                  >
                    <NativeTerminalWorkspace
                      api={api}
                      key={splitTask.id}
                      onSaveSummary={(summary) => saveTaskNotes(splitTask, summary)}
                      onTaskUpdated={(updated) =>
                        setSplitTask((current) =>
                          current?.id === updated.id
                            ? { ...updated, title: current.title }
                            : current,
                        )
                      }
                      onToggleSplit={closeSplit}
                      panelMemory={navigation.panelMemory(panelKey(splitTask))}
                      splitActive
                      task={splitTask}
                      token={token}
                    />
                  </React.Suspense>
                </SessionPane>
              ) : null}
            </div>
          ) : (
            <section className="native-session-empty">
              <h2>
                {openingId
                  ? "Opening session…"
                  : restoringSession
                    ? "Restoring session…"
                    : "Choose a session"}
              </h2>
              {openingId || restoringSession ? (
                <p>Reconnecting to the selected session.</p>
              ) : (
                <>
                  <p>Select a saved session on the left to resume it, or start a new one.</p>
                  <button
                    disabled={creating}
                    onClick={() => setFolderDialog({ agent: backendId })}
                    type="button"
                  >
                    New session
                  </button>
                  <small>Choose a working directory before starting.</small>
                </>
              )}
            </section>
          )}
        </div>
      </section>

      {sessionMenu && menuSession ? (
        <SessionActionsMenu
          anchor={sessionMenu}
          detailsExpanded={
            sessionMenu.surface
              ? (sessionMenu.surface === "sidebar" ? sidebarCards : boardCards).isExpanded(
                  menuSession.id,
                )
              : undefined
          }
          key={`${sessionMenu.backendId}:${sessionMenu.sessionId}:${sessionMenu.surface ?? "graph"}`}
          loadBoard={loadSessionBoard}
          newTabUrl={sessionPageUrl(menuSession)}
          onMove={placeSession}
          onAddToStack={(session) => {
            if (view !== "graph") {
              viewBeforeGraph.current = view;
            }
            setGraphSessionToAdd(session.id);
            setView("graph");
            setSessionMenu(undefined);
          }}
          onClose={() => setSessionMenu(undefined)}
          onDelete={deleteNativeSession}
          onEditTags={(session) => {
            setSessionMenu(undefined);
            organization.clearError();
            setTagEditor({ session });
          }}
          onLinkPull={(session) => {
            setSessionMenu(undefined);
            setLinkSession(session);
          }}
          onSave={saveSessionCustomization}
          onToggleDetails={
            sessionMenu.surface
              ? () =>
                  (sessionMenu.surface === "sidebar" ? sidebarCards : boardCards).toggle(
                    menuSession.id,
                  )
              : undefined
          }
          session={menuSession}
        />
      ) : null}

      {tagEditor ? (
        <TagEditor
          key={tagEditor.session?.id ?? "library"}
          onClose={() => {
            setTagEditor(undefined);
            organization.clearError();
          }}
          organization={organization}
          session={tagEditor.session}
        />
      ) : null}

      {folderDialog ? (
        <NewSessionDialog
          api={api}
          backendName={
            backends.find((backend) => backend.id === folderDialog.agent)?.name ??
            folderDialog.agent
          }
          canSplit={Boolean(activeTask && activeTask.backendId !== "brainstorm-mix")}
          creating={creating}
          onBrowse={browseSessionDirectories}
          onClose={() => setFolderDialog(false)}
          onCreate={createSession}
          pull={folderDialog.pull}
        />
      ) : null}

      {linkSession ? (
        <React.Suspense fallback={null}>
          <LinkDialog api={api} close={() => setLinkSession(undefined)} session={linkSession} />
        </React.Suspense>
      ) : null}

      {splitChooser && activeTask ? (
        <div className="modal-backdrop split-chooser-backdrop">
          <section
            aria-label="Choose a session to compare"
            aria-modal="true"
            className="modal wide split-chooser"
            onKeyDown={(event) => {
              if (event.key === "Escape") setSplitChooser(false);
            }}
            role="dialog"
          >
            <header>
              <div>
                <h2>Compare sessions</h2>
                <p>Choose a session to open beside {activeTask.title}.</p>
              </div>
              <button className="secondary" onClick={() => setSplitChooser(false)} type="button">
                Close
              </button>
            </header>
            <ProjectBrowser
              error={projectCatalog.error}
              loading={projectCatalog.loading || openingSplit}
              onOpen={(session) => void openSplitSession(session)}
              onRefresh={projectCatalog.refresh}
              sessions={projectCatalog.sessions.filter(
                (session) =>
                  !sessionMatchesIdentity(
                    session,
                    activeTask.backendId,
                    activeTask.agentSessionId ?? activeTask.id,
                    activeTask.agentSessionProfile,
                  ),
              )}
            />
          </section>
        </div>
      ) : null}

      <WorkspaceCommandPalette
        onNewSession={() => setFolderDialog({ agent: backendId })}
        onOpenChange={setCommandOpen}
        onSelectSession={(session) => void openSession(session)}
        onSelectView={setView}
        onToggleSidebar={() => setSidebarCollapsed((current) => !current)}
        onToggleTheme={() =>
          setMode(mode === "dark" ? "light" : mode === "light" ? "system" : "dark")
        }
        open={commandOpen}
        sessions={sessions}
      />

      <HandoffCenter backendId={backendId} token={token} />
    </main>
  );

  return (
    <SessionActivityProvider backendId={backendId} token={token}>
      {workspace}
    </SessionActivityProvider>
  );
}
