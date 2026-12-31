import type { PullRef, SessionBoardColumn } from "@agent-workbench/protocol";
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
export type SessionPanel = "shell" | "notes" | PullRef;
export interface PanelMemory {
  initial?: SessionPanel;
  save: (panel?: SessionPanel) => void;
}
interface WorkspaceUI {
  search: string;
  boards: Record<string, BoardViewport>;
  panels?: Record<string, SessionPanel>;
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
const PANEL_MEMORY_LIMIT = 32;
const PANEL_KEY_LIMIT = 256;
const PULL_REPO_LIMIT = 200;

function readPanel(value: unknown): SessionPanel | undefined {
  if (value === "shell" || value === "notes") {
    return value;
  }
  if (!value || typeof value !== "object" || !("repo" in value) || !("number" in value)) {
    return undefined;
  }
  const { repo, number } = value;
  if (
    typeof repo !== "string" ||
    repo.length === 0 ||
    repo.length > PULL_REPO_LIMIT ||
    typeof number !== "number" ||
    !Number.isInteger(number) ||
    number <= 0
  ) {
    return undefined;
  }
  return { repo, number };
}

// Browser history is script-writable, so remembered panels are untrusted input.
function readPanels(value: unknown): Record<string, SessionPanel> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const panels: Record<string, SessionPanel> = {};
  for (const [key, panel] of Object.entries(value).slice(0, PANEL_MEMORY_LIMIT)) {
    const valid = readPanel(panel);
    if (valid && key.length <= PANEL_KEY_LIMIT) {
      panels[key] = valid;
    }
  }
  return panels;
}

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
  if (!(saved?.id && saved.ui && typeof saved.ui.search === "string" && saved.ui.boards)) {
    return { id: newId(), ui: { search: "", boards: {} } };
  }
  const panels = readPanels(saved.ui.panels);
  return panels ? { ...saved, ui: { ...saved.ui, panels } } : saved;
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
  // Remember only the panel identity beside the existing per-tab layout. The pane
  // owns rendering, so a change never re-renders the app or writes a history entry.
  const panelMemory = useCallback(
    (key: string): PanelMemory => ({
      initial: current.current.entry.ui.panels?.[key],
      save(panel) {
        const target = current.current.entry;
        if (target.ui.panels?.[key] === panel) {
          return;
        }
        const panels = { ...target.ui.panels };
        if (panel) {
          panels[key] = panel;
        } else {
          delete panels[key];
        }
        // Keep the persisted entry small; the oldest sessions are forgotten first.
        const excess = Object.keys(panels).length - PANEL_MEMORY_LIMIT;
        for (const stale of Object.keys(panels).slice(0, excess)) delete panels[stale];
        target.ui = { ...target.ui, panels };
        rememberNavigationSnapshot(snapshots.current, target.id, target.ui);
        // The browser can snapshot this entry before pagehide, so persist it now.
        saveEntry(target);
      },
    }),
    [],
  );
  return {
    route,
    navigate,
    getRoute,
    getEntryId,
    ui: current.current.entry.ui,
    entryId: current.current.entry.id,
    setSearch,
    saveBoardViewport,
    panelMemory,
  };
}
