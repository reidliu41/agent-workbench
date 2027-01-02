import { useCallback, useEffect, useRef, useState } from "react";
import type { PullRef, SessionBoardColumn } from "@agent-workbench/protocol";
import type { StudyView } from "./StudyMenu";

export type WorkspaceView = "session" | "settings" | "board" | "graph" | "notes" | "prs";
export interface WorkspaceRoute {
  backendId: string;
  view: WorkspaceView;
  sessionId?: string;
  stackId?: string;
  tags: string[];
  returnView?: WorkspaceView;
}
export interface BoardViewport { left: number; columns: Partial<Record<SessionBoardColumn, number>> }
export type SessionPanel = "shell" | "Checks" | "Review" | StudyView | PullRef;
export interface PanelMemory {
  initial?: SessionPanel;
  save: (panel?: SessionPanel) => void;
}
interface WorkspaceUI {
  search: string;
  boards: Record<string, BoardViewport>;
  paneIds?: string[];
  panels?: Record<string, SessionPanel>;
}
interface HistoryEntry { id: string; ui: WorkspaceUI }
const stateKey = "agentWorkbenchNavigation";
let sequence = 0;
const newId = () => `${Date.now().toString(36)}-${++sequence}`;

function readRoute(): WorkspaceRoute {
  const params = new URL(window.location.href).searchParams;
  const backend = params.get("backend");
  const view = params.get("view"), previous = params.get("returnView");
  return {
    backendId: backend && ["codex", "claude", "opencode", "gemini", "gemini-acp", "qwen", "copilot", "brainstorm-mix"].includes(backend) ? backend : window.localStorage.getItem("agent-workbench-native-backend") || "codex",
    view: view === "settings" || view === "board" || view === "graph" || view === "notes" || view === "prs" ? view : "session",
    sessionId: params.get("session") || undefined,
    stackId: params.get("stack") || undefined,
    tags: [...new Set((params.get("tags") ?? "").split(",").filter(Boolean).slice(0, 100))],
    returnView: previous === "settings" || previous === "board" || previous === "graph" || previous === "notes" || previous === "prs" ? previous : undefined,
  };
}
function routeUrl(route: WorkspaceRoute): URL {
  const url = new URL(window.location.href);
  url.searchParams.set("backend", route.backendId);
  const values = { view: route.view === "session" ? undefined : route.view, session: route.sessionId, stack: route.stackId, tags: route.tags.join(",") || undefined, returnView: route.view === "board" || route.view === "graph" ? route.returnView : undefined };
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
  }
  return url;
}
function initialEntry(): HistoryEntry {
  const saved = window.history.state?.[stateKey] as HistoryEntry | undefined;
  return saved?.id && saved.ui && typeof saved.ui.search === "string" && saved.ui.boards
    ? saved : { id: newId(), ui: { search: "", boards: {} } };
}
function saveEntry(entry: HistoryEntry, url = window.location.href): void {
  window.history.replaceState({ ...window.history.state, [stateKey]: entry }, "", url);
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
    const visibility = () => { if (document.visibilityState === "hidden") persist(); };
    const pop = () => {
      const target = initialEntry();
      target.ui = snapshots.current.get(target.id) ?? target.ui;
      current.current = { route: readRoute(), entry: target };
      snapshots.current.set(target.id, target.ui);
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

  const navigate = useCallback((patch: Partial<WorkspaceRoute>, options: { replace?: boolean; paneIds?: string[] } = {}) => {
    const next = { ...current.current.route, ...patch };
    const url = routeUrl(next);
    if (url.href === window.location.href && !options.paneIds) return;
    saveEntry(current.current.entry);
    // Keep the layout local to this history entry. Shared URLs open just the active session.
    let ui = current.current.entry.ui;
    if (options.paneIds || next.backendId !== current.current.route.backendId || !next.sessionId) {
      const remaining = options.paneIds ?? [];
      const panels = ui.panels && Object.fromEntries(Object.entries(ui.panels).filter(([key]) => remaining.includes(key)));
      ui = { ...ui, paneIds: remaining.length > 1 ? remaining : undefined, panels };
    }
    const target: HistoryEntry = { id: options.replace ? current.current.entry.id : newId(), ui };
    window.history[options.replace ? "replaceState" : "pushState"]({ ...window.history.state, [stateKey]: target }, "", url);
    snapshots.current.set(target.id, target.ui);
    current.current = { route: next, entry: target };
    setRoute(next);
  }, []);
  const setSearch = useCallback((search: string) => {
    const target = current.current.entry;
    target.ui = { ...target.ui, search };
    snapshots.current.set(target.id, target.ui);
    renderUI((value) => value + 1);
  }, []);
  const saveBoardViewport = useCallback((backendId: string, viewport: BoardViewport) => {
    if (current.current.route.view !== "board" || current.current.route.backendId !== backendId) return;
    const target = current.current.entry;
    target.ui = { ...target.ui, boards: { ...target.ui.boards, [backendId]: viewport } };
    snapshots.current.set(target.id, target.ui);
  }, []);
  const getRoute = useCallback(() => current.current.route, []);
  const getPaneIds = useCallback(() => {
    const { route, entry } = current.current;
    if (!route.sessionId) return [];
    const key = route.backendId + ":" + route.sessionId;
    // Entries written before mixed splits stored bare session IDs.
    const ids = entry.ui.paneIds?.map(id => id.includes(":") ? id : route.backendId + ":" + id);
    return ids?.includes(key) ? ids : [key];
  }, []);
  const getEntryId = useCallback(() => current.current.entry.id, []);
  // Save only the panel identity alongside the existing per-tab split layout.
  // The pane owns rendering. No app-wide update or history write on resize.
  function panelMemory(key: string): PanelMemory {
    return {
      initial: current.current.entry.ui.panels?.[key],
      save(panel) {
        const target = current.current.entry;
        if (target.ui.panels?.[key] === panel) return;
        const panels = { ...target.ui.panels };
        if (panel) panels[key] = panel;
        else delete panels[key];
        target.ui = { ...target.ui, panels };
        snapshots.current.set(target.id, target.ui);
        // On reload the browser can snapshot this entry before pagehide.
        saveEntry(target);
      },
    };
  }
  return { route, navigate, getRoute, getPaneIds, getEntryId, ui: current.current.entry.ui, entryId: current.current.entry.id, setSearch, saveBoardViewport, panelMemory };
}
