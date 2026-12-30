import type {
  AgentEvent,
  NativeCliSession,
  SessionGraphState,
  Task,
} from "@agent-workbench/protocol";
import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { mergeAgentEvents } from "../App";
import { BrainstormInspector } from "../features/brainstorm/BrainstormInspector";
import { BrainstormPanel } from "../features/brainstorm/BrainstormPanel";
import { Sidebar } from "../shell/Sidebar";
import { expectNoA11yViolations } from "./setup";

describe("Sidebar", () => {
  const session: NativeCliSession = {
    backendId: "codex",
    backendName: "Codex CLI",
    id: "sess-abcdef1234",
    taskId: "task-1",
    cwd: "/workspace/demo",
    displayName: "Demo Workspace",
    originalDisplayName: "Demo Workspace",
    firstUserMessage: "Hello",
    startTime: "2026-01-01T00:00:00Z",
    lastUpdated: "2026-01-01T00:00:00Z",
    messageCount: 2,
  };
  const graph: SessionGraphState = {
    tags: [{ id: "t1", name: "urgent", color: "#8B5CF6" }],
    sessionTags: { "sess-abcdef1234": ["t1"] },
    stacks: [],
    dependencies: [],
  } as unknown as SessionGraphState;

  it("renders brand, navigation controls, session rows, and passes axe-core checks", async () => {
    const onSelectView = vi.fn();
    const onSaveSession = vi.fn();
    const onNewSession = vi.fn();
    const { container } = render(
      <Sidebar
        backendId="codex"
        backends={[
          { id: "codex", name: "Codex CLI", kind: "codex", available: true, capabilities: [] },
        ]}
        creating={false}
        loading={false}
        onChangeBackend={vi.fn()}
        onNewSession={onNewSession}
        onOpenCommandPalette={vi.fn()}
        onOpenSession={vi.fn()}
        onRefreshSessions={vi.fn()}
        onSearchChange={vi.fn()}
        onSelectView={onSelectView}
        onSaveSession={onSaveSession}
        onSessionMenu={vi.fn()}
        organizationGraph={graph}
        search=""
        sessionId="sess-abcdef1234"
        sidebarCards={{ isExpanded: () => true, setAll: vi.fn(), toggle: vi.fn() }}
        view="session"
        visibleSessions={[session]}
      />,
    );
    expect(screen.getByText("Demo Workspace")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Views" }));
    fireEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(onSelectView).toHaveBeenCalledWith("board");
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(onNewSession).toHaveBeenCalledTimes(1);
    await expectNoA11yViolations(container);
  });
});

describe("BrainstormPanel & BrainstormInspector", () => {
  const task = {
    id: "bs-1",
    title: "Architecture review",
    backendId: "brainstorm-mix",
    status: "idle",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    brainstorm: {
      participants: [
        { id: "claude", label: "Claude Code", role: "architecture", enabled: true },
        { id: "codex", label: "OpenAI Codex", role: "tests", enabled: true },
      ],
      transcriptPath: "/tmp/transcript.md",
    },
  } as unknown as Task;

  const events: AgentEvent[] = [
    {
      type: "user.message",
      taskId: "bs-1",
      text: "Compare caching approaches",
      timestamp: "2026-01-01T00:00:01Z",
    } as AgentEvent,
    {
      type: "brainstorm.agent.response",
      taskId: "bs-1",
      roundId: "r1",
      participant: { id: "claude", label: "Claude Code", role: "architecture", enabled: true },
      status: "completed",
      content: "Use **byte-stable** prompt prefix caching.",
      durationMs: 2100,
      timestamp: "2026-01-01T00:00:03Z",
    } as AgentEvent,
  ];

  it("renders timeline, inspector state badges, and passes axe-core checks", async () => {
    const onSend = vi.fn().mockResolvedValue(task);
    const { container } = render(
      <div>
        <BrainstormPanel
          events={events}
          onSelectedParticipantsChange={vi.fn()}
          onSend={onSend}
          panelRef={createRef<HTMLDivElement>()}
          selectedParticipantIds={["claude", "codex"]}
          task={task}
        />
        <BrainstormInspector
          events={events}
          selectedParticipantIds={["claude", "codex"]}
          task={task}
        />
      </div>,
    );
    expect(screen.getByText("Compare caching approaches")).toBeInTheDocument();
    expect(screen.getByText("done")).toBeInTheDocument();
    expect(screen.getByText("ready")).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it("merges historical and live events without duplicates in chronological order", () => {
    const [userEvent, live] = events;
    if (!userEvent || !live) throw new Error("Expected two brainstorm events");
    const early = { ...userEvent, timestamp: "2026-01-01T00:00:00Z" };
    const middle = { ...userEvent, timestamp: "2026-01-01T00:00:02Z" };

    const merged = mergeAgentEvents([live, middle], [userEvent, live, early]);

    expect(merged).toEqual([early, userEvent, middle, live]);
    expect(merged.filter((event) => event === live)).toHaveLength(1);
  });
});
