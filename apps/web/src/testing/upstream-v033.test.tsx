import type {
  NativeCliSession,
  SavedShellCommand,
  SkillLibraryResponse,
  Task,
} from "@agent-workbench/protocol";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FavoriteFolders } from "../FavoriteFolders";
import { SessionActivityIcon, SessionActivityProvider } from "../SessionActivity";
import { ShellCommandLibrary } from "../ShellCommandLibrary";
import { SkillLibrary } from "../SkillLibrary";
import { useSessionSearch } from "../useSessionSearch";
import { expectNoA11yViolations } from "./setup";

const session: NativeCliSession = {
  backendId: "codex",
  backendName: "Codex CLI",
  id: "session-alpha",
  taskId: "task-alpha",
  cwd: "/workspace/alpha",
  displayName: "Alpha",
  firstUserMessage: "Investigate Needle in available preview",
  lastUpdated: "2026-01-02T00:00:00Z",
  messageCount: 1,
  startTime: "2026-01-01T00:00:00Z",
};

const task: Task = {
  id: "task-alpha",
  projectId: "project-alpha",
  backendId: "codex",
  title: "Alpha task",
  prompt: "Review alpha",
  status: "running",
  worktreePath: "/workspace/alpha",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function SearchHarness({ query }: { query: string }) {
  const sessions = useSessionSearch(
    [
      session,
      {
        ...session,
        id: "session-beta",
        displayName: "Beta",
        firstUserMessage: "Unrelated text",
        summary: "SummaryOnlyNeedle",
      },
    ],
    query,
  );
  return (
    <output aria-label="Matching session IDs">{sessions.map((item) => item.id).join(",")}</output>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("v0.3.3 session search and activity", () => {
  it("searches loaded metadata with deferred AND keywords and updates the working icon", async () => {
    const { rerender, container } = render(<SearchHarness query="alpha available" />);
    expect(screen.getByLabelText("Matching session IDs")).toHaveTextContent("session-alpha");
    rerender(<SearchHarness query="beta summaryonlyneedle" />);
    await waitFor(() => {
      expect(screen.getByLabelText("Matching session IDs")).toHaveTextContent("session-beta");
    });
    rerender(<SearchHarness query="missing transcript" />);
    await waitFor(() => {
      expect(screen.getByLabelText("Matching session IDs")).toBeEmptyDOMElement();
    });
    await expectNoA11yViolations(container);

    const sockets: MockActivitySocket[] = [];
    class ActivitySocket extends MockActivitySocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    }
    vi.stubGlobal("WebSocket", ActivitySocket);
    // The provider exchanges the bearer token for a single-use ticket before
    // opening the socket; answer that exchange like the gateway would.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        const url = new URL(String(input), location.origin);
        if (url.pathname !== "/api/ws-ticket")
          throw new Error(`Unexpected request: ${url.pathname}`);
        return jsonResponse({ ticket: "0123456789abcdef0123456789abcdef" });
      }),
    );
    const activity = render(
      <SessionActivityProvider backendId="codex" token="token">
        <SessionActivityIcon session={session} />
      </SessionActivityProvider>,
    );
    await waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    if (!socket) throw new Error("Activity subscription was not created");
    socket.open();
    socket.message({
      type: "session.activity",
      activity: [{ backendId: "codex", sessionId: session.id, taskId: task.id }],
    });
    await waitFor(() => {
      expect(screen.getByRole("img", { name: "AI working" })).toHaveClass("is-working");
    });
    await expectNoA11yViolations(activity.container);
    socket.message({ type: "session.activity", activity: [] });
    await waitFor(() => {
      expect(screen.queryByRole("img", { name: "AI working" })).not.toBeInTheDocument();
    });
  });
});

