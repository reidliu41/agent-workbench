import type {
  DirectoryBrowserResponse,
  HandoffSummary,
  NativeCliSession,
  SessionBoardState,
  SessionGraphOperation,
  SessionGraphState,
  SessionHandoff,
  SessionStack,
  SessionTag,
  Task,
} from "@agent-workbench/protocol";
import { DEFAULT_HANDOFF_INSTRUCTIONS, HANDOFF_SECTIONS } from "@agent-workbench/protocol";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { notifyBoardMove } from "../boardMoves";
import { GraphDialog } from "../GraphDialog";
import { HandoffCenter } from "../HandoffCenter";
import { NewSessionDialog } from "../NewSessionDialog";
import { SessionActionButton, SessionActionsMenu, SessionIcon } from "../SessionActions";
import { SessionBoard } from "../SessionBoard";
import SessionGraph from "../SessionGraph";
import { SessionSummary } from "../SessionSummary";
import { SessionTagBadges, TagFilter } from "../SessionTags";
import { DeleteStackDialog, StackEditor } from "../StackEditor";
import { WorkspaceCommandPalette } from "../shell/WorkspaceCommandPalette";
import { TagEditor } from "../TagEditor";
import type { SessionOrganization } from "../useSessionOrganization";
import { useWorkspaceNavigation } from "../useWorkspaceNavigation";
import { expectNoA11yViolations } from "./setup";

// Minimal gateway mock for components that need to reach the API. Calls are
// not asserted here; components must tolerate an empty library response.
const api = vi.fn().mockResolvedValue([]);

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    class MockResizeObserver implements ResizeObserver {
      disconnect(): void {}
      observe(): void {}
      unobserve(): void {}
    }
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: MockResizeObserver,
    });
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeSession(overrides: Partial<NativeCliSession> = {}): NativeCliSession {
  const id = overrides.id ?? "sess-alpha12345";
  const displayName = overrides.displayName ?? "Alpha Workspace";
  return {
    backendId: "codex",
    backendName: "Codex CLI",
    id,
    taskId: `task-${id}`,
    cwd: "/workspace/alpha",
    displayName,
    originalDisplayName: overrides.originalDisplayName ?? displayName,
    firstUserMessage: "Investigate caching",
    startTime: "2026-01-01T10:00:00Z",
    lastUpdated: "2026-01-02T12:30:00Z",
    messageCount: 4,
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-summary-1",
    projectId: "proj-1",
    backendId: "codex",
    title: "Refactor auth",
    prompt: "Refactor OAuth flow",
    status: "running",
    createdAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-02T12:00:00Z",
    notes: "Initial session notes",
    ...overrides,
  };
}

function makeGraph(overrides: Partial<SessionGraphState> = {}): SessionGraphState {
  return {
    revision: 1,
    stacks: [],
    dependencies: [],
    positions: {},
    tags: [],
    sessionTags: {},
    ...overrides,
  };
}

function makeOrganization(overrides: Partial<SessionOrganization> = {}): SessionOrganization {
  return {
    graph: makeGraph(),
    loaded: true,
    busy: false,
    error: undefined,
    refresh: vi.fn().mockResolvedValue(undefined),
    mutate: vi.fn().mockResolvedValue(undefined),
    clearError: vi.fn(),
    holdRefresh: vi.fn().mockReturnValue(() => {}),
    ...overrides,
  };
}

function TagEditorHarness({
  initialGraph,
  onMutate,
  onClose,
  session,
}: {
  initialGraph: SessionGraphState;
  onMutate: (op: SessionGraphOperation) => Promise<SessionGraphState | undefined>;
  onClose: () => void;
  session: NativeCliSession;
}) {
  const [graph, setGraph] = useState(initialGraph);
  const organization = makeOrganization({
    graph,
    mutate: async (op) => {
      const next = await onMutate(op);
      if (next) setGraph(next);
      return next;
    },
  });
  return <TagEditor onClose={onClose} organization={organization} session={session} />;
}

function RouteProbe() {
  const { route } = useWorkspaceNavigation();
  return (
    <output data-testid="route-probe">
      {route.view}:{route.returnView ?? "none"}
    </output>
  );
}

function BackendProbe() {
  const { route } = useWorkspaceNavigation();
  return (
    <output data-testid="backend-probe">
      {route.backendId}:{route.profile ?? "none"}
    </output>
  );
}

function PaletteHarness({
  sessions,
  onNewSession,
  onSelectSession,
  onSelectView,
  onToggleSidebar,
  onToggleTheme,
}: {
  sessions: NativeCliSession[];
  onNewSession: () => void;
  onSelectSession: (session: NativeCliSession) => void;
  onSelectView: (view: "session" | "board" | "graph" | "settings" | "projects" | "prs") => void;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <WorkspaceCommandPalette
      onNewSession={onNewSession}
      onOpenChange={setOpen}
      onSelectSession={onSelectSession}
      onSelectView={onSelectView}
      onToggleSidebar={onToggleSidebar}
      onToggleTheme={onToggleTheme}
      open={open}
      sessions={sessions}
    />
  );
}

