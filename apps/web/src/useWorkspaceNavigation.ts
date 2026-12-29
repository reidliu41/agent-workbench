import type { SessionBoardColumn } from "@agent-workbench/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { stripTokenFromUrl } from "./auth";

export type WorkspaceView = "session" | "settings" | "board" | "graph" | "projects" | "prs";
export interface WorkspaceRoute {
  backendId: string;
  view: WorkspaceView;
  sessionId?: string;
  profile?: string;
  stackId?: string;
  tags: string[];
  returnView?: WorkspaceView;
}
export interface BoardViewport {
  left: number;
  columns: Partial<Record<SessionBoardColumn, number>>;
}
interface WorkspaceUI {
  search: string;
  boards: Record<string, BoardViewport>;
}
interface HistoryEntry {
  id: string;
  ui: WorkspaceUI;
}
const stateKey = "agentWorkbenchNavigation";
const backendIds = [
  "codex",
  "claude",
  "opencode",
  "hermes",
  "gemini",
  "gemini-acp",
  "qwen",
  "copilot",
  "brainstorm-mix",
] as const;
let sequence = 0;
const newId = () => `${Date.now().toString(36)}-${++sequence}`;
const NAVIGATION_SNAPSHOT_LIMIT = 100;

export function rememberNavigationSnapshot<T>(
  snapshots: Map<string, T>,
  id: string,
  value: T,
): void {
  snapshots.set(id, value);
  while (snapshots.size > NAVIGATION_SNAPSHOT_LIMIT) {
    const oldest = snapshots.keys().next().value;
    if (oldest === undefined) break;
    snapshots.delete(oldest);
  }
}

function allowedBackend(value: string | null | undefined): string | undefined {
  return value && (backendIds as readonly string[]).includes(value) ? value : undefined;
}

function readStoredBackend(): string {
  try {
    // Treat browser storage as untrusted and fall back to the default agent.
    return allowedBackend(window.localStorage.getItem("agent-workbench-native-backend")) ?? "codex";
  } catch {
    return "codex";
  }
}

function readRoute(): WorkspaceRoute {
  const params = new URL(window.location.href).searchParams;
  const backend = params.get("backend");
  const view = params.get("view"),
    previous = params.get("returnView");
  return {
    backendId: allowedBackend(backend) ?? readStoredBackend(),
    view:
      view === "settings" ||
      view === "board" ||
      view === "graph" ||
      view === "projects" ||
      view === "prs"
        ? view
        : "session",
    sessionId: params.get("session") || undefined,
    profile: params.get("profile") || undefined,
    stackId: params.get("stack") || undefined,
    tags: [...new Set((params.get("tags") ?? "").split(",").filter(Boolean).slice(0, 100))],
    returnView:
      previous === "settings" ||
      previous === "board" ||
      previous === "graph" ||
      previous === "projects" ||
      previous === "prs"
        ? previous
        : undefined,
  };
}
function routeUrl(route: WorkspaceRoute): URL {
  const url = new URL(stripTokenFromUrl(window.location.href));
  url.searchParams.set("backend", route.backendId);
  const values = {
    view: route.view === "session" ? undefined : route.view,
    session: route.sessionId,
    profile: route.profile,
    stack: route.stackId,
    tags: route.tags.join(",") || undefined,
    returnView: route.view === "board" || route.view === "graph" ? route.returnView : undefined,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  return url;
}
function initialEntry(): HistoryEntry {
  const saved = window.history.state?.[stateKey] as HistoryEntry | undefined;
  return saved?.id && saved.ui && typeof saved.ui.search === "string" && saved.ui.boards
    ? saved
    : { id: newId(), ui: { search: "", boards: {} } };
}
function saveEntry(entry: HistoryEntry, url = window.location.href): void {
  window.history.replaceState(
    { ...window.history.state, [stateKey]: entry },
    "",
    stripTokenFromUrl(url),
  );
}

export function useWorkspaceNavigation() {
  const [route, setRoute] = useState(readRoute);
  const [entry] = useState(initialEntry);
  const current = useRef({ route, entry });
  const snapshots = useRef(new Map([[entry.id, entry.ui]]));
  const [, renderUI] = useState(0);

  useEffect(() => {
    // Keep the initial backend explicit even if another tab changes its preference.
    saveEntry(current.current.entry, routeUrl(current.current.route).href);
    const persist = () => saveEntry(current.current.entry);
    const visibility = () => {
      if (document.visibilityState === "hidden") persist();
    };
    const pop = () => {
      const target = initialEntry();
      target.ui = snapshots.current.get(target.id) ?? target.ui;
      current.current = { route: readRoute(), entry: target };
      rememberNavigationSnapshot(snapshots.current, target.id, target.ui);
      saveEntry(target);
      setRoute(current.current.route);
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("pagehide", persist);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("pagehide", persist);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  const navigate = useCallback(
    (patch: Partial<WorkspaceRoute>, options: { replace?: boolean } = {}) => {
      const next = { ...current.current.route, ...patch };
      const url = routeUrl(next);
      if (url.href === window.location.href) return;
      saveEntry(current.current.entry);
      const target: HistoryEntry = {
        id: options.replace ? current.current.entry.id : newId(),
        ui: current.current.entry.ui,
      };
      window.history[options.replace ? "replaceState" : "pushState"](
        { ...window.history.state, [stateKey]: target },
        "",
        url,
      );
      rememberNavigationSnapshot(snapshots.current, target.id, target.ui);
      current.current = { route: next, entry: target };
      setRoute(next);
    },
    [],
  );
  const setSearch = useCallback((search: string) => {
    const target = current.current.entry;
    target.ui = { ...target.ui, search };
    rememberNavigationSnapshot(snapshots.current, target.id, target.ui);
    renderUI((value) => value + 1);
  }, []);
  const saveBoardViewport = useCallback((backendId: string, viewport: BoardViewport) => {
    if (current.current.route.view !== "board" || current.current.route.backendId !== backendId)
      return;
    const target = current.current.entry;
    target.ui = { ...target.ui, boards: { ...target.ui.boards, [backendId]: viewport } };
    rememberNavigationSnapshot(snapshots.current, target.id, target.ui);
  }, []);
  const getRoute = useCallback(() => current.current.route, []);
  const getEntryId = useCallback(() => current.current.entry.id, []);
  return {
    route,
    navigate,
    getRoute,
    getEntryId,
    ui: current.current.entry.ui,
    entryId: current.current.entry.id,
    setSearch,
    saveBoardViewport,
  };
}