describe("FavoriteFolders", () => {
  it("persists, selects, clears, and removes a favorite without browsing during edits", async () => {
    const onBrowse = vi.fn().mockResolvedValue(undefined);
    const onClear = vi.fn();
    const { container } = render(
      <FavoriteFolders
        creating={false}
        loading={false}
        onBrowse={onBrowse}
        onClear={onClear}
        selected="/workspace"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add current folder to favorites" }));
    expect(
      JSON.parse(window.localStorage.getItem("agent-workbench.favorite-folders.v1") ?? "[]"),
    ).toEqual(["/workspace"]);
    const open = screen.getByRole("button", { name: "Open favorite folder /workspace" });
    expect(
      screen.getByRole("checkbox", { name: "Select favorite folder /workspace" }),
    ).toBeChecked();
    fireEvent.click(open);
    expect(onBrowse).toHaveBeenCalledWith("/workspace");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select favorite folder /workspace" }));
    expect(onClear).toHaveBeenCalledTimes(1);
    await expectNoA11yViolations(container);
    fireEvent.click(screen.getByRole("button", { name: "Remove favorite folder /workspace" }));
    expect(
      screen.queryByRole("button", { name: "Open favorite folder /workspace" }),
    ).not.toBeInTheDocument();
    expect(onBrowse).toHaveBeenCalledTimes(1);
  });
});

describe("ShellCommandLibrary", () => {
  it("pins, searches, previews, deletes, and opens the protected run confirmation", async () => {
    let commands: SavedShellCommand[] = [
      {
        id: "command-build",
        title: "Build sample",
        content: "printf 'FIRST\\n'\nprintf 'SECOND\\n'",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "command-common",
        title: "Common command",
        content: "printf 'COMMON\\n'",
        createdAt: "2026-01-02T00:00:00Z",
        updatedAt: "2026-01-02T00:00:00Z",
      },
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      const method = init?.method ?? "GET";
      if (url.pathname.endsWith("/shell/selection")) {
        return jsonResponse({ state: "new", cwd: task.worktreePath, shellId: null, revision: 0 });
      }
      if (method === "GET") return jsonResponse(commands);
      if (method === "PATCH") {
        const id = decodeURIComponent(
          url.pathname.slice("/api/shell-commands/".length).split("/pin")[0] ?? "",
        );
        const body = JSON.parse(String(init?.body)) as { pinned: boolean };
        commands = commands.map((item) => (item.id === id ? { ...item, ...body } : item));
        return jsonResponse(commands.find((item) => item.id === id));
      }
      if (method === "DELETE") {
        const id = decodeURIComponent(url.pathname.slice("/api/shell-commands/".length));
        commands = commands.filter((item) => item.id !== id);
        return jsonResponse({ deleted: true });
      }
      return jsonResponse({ message: "Unexpected request" }, 500);
    });
    render(
      <ShellCommandLibrary
        onOpenShell={vi.fn()}
        onSelect={vi.fn()}
        selecting={false}
        task={task}
        token="token"
      />,
    );
    const trigger = screen.getByRole("button", { name: "Select commands for Shell" });
    fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
    const panel = await screen.findByRole("dialog", { name: "Shell commands" });
    await waitFor(() => {
      expect(
        within(panel).getByRole("button", { name: "Run command Build sample" }),
      ).toBeInTheDocument();
    });
    await expectNoA11yViolations(panel);

    fireEvent.click(within(panel).getByRole("button", { name: "Pin Common command" }));
    await waitFor(() => {
      expect(panel.querySelector(".shell-command-open strong")).toHaveTextContent("Common command");
    });
    fireEvent.mouseEnter(within(panel).getByRole("button", { name: "Run command Common command" }));
    const preview = await screen.findByRole("tooltip", { name: "Command preview: Common command" });
    expect(preview).toHaveTextContent("printf 'COMMON\\n'");
    fireEvent.mouseLeave(preview);

    fireEvent.change(within(panel).getByRole("searchbox", { name: "Search commands" }), {
      target: { value: "Build SECOND" },
    });
    await waitFor(() => {
      expect(
        within(panel).queryByRole("button", { name: "Run command Common command" }),
      ).not.toBeInTheDocument();
      expect(
        within(panel).getByRole("button", { name: "Run command Build sample" }),
      ).toBeInTheDocument();
    });
    fireEvent.change(within(panel).getByRole("searchbox", { name: "Search commands" }), {
      target: { value: "" },
    });

    await waitFor(() => {
      expect(
        within(panel).getByRole("button", { name: "Delete command Common command" }),
      ).toBeInTheDocument();
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Delete command Common command" }));
    const confirmation = screen.getByRole("alertdialog", { name: "Delete command?" });
    await expectNoA11yViolations(confirmation);
    fireEvent.click(within(confirmation).getByRole("button", { name: "Delete command" }));
    await waitFor(() => {
      expect(
        within(panel).queryByRole("button", { name: "Run command Common command" }),
      ).not.toBeInTheDocument();
    });

    await waitFor(() => {
      expect(
        within(panel).getByRole("button", { name: "Run command Build sample" }),
      ).toBeInTheDocument();
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Run command Build sample" }));
    const runDialog = await screen.findByRole("dialog", { name: "Run in Shell" });
    expect(within(runDialog).getByLabelText("Shell command to run")).toHaveValue(
      "printf 'FIRST\\n'\nprintf 'SECOND\\n'",
    );
    await expectNoA11yViolations(runDialog);
    fireEvent.click(within(runDialog).getByRole("button", { name: "Cancel" }));
  });
});

describe("SkillLibrary", () => {
  it("loads personal skills, supports full-content search and previews, and gates deletion", async () => {
    const library: SkillLibraryResponse = {
      backendId: "codex",
      locations: [
        {
          id: "a".repeat(24),
          scope: "personal",
          directory: "/tmp/.codex/skills",
          primary: true,
        },
      ],
      skills: [
        {
          id: `${"a".repeat(24)}:review-check`,
          locationId: "a".repeat(24),
          scope: "personal",
          name: "review-check",
          title: "Review check",
          description: "Use for reviewing sample changes.",
          path: "/tmp/.codex/skills/review-check/SKILL.md",
          content:
            "---\nname: review-check\ndescription: Use for reviewing sample changes.\n---\n\n# Review check\n\nSkillBodyNeedle 中文流程\n",
          revision: "b".repeat(64),
          invocation: "$review-check",
        },
      ],
      skipped: 0,
    };
    let canDelete = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/health") {
        return jsonResponse({
          features: { nativeSkills: 1, nativeSkillDeletion: canDelete ? 1 : 0 },
        });
      }
      if ((init?.method ?? "GET") === "GET") return jsonResponse(library);
      return jsonResponse({ message: "Unexpected request" }, 500);
    });
    render(<SkillLibrary task={task} token="token" />);
    const trigger = await screen.findByRole("button", { name: "Skill library" });
    await waitFor(() => expect(trigger).toBeEnabled());
    fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
    const panel = await screen.findByRole("dialog", { name: "Skill library" });
    const edit = await within(panel).findByRole("button", { name: "Edit skill review-check" });
    expect(within(panel).getByRole("button", { name: "Delete skill review-check" })).toBeDisabled();
    expect(within(panel).queryByRole("button", { name: "Use" })).not.toBeInTheDocument();
    fireEvent.mouseEnter(edit);
    const preview = await screen.findByRole("tooltip", { name: "Skill preview: Review check" });
    expect(preview).toHaveTextContent("SkillBodyNeedle 中文流程");
    fireEvent.mouseLeave(preview);

    fireEvent.change(within(panel).getByRole("searchbox", { name: "Search skills" }), {
      target: { value: "SkillBodyNeedle 中文流程" },
    });
    await waitFor(() => expect(edit).toBeInTheDocument());
    await expectNoA11yViolations(panel);

    canDelete = true;
    fireEvent.click(within(panel).getByRole("button", { name: "Close skill library" }));
  });
});

class MockActivitySocket extends EventTarget {
  readonly sent: string[] = [];
  readyState = 0;

  constructor(readonly url: string) {
    super();
  }

  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  send(data: string): void {
    this.sent.push(data);
  }

  message(data: unknown): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
  }

  close(): void {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}