describe("SessionBoard", () => {
  const tags: SessionTag[] = [
    { id: "tag-ui", name: "UI", color: "#8b5cf6" },
    { id: "tag-api", name: "API", color: "#10b981" },
  ];
  const sessions: NativeCliSession[] = [
    makeSession({
      id: "sess-todo-1",
      displayName: "Design Tokens",
      cwd: "/workspace/tokens",
      customization: { pinned: true, icon: "spark" },
    }),
    makeSession({
      id: "sess-doing-1",
      displayName: "API Gateway",
      cwd: "/workspace/gateway",
    }),
  ];
  const stacks: SessionStack[] = [
    {
      id: "stack-1",
      name: "Release Train",
      sessionIds: ["sess-todo-1", "sess-doing-1"],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ];
  const initialBoard: SessionBoardState = {
    todo: ["sess-todo-1"],
    doing: ["sess-doing-1"],
    done: [],
  };

  it("renders 3 columns, cards, empty column, status change, expand/collapse, tags filter, and passes a11y", async () => {
    const onOpen = vi.fn();
    const onLoad = vi.fn().mockResolvedValue(initialBoard);
    const onMove = vi.fn().mockResolvedValue({
      todo: [],
      doing: ["sess-doing-1"],
      done: ["sess-todo-1"],
    } satisfies SessionBoardState);
    const onSessionMenu = vi.fn();
    const onTagsChange = vi.fn();
    const onManageTags = vi.fn();
    const onViewStack = vi.fn();
    const setAll = vi.fn();
    const toggle = vi.fn();

    const { container, rerender } = render(
      <SessionBoard
        backendId="codex"
        backendName="Codex CLI"
        cardDetails={{ isExpanded: () => true, setAll, toggle }}
        loading={false}
        onLoad={onLoad}
        onManageTags={onManageTags}
        onMove={onMove}
        onOpen={onOpen}
        onSessionMenu={onSessionMenu}
        onTagsChange={onTagsChange}
        onViewStack={onViewStack}
        onViewportChange={vi.fn()}
        restoreKey="codex:board"
        selectedTags={[]}
        sessions={sessions}
        sessionTags={{ "sess-todo-1": ["tag-ui"], "sess-doing-1": ["tag-api"] }}
        stacks={stacks}
        tags={tags}
        tagsLoaded
      />,
    );

    const todoColumn = screen.getByRole("region", { name: "To do" });
    const doingColumn = screen.getByRole("region", { name: "Doing" });
    const doneColumn = screen.getByRole("region", { name: "Done" });

    expect(todoColumn).toBeInTheDocument();
    expect(doingColumn).toBeInTheDocument();
    expect(doneColumn).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("Drag cards to organize your sessions")).toBeInTheDocument();
    });

    expect(within(todoColumn).getByText("Design Tokens")).toBeInTheDocument();
    expect(within(todoColumn).getByLabelText("Pinned")).toBeInTheDocument();
    expect(within(doingColumn).getByText("API Gateway")).toBeInTheDocument();
    expect(within(doneColumn).getByText("Drop sessions here")).toBeInTheDocument();

    // Open session card & stack shortcut
    fireEvent.click(screen.getByRole("button", { name: "Open session: Design Tokens" }));
    expect(onOpen).toHaveBeenCalledWith(sessions[0]);

    fireEvent.click(within(todoColumn).getByRole("button", { name: /Release Train/i }));
    expect(onViewStack).toHaveBeenCalledWith("stack-1");

    // Expand/collapse all Board cards button
    fireEvent.click(screen.getByRole("button", { name: "Collapse all Board cards" }));
    expect(setAll).toHaveBeenCalledWith(false);

    // Status change via column selector
    const moveSelect = screen.getByRole("combobox", { name: "Move Design Tokens to column" });
    fireEvent.change(moveSelect, { target: { value: "done" } });
    await waitFor(() => {
      expect(onMove).toHaveBeenCalledWith({
        backendId: "codex",
        sessionId: "sess-todo-1",
        column: "done",
        beforeSessionId: undefined,
      });
    });
    expect(within(doneColumn).getByText("Design Tokens")).toBeInTheDocument();
    expect(within(todoColumn).getByText("Drop sessions here")).toBeInTheDocument();

    // Tags filter interaction
    fireEvent.click(screen.getByRole("button", { name: "Filter tags" }));
    const tagDialog = screen.getByRole("dialog", { name: "Tag filter" });
    fireEvent.click(within(tagDialog).getByLabelText("API"));
    expect(onTagsChange).toHaveBeenCalledWith(["tag-api"]);
    await expectNoA11yViolations(tagDialog);
    fireEvent.keyDown(tagDialog, { key: "Escape" });

    // Empty filtered column state + collapsed cards
    const filteredSessions = sessions.slice(1, 2);
    rerender(
      <SessionBoard
        backendId="codex"
        backendName="Codex CLI"
        cardDetails={{ isExpanded: () => false, setAll, toggle }}
        loading={false}
        onLoad={onLoad}
        onManageTags={onManageTags}
        onMove={onMove}
        onOpen={onOpen}
        onSessionMenu={onSessionMenu}
        onTagsChange={onTagsChange}
        onViewStack={onViewStack}
        onViewportChange={vi.fn()}
        restoreKey="codex:board"
        selectedTags={["tag-api"]}
        sessions={filteredSessions}
        sessionTags={{ "sess-doing-1": ["tag-api"] }}
        stacks={stacks}
        tags={tags}
        tagsLoaded
      />,
    );

    expect(within(todoColumn).getByText("No matching sessions")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand all Board cards" })).toBeInTheDocument();

    await expectNoA11yViolations(container);
  });
});

describe("GraphDialog & SessionGraph", () => {
  it("renders GraphDialog with dialog role, Escape dismissal, close button, and passes a11y", async () => {
    const onClose = vi.fn();
    render(
      <GraphDialog busy={false} onClose={onClose} title="Configure Stack">
        <div>
          <input aria-label="Example field" defaultValue="alpha" />
          <button type="button">Apply</button>
        </div>
      </GraphDialog>,
    );

    const dialog = screen.getByRole("dialog", { name: "Configure Stack" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    await expectNoA11yViolations(dialog);

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("blocks Escape and Close dismissal while GraphDialog is busy", () => {
    const onClose = vi.fn();
    render(
      <GraphDialog busy onClose={onClose} title="Saving Stack">
        <p>Working…</p>
      </GraphDialog>,
    );

    const dialog = screen.getByRole("dialog", { name: "Saving Stack" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Close dialog" })).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("renders SessionGraph empty state and opens New Stack dialog with zero a11y violations", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ todo: [], doing: [], done: [] }),
    );
    const organization = makeOrganization({ graph: makeGraph(), loaded: true });

    const { container } = render(
      <SessionGraph
        backendId="codex"
        backendName="Codex CLI"
        onIntentHandled={vi.fn()}
        onManageTags={vi.fn()}
        onOpen={vi.fn()}
        onSessionMenu={vi.fn()}
        onStackChange={vi.fn()}
        onTagsChange={vi.fn()}
        organization={organization}
        selectedTags={[]}
        sessions={[]}
        token="test-token"
      />,
    );

    expect(screen.getByText("Connect your sessions")).toBeInTheDocument();
    await expectNoA11yViolations(container);

    const [firstNewStackButton] = screen.getAllByRole("button", { name: "+ New Stack" });
    expect(firstNewStackButton).toBeDefined();
    if (firstNewStackButton) fireEvent.click(firstNewStackButton);
    expect(screen.getByRole("dialog", { name: "New Stack" })).toBeInTheDocument();
  });

  it("renders populated SessionGraph stack/nodes, opens Add dependency dialog, and passes a11y", async () => {
    const sessions = [
      makeSession({ id: "sess-step-1", displayName: "Schema Migration", cwd: "/repo/db" }),
      makeSession({ id: "sess-step-2", displayName: "API Endpoints", cwd: "/repo/api" }),
    ];
    const stack: SessionStack = {
      id: "stack-main",
      name: "Core Upgrade",
      sessionIds: ["sess-step-1", "sess-step-2"],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const graph = makeGraph({
      stacks: [stack],
      dependencies: [{ source: "sess-step-1", target: "sess-step-2", handoffMode: "review" }],
      tags: [{ id: "t-backend", name: "backend", color: "#3b82f6" }],
      sessionTags: { "sess-step-1": ["t-backend"] },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ todo: ["sess-step-2"], doing: ["sess-step-1"], done: [] }),
    );
    const onOpen = vi.fn();
    const organization = makeOrganization({
      graph,
      mutate: vi.fn().mockResolvedValue(graph),
    });

    const { container } = render(
      <SessionGraph
        backendId="codex"
        backendName="Codex CLI"
        onIntentHandled={vi.fn()}
        onManageTags={vi.fn()}
        onOpen={onOpen}
        onSessionMenu={vi.fn()}
        onStackChange={vi.fn()}
        onTagsChange={vi.fn()}
        organization={organization}
        selectedTags={[]}
        sessions={sessions}
        stackId="stack-main"
        token="test-token"
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Doing")).toBeInTheDocument();
    });

    expect(screen.getByRole("heading", { level: 3, name: "Core Upgrade" })).toBeInTheDocument();
    expect(screen.getByText("Schema Migration")).toBeInTheDocument();
    expect(screen.getByText("API Endpoints")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Handoff from Schema Migration" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Schema Migration"));
    expect(onOpen).toHaveBeenCalledWith(sessions[0]);

    await expectNoA11yViolations(container);

    // Open Add dependency dialog
    fireEvent.click(screen.getByRole("button", { name: "Add dependency" }));
    const depDialog = screen.getByRole("dialog", { name: "Add dependency" });
    expect(within(depDialog).getByLabelText("Prerequisite session")).toHaveValue("sess-step-1");
    expect(within(depDialog).getByLabelText("Dependent session")).toHaveValue("sess-step-2");
    await expectNoA11yViolations(depDialog);
  });
});

describe("NewSessionDialog", () => {
  const rootListing: DirectoryBrowserResponse = {
    path: "/workspace",
    parentPath: "/",
    gitRepository: false,
    entries: [
      { name: "alpha-app", path: "/workspace/alpha-app", gitRepository: true, hidden: false },
      { name: "beta-lib", path: "/workspace/beta-lib", gitRepository: false, hidden: false },
      { name: ".secret", path: "/workspace/.secret", gitRepository: false, hidden: true },
    ],
  };

  it("supports folder search, session name input, cancel, submit, and passes a11y", async () => {
    const onBrowse = vi.fn().mockResolvedValue(rootListing);
    const onCreate = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <NewSessionDialog
        api={api}
        backendName="Codex CLI"
        creating={false}
        onBrowse={onBrowse}
        onClose={onClose}
        onCreate={onCreate}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "New session" });
    await waitFor(() => {
      expect(screen.getByText("alpha-app")).toBeInTheDocument();
    });

    expect(screen.queryByText(".secret")).not.toBeInTheDocument();

    // Toggle hidden folders
    fireEvent.click(screen.getByLabelText("Show hidden"));
    expect(screen.getByText(".secret")).toBeInTheDocument();

    // Filter folders via folder path input
    const pathInput = screen.getByRole("textbox", { name: "Folder path" });
    fireEvent.change(pathInput, { target: { value: "/workspace/alpha" } });
    expect(
      screen.getByText((_, el) => el?.tagName === "STRONG" && el.textContent === "alpha-app"),
    ).toBeInTheDocument();
    expect(screen.queryByText("beta-lib")).not.toBeInTheDocument();

    // Select folder by typing exact path or clicking back to root
    fireEvent.change(pathInput, { target: { value: "/workspace/alpha-app" } });
    const nameInput = screen.getByRole("textbox", { name: "Session name" });
    fireEvent.change(nameInput, { target: { value: "Auth Migration" } });

    await expectNoA11yViolations(dialog);

    fireEvent.click(screen.getByRole("button", { name: "Create session" }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith("/workspace/alpha-app", "Auth Migration");
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("TagEditor & StackEditor", () => {
  it("supports tag creation, inline edit, delete confirmation, session assignment, and passes a11y", async () => {
    const session = makeSession({ id: "sess-1", displayName: "Frontend App" });
    const initialTags: SessionTag[] = [
      { id: "tag-1", name: "frontend", color: "#8b5cf6" },
      { id: "tag-2", name: "urgent", color: "#ef4444" },
    ];
    let currentGraph = makeGraph({
      tags: initialTags,
      sessionTags: { "sess-1": ["tag-1"] },
    });

    const operations: SessionGraphOperation[] = [];
    const mutate = vi.fn(async (operation: SessionGraphOperation) => {
      operations.push(operation);
      if (operation.type === "tag.create") {
        currentGraph = {
          ...currentGraph,
          tags: [
            ...currentGraph.tags,
            { id: "tag-3", name: operation.name.trim(), color: operation.color },
          ],
        };
      } else if (operation.type === "tag.update") {
        currentGraph = {
          ...currentGraph,
          tags: currentGraph.tags.map((tag) =>
            tag.id === operation.tagId
              ? { ...tag, name: operation.name.trim(), color: operation.color }
              : tag,
          ),
        };
      } else if (operation.type === "tag.delete") {
        currentGraph = {
          ...currentGraph,
          tags: currentGraph.tags.filter((tag) => tag.id !== operation.tagId),
        };
      }
      return currentGraph;
    });

    const onClose = vi.fn();

    render(
      <TagEditorHarness
        initialGraph={currentGraph}
        onClose={onClose}
        onMutate={mutate}
        session={session}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Tags · Frontend App" });
    expect(screen.getByText("1 selected")).toBeInTheDocument();

    // Create a new tag
    fireEvent.change(screen.getByLabelText("New tag"), { target: { value: "gRPC" } });
    fireEvent.click(screen.getByRole("button", { name: "+ Create tag" }));
    await waitFor(() => {
      expect(operations.some((op) => op.type === "tag.create" && op.name === "gRPC")).toBe(true);
    });
    expect(screen.getByText("2 selected")).toBeInTheDocument();

    // Inline edit an existing tag
    fireEvent.click(screen.getByRole("button", { name: "Edit tag frontend" }));
    const editInput = screen.getByRole("textbox", { name: "Tag name" });
    fireEvent.change(editInput, { target: { value: "web-ui" } });
    await expectNoA11yViolations(dialog);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(
        operations.some(
          (op) => op.type === "tag.update" && op.tagId === "tag-1" && op.name === "web-ui",
        ),
      ).toBe(true);
    });

    // Delete confirmation flow
    fireEvent.click(screen.getByRole("button", { name: "Edit tag urgent" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText("Delete “urgent” from every session?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete tag" }));
    await waitFor(() => {
      expect(operations.some((op) => op.type === "tag.delete" && op.tagId === "tag-2")).toBe(true);
    });

    // Save tags assignment
    fireEvent.click(screen.getByRole("button", { name: "Save tags" }));
    await waitFor(() => {
      expect(
        operations.some(
          (op) =>
            op.type === "tags.assign" &&
            op.sessionIds.includes("sess-1") &&
            op.tagIds.includes("tag-1") &&
            op.tagIds.includes("tag-3"),
        ),
      ).toBe(true);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("supports StackEditor step ordering, session search, save, delete confirmation, and passes a11y", async () => {
    const sessions = [
      makeSession({ id: "sess-a", displayName: "Database Layer", cwd: "/repo/db" }),
      makeSession({ id: "sess-b", displayName: "Service Worker", cwd: "/repo/worker" }),
      makeSession({ id: "sess-c", displayName: "UI Shell", cwd: "/repo/ui" }),
    ];
    const stack: SessionStack = {
      id: "stack-1",
      name: "Pipeline",
      sessionIds: ["sess-a", "sess-b"],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const graph = makeGraph({
      stacks: [stack],
      dependencies: [{ source: "sess-a", target: "sess-b" }],
    });
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <StackEditor
        busy={false}
        graph={graph}
        intent={{ stackId: "stack-1" }}
        onClose={onClose}
        onDelete={onDelete}
        onSave={onSave}
        sessions={sessions}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Edit Stack" });
    await expectNoA11yViolations(dialog);

    // Search sessions and add sess-c
    fireEvent.change(screen.getByRole("searchbox", { name: "Search sessions for Stack" }), {
      target: { value: "UI Shell" },
    });
    expect(screen.getByText("UI Shell")).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole("region", { name: "Available sessions for Stack" })).getByRole(
        "checkbox",
      ),
    );

    // Reorder: move step 2 ("Service Worker") up to position 1
    fireEvent.click(screen.getByRole("button", { name: "Move step 2 up" }));
    const listItems = within(screen.getByRole("list", { name: "Stack step order" })).getAllByRole(
      "listitem",
    );
    expect(listItems[0]).toHaveTextContent("Service Worker");
    expect(listItems[1]).toHaveTextContent("Database Layer");
    expect(listItems[2]).toHaveTextContent("UI Shell");

    // Rename and save
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Pipeline v2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Stack" }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith("stack-1", "Pipeline v2", ["sess-b", "sess-a", "sess-c"]);
    });

    // Trigger Delete Stack confirmation flow
    fireEvent.click(screen.getByRole("button", { name: "Delete Stack" }));
    const deleteDialog = screen.getByRole("dialog", { name: "Delete Stack" });
    expect(
      within(deleteDialog).getByText(/and its dependency links and saved layout/i),
    ).toBeInTheDocument();
    await expectNoA11yViolations(deleteDialog);

    fireEvent.click(within(deleteDialog).getByRole("button", { name: "Delete Stack" }));
    await waitFor(() => {
      expect(onDelete).toHaveBeenCalledWith("stack-1");
    });
  });

  it("renders standalone DeleteStackDialog and allows keeping the stack with zero a11y violations", async () => {
    const onClose = vi.fn();
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const stack: SessionStack = {
      id: "stack-del",
      name: "Legacy",
      sessionIds: ["sess-1"],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };

    render(<DeleteStackDialog busy={false} onClose={onClose} onDelete={onDelete} stack={stack} />);

    const dialog = screen.getByRole("dialog", { name: "Delete Stack" });
    expect(within(dialog).getByText(/Its 1 session/i)).toBeInTheDocument();
    await expectNoA11yViolations(dialog);

    fireEvent.click(screen.getByRole("button", { name: "Keep Stack" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("HandoffCenter", () => {
  const draftRecord: SessionHandoff = {
    id: "ho-draft-1",
    revision: 1,
    backendId: "codex",
    source: "sess-src-1111",
    target: "sess-tgt-2222",
    sourceName: "Backend Auth",
    targetName: "Frontend Login",
    mode: "review",
    status: "draft",
    trigger: "manual",
    createdAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-01T10:05:00Z",
    fields: {
      goal: "Add PKCE auth endpoints",
      conclusions: "Implemented /auth/token with unit tests.",
      workspace: "feat/pkce-auth",
      changes: "Added src/auth.ts and tests",
      tests: "vitest: 24 passed",
      nextSteps: "Wire up login button in web app",
      instructions: DEFAULT_HANDOFF_INSTRUCTIONS,
    },
  };

  const completedRecord: SessionHandoff = {
    ...draftRecord,
    id: "ho-replied-2",
    revision: 3,
    sourceName: "DB Schema",
    targetName: "Backend Auth",
    status: "replied",
    sentText: "Recorded handoff payload",
    reply: "Yes, I understand",
  };

  const summaryList: HandoffSummary[] = [
    {
      id: draftRecord.id,
      revision: draftRecord.revision,
      backendId: draftRecord.backendId,
      source: draftRecord.source,
      target: draftRecord.target,
      sourceName: draftRecord.sourceName,
      targetName: draftRecord.targetName,
      mode: draftRecord.mode,
      status: draftRecord.status,
      trigger: draftRecord.trigger,
      createdAt: draftRecord.createdAt,
      updatedAt: draftRecord.updatedAt,
    },
    {
      id: completedRecord.id,
      revision: completedRecord.revision,
      backendId: completedRecord.backendId,
      source: completedRecord.source,
      target: completedRecord.target,
      sourceName: completedRecord.sourceName,
      targetName: completedRecord.targetName,
      mode: completedRecord.mode,
      status: completedRecord.status,
      trigger: completedRecord.trigger,
      createdAt: completedRecord.createdAt,
      updatedAt: completedRecord.updatedAt,
    },
  ];

  it("renders review dialog with 6 report fields, instructions edit, history panel, and passes a11y", async () => {
    const patchPayloads: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/handoffs?backendId=codex")) {
        return jsonResponse(summaryList);
      }
      if (url.includes("/api/handoffs/ho-draft-1") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patchPayloads.push(body);
        if (body.action === "instructions") {
          return jsonResponse({
            ...draftRecord,
            revision: 2,
            fields: {
              ...draftRecord.fields,
              instructions: String(body.instructions ?? ""),
            },
          });
        }
        return jsonResponse({ ...draftRecord, revision: 2 });
      }
      if (url.includes("/api/handoffs/ho-replied-2")) {
        return jsonResponse(completedRecord);
      }
      return jsonResponse(draftRecord);
    });

    render(<HandoffCenter backendId="codex" token="tok-1" />);

    act(() => {
      window.dispatchEvent(new CustomEvent("workbench:handoff", { detail: draftRecord }));
    });

    const dialog = await screen.findByRole("dialog", { name: "Review handoff" });

    // Verify all 6 report fields from HANDOFF_SECTIONS
    expect(HANDOFF_SECTIONS).toHaveLength(6);
    for (const [, label] of HANDOFF_SECTIONS) {
      expect(within(dialog).getByRole("textbox", { name: label })).toBeInTheDocument();
    }

    // Live preview updates when editing a report field
    const goalField = within(dialog).getByRole("textbox", { name: "Source goal" });
    fireEvent.change(goalField, { target: { value: "Ship OAuth2 PKCE endpoints" } });
    const previewField = within(dialog).getByRole("textbox", {
      name: "Exact message to target",
    }) as HTMLTextAreaElement;
    expect(previewField.value).toContain("Ship OAuth2 PKCE endpoints");

    // Instructions edit flow
    const instructionsBox = within(dialog).getByRole("textbox", { name: "Message instructions" });
    expect(instructionsBox).toHaveAttribute("readonly");
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit" }));
    expect(instructionsBox).not.toHaveAttribute("readonly");
    expect(within(dialog).getByRole("button", { name: "Send handoff" })).toBeDisabled();

    fireEvent.change(instructionsBox, { target: { value: "Custom preface: review carefully." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(
        patchPayloads.some(
          (payload) =>
            payload.action === "instructions" &&
            payload.instructions === "Custom preface: review carefully.",
        ),
      ).toBe(true);
    });
    expect(within(dialog).getByText("Message instructions saved.")).toBeInTheDocument();

    await expectNoA11yViolations(dialog);

    // History panel interaction: switch to replied record
    const historyAside = within(dialog).getByRole("complementary", { name: "Handoff history" });
    await waitFor(() => {
      expect(within(historyAside).getByText("1 awaiting review")).toBeInTheDocument();
      expect(within(historyAside).getByText("DB Schema")).toBeInTheDocument();
    });

    fireEvent.click(within(historyAside).getByRole("button", { name: /DB Schema/i }));
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "Handoff history" })).toBeInTheDocument();
    });
    expect(screen.getByText("Target reply")).toBeInTheDocument();
    expect(screen.getByText("Yes, I understand")).toBeInTheDocument();
  });
});

describe("SessionActions, SessionSummary, SessionTags & WorkspaceCommandPalette", () => {
  it("opens SessionActionsMenu, renames/deletes/pins a session, and passes a11y", async () => {
    const session = makeSession({ id: "sess-act-1", displayName: "Auth Service" });
    const onMenu = vi.fn();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    const onAddToStack = vi.fn();
    const onEditTags = vi.fn();
    const onToggleDetails = vi.fn();

    const { container } = render(
      <div>
        <SessionIcon icon="spark" />
        <SessionActionButton onMenu={onMenu} session={session} surface="board" />
      </div>,
    );
    const triggerButton = screen.getByRole("button", { name: "Session actions: Auth Service" });
    fireEvent.click(triggerButton);
    expect(onMenu).toHaveBeenCalledTimes(1);
    await expectNoA11yViolations(container);

    const anchor = { x: 120, y: 80, alignEnd: false, trigger: triggerButton };
    render(
      <SessionActionsMenu
        anchor={anchor}
        detailsExpanded={false}
        loadBoard={vi.fn().mockResolvedValue({ todo: [], doing: [], done: [] })}
        newTabUrl="/?session=sess-act-1"
        onAddToStack={onAddToStack}
        onMove={vi.fn().mockResolvedValue(undefined)}
        onClose={onClose}
        onDelete={onDelete}
        onEditTags={onEditTags}
        onSave={onSave}
        onToggleDetails={onToggleDetails}
        session={session}
      />,
    );

    const menu = screen.getByRole("menu", { name: "Session actions" });
    expect(within(menu).getByRole("menuitem", { name: "Open in new tab" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Expand card" })).toBeInTheDocument();
    await expectNoA11yViolations(menu);

    // Enter Rename modal
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Rename" }));
    const renameDialog = screen.getByRole("dialog", { name: "Rename session" });
    const nameField = within(renameDialog).getByLabelText("Name in Workbench");
    fireEvent.change(nameField, { target: { value: "Auth Service v2" } });
    await expectNoA11yViolations(renameDialog);

    fireEvent.click(within(renameDialog).getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(session, { name: "Auth Service v2" });
    });
  });

  it("supports SessionActionsMenu Pin, Edit Icon, and Delete confirmation flows with zero a11y violations", async () => {
    const session = makeSession({ id: "sess-act-2", displayName: "Worker Pool" });
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    const trigger = document.createElement("button");
    document.body.append(trigger);
    const anchor = { x: 100, y: 100, alignEnd: false, trigger };

    const { unmount } = render(
      <SessionActionsMenu
        anchor={anchor}
        loadBoard={vi.fn().mockResolvedValue({ todo: [], doing: [], done: [] })}
        newTabUrl="/?session=sess-act-2"
        onClose={onClose}
        onMove={vi.fn().mockResolvedValue(undefined)}
        onDelete={onDelete}
        onSave={onSave}
        session={session}
      />,
    );

    // Pin session
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(session, { pinned: true });
    });
    unmount();

    // Edit icon modal
    const iconRender = render(
      <SessionActionsMenu
        anchor={anchor}
        loadBoard={vi.fn().mockResolvedValue({ todo: [], doing: [], done: [] })}
        newTabUrl="/?session=sess-act-2"
        onClose={onClose}
        onMove={vi.fn().mockResolvedValue(undefined)}
        onDelete={onDelete}
        onSave={onSave}
        session={session}
      />,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit Icon" }));
    const iconDialog = screen.getByRole("dialog", { name: "Edit session icon" });
    await expectNoA11yViolations(iconDialog);
    fireEvent.click(within(iconDialog).getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(session, { icon: "" });
    });
    iconRender.unmount();

    // Delete confirmation modal
    render(
      <SessionActionsMenu
        anchor={anchor}
        loadBoard={vi.fn().mockResolvedValue({ todo: [], doing: [], done: [] })}
        newTabUrl="/?session=sess-act-2"
        onClose={onClose}
        onMove={vi.fn().mockResolvedValue(undefined)}
        onDelete={onDelete}
        onSave={onSave}
        session={session}
      />,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    const deleteDialog = screen.getByRole("dialog", { name: "Delete Codex session?" });
    await expectNoA11yViolations(deleteDialog);
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => {
      expect(onDelete).toHaveBeenCalledWith(session);
    });
    trigger.remove();
  });

  it("expands, edits, and saves SessionSummary with zero a11y violations", async () => {
    const task = makeTask({ notes: "Short initial summary" });
    const onSave = vi.fn().mockResolvedValue({ ...task, notes: "Updated concise summary" });

    const { container } = render(<SessionSummary onSave={onSave} task={task} />);
    const toggle = screen.getByRole("button", { name: "Session summary" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Short initial summary")).toBeInTheDocument();
    await expectNoA11yViolations(container);

    fireEvent.click(screen.getByRole("button", { name: "Edit session summary" }));
    const editor = screen.getByRole("textbox", { name: "Session summary text" });
    fireEvent.change(editor, { target: { value: "Updated concise summary" } });
    expect(screen.getByText("23/200")).toBeInTheDocument();
    await expectNoA11yViolations(container);

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith("Updated concise summary");
    });
  });

  it("renders SessionTagBadges overflow and filters tags via TagFilter with zero a11y violations", async () => {
    const tags: SessionTag[] = [
      { id: "t1", name: "alpha", color: "#8b5cf6" },
      { id: "t2", name: "beta", color: "#10b981" },
      { id: "t3", name: "gamma", color: "#f59e0b" },
    ];
    const onChange = vi.fn();
    const onManage = vi.fn();

    const { container } = render(
      <div>
        <SessionTagBadges ids={["t1", "t2", "t3"]} limit={2} tags={tags} />
        <TagFilter loaded onChange={onChange} onManage={onManage} selected={["t1"]} tags={tags} />
      </div>,
    );

    expect(screen.getByText("alpha")).toBeInTheDocument();
    expect(screen.getByText("beta")).toBeInTheDocument();
    expect(screen.getByText("+1")).toBeInTheDocument();
    await expectNoA11yViolations(container);

    fireEvent.click(screen.getByRole("button", { name: "Filter tags" }));
    const dialog = screen.getByRole("dialog", { name: "Tag filter" });
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search tags" }), {
      target: { value: "gam" },
    });
    expect(within(dialog).getByLabelText("gamma")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("alpha")).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByLabelText("gamma"));
    expect(onChange).toHaveBeenCalledWith(["t1", "t3"]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
    expect(onChange).toHaveBeenCalledWith([]);

    await expectNoA11yViolations(dialog);

    fireEvent.click(within(dialog).getByRole("button", { name: "Manage tags" }));
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it("opens, filters, selects commands, and toggles WorkspaceCommandPalette via shortcut with zero a11y violations", async () => {
    const sessions = [
      makeSession({ id: "sess-pal-1", displayName: "Billing Engine", cwd: "/repo/billing" }),
    ];
    const onNewSession = vi.fn();
    const onSelectSession = vi.fn();
    const onSelectView = vi.fn();
    const onToggleSidebar = vi.fn();
    const onToggleTheme = vi.fn();

    render(
      <PaletteHarness
        onNewSession={onNewSession}
        onSelectSession={onSelectSession}
        onSelectView={onSelectView}
        onToggleSidebar={onToggleSidebar}
        onToggleTheme={onToggleTheme}
        sessions={sessions}
      />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Open via mod+k shortcut
    const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform);
    fireEvent.keyDown(document, { key: "k", ctrlKey: !isMac, metaKey: isMac });

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeInTheDocument();

    const searchInput = within(dialog).getByPlaceholderText("Type a command or search sessions...");
    expect(within(dialog).getByText("Session Board")).toBeInTheDocument();
    expect(within(dialog).getByText("Billing Engine")).toBeInTheDocument();
    await expectNoA11yViolations(dialog);

    // Filter to non-existent item -> empty message
    fireEvent.change(searchInput, { target: { value: "zzzz-no-match" } });
    expect(within(dialog).getByText("No matching command or session.")).toBeInTheDocument();

    // Filter to Board view and select it
    fireEvent.change(searchInput, { target: { value: "board" } });
    fireEvent.click(within(dialog).getByText("Session Board"));
    expect(onSelectView).toHaveBeenCalledWith("board");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("preserves returnView=projects when reading board or graph routes from URL", () => {
    const originalHref = window.location.href;
    try {
      window.history.replaceState(null, "", "/?backend=hermes&view=board&returnView=projects");
      const first = render(<RouteProbe />);
      expect(screen.getByTestId("route-probe")).toHaveTextContent("board:projects");
      first.unmount();

      window.history.replaceState(null, "", "/?backend=hermes&view=graph&returnView=projects");
      const second = render(<RouteProbe />);
      expect(screen.getByTestId("route-probe")).toHaveTextContent("graph:projects");
      second.unmount();
    } finally {
      window.history.replaceState(null, "", originalHref);
    }
  });
});

describe("sidebar board shortcuts and new session preferences", () => {
  const listing: DirectoryBrowserResponse = {
    path: "/workspace",
    parentPath: "/",
    gitRepository: false,
    entries: [
      { name: "alpha-app", path: "/workspace/alpha-app", gitRepository: true, hidden: false },
    ],
  };

  it("moves a Hermes profile session from the sidebar without opening it", async () => {
    const session = makeSession({
      backendId: "hermes",
      backendName: "Mad Hermes",
      displayName: "Hermes Alpha",
      id: "sess-hermes-1",
      profile: "alpha",
    });
    const trigger = document.createElement("button");
    document.body.append(trigger);
    const onClose = vi.fn();
    const onMove = vi.fn().mockResolvedValue(undefined);
    const loadBoard = vi.fn().mockResolvedValue({
      todo: [],
      doing: [session.id],
      done: [],
    } satisfies SessionBoardState);
    const anchor = { x: 100, y: 100, alignEnd: false, surface: "sidebar" as const, trigger };

    render(
      <SessionActionsMenu
        anchor={anchor}
        loadBoard={loadBoard}
        newTabUrl="/?session=sess-hermes-1"
        onClose={onClose}
        onDelete={vi.fn().mockResolvedValue(undefined)}
        onMove={onMove}
        onSave={vi.fn().mockResolvedValue(undefined)}
        session={session}
      />,
    );

    fireEvent.click(screen.getByRole("menuitem", { name: "Move on Board" }));
    expect(loadBoard).toHaveBeenCalledWith("hermes", expect.any(AbortSignal));
    const group = await screen.findByRole("group", { name: "Board column" });
    const doing = within(group).getByRole("menuitemradio", { name: "Doing" });
    const todo = within(group).getByRole("menuitemradio", { name: "To do" });
    const done = within(group).getByRole("menuitemradio", { name: "Done" });
    await waitFor(() => {
      expect(doing).not.toBeDisabled();
    });
    expect(doing).toHaveAttribute("aria-checked", "true");

    act(() => doing.focus());
    fireEvent.keyDown(screen.getByRole("menu", { name: "Session actions" }), { key: "ArrowRight" });
    expect(document.activeElement).toBe(done);
    fireEvent.keyDown(screen.getByRole("menu", { name: "Session actions" }), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(doing);

    fireEvent.click(doing);
    expect(onMove).not.toHaveBeenCalled();

    fireEvent.click(todo);
    await waitFor(() => {
      expect(onMove).toHaveBeenCalledWith({
        backendId: "hermes",
        sessionId: "sess-hermes-1",
        column: "todo",
      });
    });
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
    trigger.remove();
  });

  it("applies sidebar moves to an open Board without another load", async () => {
    const sessions = [
      makeSession({ id: "sess-board-todo", displayName: "Board Todo" }),
      makeSession({ id: "sess-board-doing", displayName: "Board Doing" }),
    ];
    const onLoad = vi.fn().mockResolvedValue({
      todo: ["sess-board-todo"],
      doing: ["sess-board-doing"],
      done: [],
    } satisfies SessionBoardState);
    const { unmount } = render(
      <SessionBoard
        backendId="hermes"
        backendName="Mad Hermes"
        cardDetails={{ isExpanded: () => true, setAll: vi.fn(), toggle: vi.fn() }}
        loading={false}
        onLoad={onLoad}
        onManageTags={vi.fn()}
        onMove={vi.fn().mockResolvedValue({ todo: [], doing: [], done: [] })}
        onOpen={vi.fn()}
        onSessionMenu={vi.fn()}
        onTagsChange={vi.fn()}
        onViewStack={vi.fn()}
        onViewportChange={vi.fn()}
        restoreKey="hermes:board"
        selectedTags={[]}
        sessions={sessions}
        sessionTags={{}}
        stacks={[]}
        tags={[]}
        tagsLoaded
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Board Todo")).toBeInTheDocument();
    });
    const loads = onLoad.mock.calls.length;
    act(() => {
      notifyBoardMove("hermes", { todo: [], doing: ["sess-board-todo"], done: [] });
    });
    await waitFor(() => {
      expect(
        within(screen.getByRole("region", { name: "Doing" })).getByText("Board Todo"),
      ).toBeInTheDocument();
    });
    expect(onLoad).toHaveBeenCalledTimes(loads);
    unmount();
  });

  it("applies sidebar moves to an open Graph without polling", async () => {
    const step = makeSession({ id: "sess-graph-step", displayName: "Graph Step" });
    const stack: SessionStack = {
      id: "stack-graph",
      name: "Graph Stack",
      sessionIds: [step.id],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ todo: [step.id], doing: [], done: [] }),
    );
    const { container, unmount } = render(
      <SessionGraph
        backendId="hermes"
        backendName="Mad Hermes"
        onIntentHandled={vi.fn()}
        onManageTags={vi.fn()}
        onOpen={vi.fn()}
        onSessionMenu={vi.fn()}
        onStackChange={vi.fn()}
        onTagsChange={vi.fn()}
        organization={makeOrganization({
          graph: makeGraph({ stacks: [stack] }),
          loaded: true,
        })}
        selectedTags={[]}
        sessions={[step]}
        stackId={stack.id}
        token="test-token"
      />,
    );

    await waitFor(() => {
      expect(
        container.querySelector('[data-graph-node="sess-graph-step"] .graph-node-status.todo'),
      ).toBeInTheDocument();
    });
    act(() => {
      notifyBoardMove("hermes", { todo: [], doing: [step.id], done: [] });
    });
    await waitFor(() => {
      expect(
        container.querySelector('[data-graph-node="sess-graph-step"] .graph-node-status.doing'),
      ).toBeInTheDocument();
    });
    unmount();
  });

  it("remembers the split and Board lane preferences for new sessions", async () => {
    window.localStorage.setItem("agent-workbench.new-session.right", "true");
    window.localStorage.setItem("agent-workbench.new-session.column", "doing");
    const props = {
      api,
      backendName: "Codex CLI",
      canSplit: true,
      creating: false,
      onBrowse: vi.fn().mockResolvedValue(listing),
      onClose: vi.fn(),
      onCreate: vi.fn().mockResolvedValue(undefined),
    };

    const first = render(<NewSessionDialog {...props} />);
    await waitFor(() => {
      expect(screen.getByText("alpha-app")).toBeInTheDocument();
    });
    const split = screen.getByRole("checkbox", { name: "Open to the right" });
    expect(split).toBeChecked();
    expect(screen.getByRole("button", { name: "Doing" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(split);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    first.unmount();

    render(<NewSessionDialog {...props} />);
    await waitFor(() => {
      expect(screen.getByText("alpha-app")).toBeInTheDocument();
    });
    expect(screen.getByRole("checkbox", { name: "Open to the right" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Done" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Doing" })).toHaveAttribute("aria-pressed", "false");
  });

  it("ignores tampered new-session and backend preferences", async () => {
    window.localStorage.setItem("agent-workbench.new-session.right", "yes");
    window.localStorage.setItem(
      "agent-workbench.new-session.column",
      "done'); DROP TABLE sessions; --",
    );
    window.localStorage.setItem("agent-workbench-native-backend", "hermes/../../evil");
    const originalHref = window.location.href;
    try {
      render(
        <NewSessionDialog
          api={api}
          backendName="Codex CLI"
          canSplit
          creating={false}
          onBrowse={vi.fn().mockResolvedValue(listing)}
          onClose={vi.fn()}
          onCreate={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      await waitFor(() => {
        expect(screen.getByText("alpha-app")).toBeInTheDocument();
      });
      expect(screen.getByRole("checkbox", { name: "Open to the right" })).not.toBeChecked();
      expect(screen.getByRole("button", { name: "To do" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "Done" })).toHaveAttribute("aria-pressed", "false");

      window.history.replaceState(null, "", "/?view=board");
      render(<BackendProbe />);
      expect(screen.getByTestId("backend-probe")).toHaveTextContent("codex:none");
    } finally {
      window.history.replaceState(null, "", originalHref);
    }
  });

  it("remembers the new tab preference independently of the split preference", async () => {
    window.localStorage.setItem("agent-workbench.new-session.tab", "true");
    const props = {
      api,
      backendName: "Codex CLI",
      canSplit: true,
      creating: false,
      onBrowse: vi.fn().mockResolvedValue(listing),
      onClose: vi.fn(),
      onCreate: vi.fn().mockResolvedValue(undefined),
    };

    const first = render(<NewSessionDialog {...props} />);
    await waitFor(() => {
      expect(screen.getByText("alpha-app")).toBeInTheDocument();
    });
    const newTab = screen.getByRole("checkbox", { name: "Open in new tab" });
    expect(newTab).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Open to the right" })).not.toBeChecked();

    // Changing one target leaves the stored value of the other untouched.
    fireEvent.click(newTab);
    fireEvent.click(screen.getByRole("checkbox", { name: "Open to the right" }));
    expect(window.localStorage.getItem("agent-workbench.new-session.tab")).toBe("false");
    expect(window.localStorage.getItem("agent-workbench.new-session.right")).toBe("true");
    first.unmount();

    render(<NewSessionDialog {...props} />);
    await waitFor(() => {
      expect(screen.getByText("alpha-app")).toBeInTheDocument();
    });
    expect(screen.getByRole("checkbox", { name: "Open in new tab" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Open to the right" })).toBeChecked();
  });

  it("fails tampered new tab and split preferences closed to false", async () => {
    window.localStorage.setItem("agent-workbench.new-session.tab", "yes");
    window.localStorage.setItem("agent-workbench.new-session.right", "1");
    render(
      <NewSessionDialog
        api={api}
        backendName="Codex CLI"
        canSplit
        creating={false}
        onBrowse={vi.fn().mockResolvedValue(listing)}
        onClose={vi.fn()}
        onCreate={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("alpha-app")).toBeInTheDocument();
    });
    expect(screen.getByRole("checkbox", { name: "Open in new tab" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Open to the right" })).not.toBeChecked();
  });

  it("renders and forwards Open in new tab without split support", async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(
      <NewSessionDialog
        api={api}
        backendName="Codex CLI"
        canSplit={false}
        creating={false}
        onBrowse={vi.fn().mockResolvedValue(listing)}
        onClose={vi.fn()}
        onCreate={onCreate}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("alpha-app")).toBeInTheDocument();
    });
    expect(screen.getByRole("checkbox", { name: "Open in new tab" })).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: "Open to the right" })).not.toBeInTheDocument();
    await expectNoA11yViolations(screen.getByRole("dialog", { name: "New session" }));

    fireEvent.click(screen.getByRole("checkbox", { name: "Open in new tab" }));
    expect(window.localStorage.getItem("agent-workbench.new-session.tab")).toBe("true");

    const pathInput = screen.getByRole("textbox", { name: "Folder path" });
    fireEvent.change(pathInput, { target: { value: "/workspace/alpha-app" } });
    fireEvent.click(screen.getByRole("button", { name: "Create session" }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith("/workspace/alpha-app", undefined, {
        column: "todo",
        createCwd: false,
        openInNewTab: true,
        openToRight: false,
      });
    });
  });

  it("forwards the new tab and split targets together with split support", async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(
      <NewSessionDialog
        api={api}
        backendName="Codex CLI"
        canSplit
        creating={false}
        onBrowse={vi.fn().mockResolvedValue(listing)}
        onClose={vi.fn()}
        onCreate={onCreate}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("alpha-app")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Open in new tab" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Open to the right" }));

    const pathInput = screen.getByRole("textbox", { name: "Folder path" });
    fireEvent.change(pathInput, { target: { value: "/workspace/alpha-app" } });
    fireEvent.click(screen.getByRole("button", { name: "Create session" }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith("/workspace/alpha-app", undefined, {
        column: "todo",
        createCwd: false,
        openInNewTab: true,
        openToRight: true,
      });
    });
  });
});
