import type { SavedPrompt, ShellSelectionTarget, Task } from "@agent-workbench/protocol";
import { SHELL_SELECTION_LIMIT } from "@agent-workbench/protocol";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectShellPanel } from "../ProjectShellPanel";
import { PromptLibrary } from "../PromptLibrary";
import { TerminalClipboardNotice } from "../TerminalClipboardNotice";
import { TerminalInputTrace } from "../TerminalInputTrace";
import { useTerminalLinkPreview } from "../TerminalLinkPopover";
import { TerminalQuestionNavigator } from "../TerminalQuestionNavigator";
import { TerminalShellAction } from "../TerminalShellAction";
import { TerminalZoomControls, useTerminalZoom } from "../TerminalZoomControls";
import type { TerminalClipboardState } from "../terminalClipboard";
import type { TerminalQuestionEntry } from "../terminalQuestions";
import { expectNoA11yViolations } from "./setup";

const mockTerminalSession = vi.hoisted(() => ({
  status: "running",
  cwd: "/workspace/demo",
  error: undefined as string | undefined,
  isAtBottom: true,
  clipboardState: undefined as TerminalClipboardState | undefined,
  reconnect: vi.fn(),
  clear: vi.fn(),
  stop: vi.fn(),
  scrollToBottom: vi.fn(),
  copyClipboard: vi.fn(),
  dismissClipboard: vi.fn(),
}));

vi.mock("../useTerminalSession", () => {
  const terminalRef = { current: undefined };
  return {
    useTerminalSession: () => {
      const containerRef = useRef<HTMLDivElement>(null);
      const connectionRef = useRef({
        reconnect: mockTerminalSession.reconnect,
        clear: mockTerminalSession.clear,
        stop: mockTerminalSession.stop,
        scrollToBottom: mockTerminalSession.scrollToBottom,
        copyClipboard: mockTerminalSession.copyClipboard,
        dismissClipboard: mockTerminalSession.dismissClipboard,
      });
      return {
        containerRef,
        terminalRef,
        connectionRef,
        status: mockTerminalSession.status,
        cwd: mockTerminalSession.cwd,
        error: mockTerminalSession.error,
        isAtBottom: mockTerminalSession.isAtBottom,
        questionEntries: [],
        clipboardState: mockTerminalSession.clipboardState,
        selection: undefined,
        selectionBox: undefined,
        selectionError: undefined,
        captureVersion: 0,
      };
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/");
  mockTerminalSession.status = "running";
  mockTerminalSession.cwd = "/workspace/demo";
  mockTerminalSession.error = undefined;
  mockTerminalSession.isAtBottom = true;
  mockTerminalSession.clipboardState = undefined;
  mockTerminalSession.reconnect.mockReset();
  mockTerminalSession.clear.mockReset();
  mockTerminalSession.stop.mockReset();
  mockTerminalSession.scrollToBottom.mockReset();
  mockTerminalSession.copyClipboard.mockReset();
  mockTerminalSession.dismissClipboard.mockReset();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubClipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-shell-1",
    projectId: "proj-1",
    backendId: "codex",
    title: "Shell Session",
    prompt: "Run diagnostics",
    status: "running",
    worktreePath: "/workspace/demo",
    createdAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-01T10:30:00Z",
    ...overrides,
  };
}

function ZoomHarness({ initial }: { initial: number }) {
  const [zoom, setZoom] = useTerminalZoom("test.terminal-zoom", initial);
  return <TerminalZoomControls setZoom={setZoom} zoom={zoom} />;
}

function UpperZoomHarness() {
  const [zoom, setZoom] = useState(190);
  return <TerminalZoomControls setZoom={setZoom} target="Shell" zoom={zoom} />;
}

function LinkPreviewHarness({ sessionId }: { sessionId: string }) {
  const { linkHandler, linkPreview } = useTerminalLinkPreview(sessionId);
  return (
    <div>
      <button
        onClick={(event) =>
          linkHandler.activate(event.nativeEvent, "https://docs.example.com/guide?tab=1", {
            start: { x: 1, y: 1 },
            end: { x: 20, y: 1 },
          })
        }
        type="button"
      >
        Trigger HTTPS link
      </button>
      <button
        onClick={(event) =>
          linkHandler.activate(event.nativeEvent, "javascript:alert(1)", {
            start: { x: 1, y: 1 },
            end: { x: 10, y: 1 },
          })
        }
        type="button"
      >
        Trigger unsafe link
      </button>
      {linkPreview}
    </div>
  );
}

describe("PromptLibrary", () => {
  const basePrompts: SavedPrompt[] = [
    {
      id: "prompt-1",
      title: "Review diff",
      content: "Inspect the staged git diff for edge cases.",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
    {
      id: "prompt-2",
      title: "Write tests",
      content: "Add unit tests covering failure paths.",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ];

  it("handles saved prompts, Send with Enter never submitting, temporary content toggle, insert/copy, and passes a11y", async () => {
    const writeText = stubClipboard();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(basePrompts));
    const onInsert = vi.fn();

    const { container } = render(
      <PromptLibrary canInsert onInsert={onInsert} token="tok-prompts" />,
    );

    const toggleButton = screen.getByRole("button", { name: "Prompt library" });
    expect(toggleButton).toHaveAttribute("aria-expanded", "false");
    await expectNoA11yViolations(container);

    fireEvent.click(toggleButton);
    expect(toggleButton).toHaveAttribute("aria-expanded", "true");

    const dialog = screen.getByRole("dialog", { name: "Prompt library" });
    await waitFor(() => {
      expect(within(dialog).getByText("Review diff")).toBeInTheDocument();
      expect(within(dialog).getByText("Write tests")).toBeInTheDocument();
    });

    await expectNoA11yViolations(dialog);

    // Checking "Send with Enter" must NEVER submit by itself
    const sendEnterCheckbox = within(dialog).getByRole("checkbox", {
      name: "Send with Enter for Review diff",
    });
    expect(sendEnterCheckbox).not.toBeChecked();
    fireEvent.click(sendEnterCheckbox);
    expect(sendEnterCheckbox).toBeChecked();
    expect(onInsert).not.toHaveBeenCalled();

    // Temporary content triangle button toggles aria-expanded & .has-content
    const tempToggle = within(dialog).getByRole("button", {
      name: "Temporary content for Review diff",
    });
    expect(tempToggle).toHaveAttribute("aria-expanded", "false");
    expect(tempToggle).not.toHaveClass("has-content");

    fireEvent.click(tempToggle);
    expect(tempToggle).toHaveAttribute("aria-expanded", "true");

    const tempDialog = screen.getByRole("dialog", { name: "Temporary content" });
    const tempTextarea = within(tempDialog).getByRole("textbox", {
      name: "Temporary content for Review diff",
    });
    fireEvent.change(tempTextarea, { target: { value: "PR #42 context" } });
    expect(tempToggle).toHaveClass("has-content");
    await expectNoA11yViolations(tempDialog);

    fireEvent.click(within(tempDialog).getByRole("button", { name: "Done" }));
    expect(tempToggle).toHaveAttribute("aria-expanded", "false");
    expect(tempToggle).toHaveClass("has-content");

    // Copy combines temporary content + prompt content
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy Review diff" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        "PR #42 context\n\nInspect the staged git diff for edge cases.",
      );
      expect(within(dialog).getByRole("button", { name: "Copy Review diff" })).toHaveTextContent(
        "Copied",
      );
    });

    // Insert sends combined content with submit = true because Send with Enter is checked
    fireEvent.click(within(dialog).getByRole("button", { name: "Insert Review diff" }));
    expect(onInsert).toHaveBeenCalledWith(
      "PR #42 context\n\nInspect the staged git diff for edge cases.",
      true,
    );

    // Reopen and verify default unchecked prompt inserts with submit = false
    fireEvent.click(toggleButton);
    const reopened = screen.getByRole("dialog", { name: "Prompt library" });
    await waitFor(() => {
      expect(within(reopened).getByText("Write tests")).toBeInTheDocument();
    });
    fireEvent.click(within(reopened).getByRole("button", { name: "Insert Write tests" }));
    expect(onInsert).toHaveBeenLastCalledWith("Add unit tests covering failure paths.", false);
  });

  it("supports creating, editing, and deleting prompts and disabling insert when disconnected with zero a11y violations", async () => {
    let store: SavedPrompt[] = [...basePrompts];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET") return jsonResponse(store);
      if (method === "POST") {
        const body = JSON.parse(String(init?.body)) as { title: string; content: string };
        const created: SavedPrompt = {
          id: "prompt-3",
          title: body.title,
          content: body.content,
          createdAt: "2026-01-02T00:00:00Z",
          updatedAt: "2026-01-02T00:00:00Z",
        };
        store = [...store, created];
        return jsonResponse(created, 201);
      }
      if (method === "PUT") {
        const body = JSON.parse(String(init?.body)) as { title: string; content: string };
        const id = url.split("/api/prompts/")[1]?.split("?")[0] ?? "";
        const updated: SavedPrompt = {
          id,
          title: body.title,
          content: body.content,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-03T00:00:00Z",
        };
        store = store.map((item) => (item.id === id ? updated : item));
        return jsonResponse(updated);
      }
      if (method === "PATCH") {
        const id = decodeURIComponent(url.split("/api/prompts/")[1]?.split("/pin")[0] ?? "");
        const body = JSON.parse(String(init?.body)) as { pinned: boolean };
        const updated = store.find((item) => item.id === id);
        if (!updated) return jsonResponse({ message: "Prompt not found." }, 404);
        Object.assign(updated, body);
        return jsonResponse(updated);
      }
      if (method === "DELETE") {
        const id = url.split("/api/prompts/")[1]?.split("?")[0] ?? "";
        store = store.filter((item) => item.id !== id);
        return jsonResponse({ ok: true });
      }
      return jsonResponse({}, 404);
    });

    render(<PromptLibrary canInsert={false} onInsert={vi.fn()} token="tok-crud" />);
    fireEvent.click(screen.getByRole("button", { name: "Prompt library" }));

    const dialog = screen.getByRole("dialog", { name: "Prompt library" });
    await waitFor(() => {
      expect(within(dialog).getByText("Review diff")).toBeInTheDocument();
    });
    expect(within(dialog).getByRole("button", { name: "Insert Review diff" })).toBeDisabled();
    expect(
      within(dialog).getByText("Connect the terminal to insert a prompt."),
    ).toBeInTheDocument();

    // Create a new prompt
    fireEvent.click(within(dialog).getByRole("button", { name: "+ New prompt" }));
    expect(
      within(dialog).getByRole("heading", { level: 3, name: "New prompt" }),
    ).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Title"), {
      target: { value: "Release checklist" },
    });
    fireEvent.change(within(dialog).getByLabelText("Prompt"), {
      target: { value: "Verify changelog and semver bump." },
    });
    await expectNoA11yViolations(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save prompt" }));

    await waitFor(() => {
      expect(within(dialog).getByText("Release checklist")).toBeInTheDocument();
    });

    // Edit existing prompt
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit Release checklist" }));
    expect(
      within(dialog).getByRole("heading", { level: 3, name: "Edit prompt" }),
    ).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Title"), {
      target: { value: "Release checklist v2" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save prompt" }));

    await waitFor(() => {
      expect(within(dialog).getByText("Release checklist v2")).toBeInTheDocument();
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Pin Release checklist v2" }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: "Unpin Release checklist v2" }),
      ).toHaveAttribute("aria-pressed", "true");
    });
    expect(dialog.querySelector(".prompt-library-insert strong")).toHaveTextContent(
      "Release checklist v2",
    );

    const search = within(dialog).getByRole("searchbox", { name: "Search prompts" });
    fireEvent.change(search, { target: { value: "Release changelog" } });
    await waitFor(() => {
      expect(
        within(dialog).queryByRole("button", { name: "Insert Review diff" }),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).getByRole("button", { name: "Insert Release checklist v2" }),
      ).toBeInTheDocument();
    });
    fireEvent.change(search, { target: { value: "" } });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: "Insert Review diff" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete prompt Release checklist v2" }),
    );
    const confirmation = screen.getByRole("alertdialog", { name: "Delete prompt?" });
    expect(confirmation).toHaveTextContent("Release checklist v2");
    expect(confirmation).toHaveTextContent("Your sessions and files will stay unchanged.");
    expect(within(confirmation).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await expectNoA11yViolations(confirmation);

    fireEvent.click(within(confirmation).getByRole("button", { name: "Delete prompt" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog", { name: "Delete prompt?" })).not.toBeInTheDocument();
      expect(within(dialog).queryByText("Release checklist v2")).not.toBeInTheDocument();
    });
  });
});

describe("TerminalZoomControls", () => {
  it("steps zoom in/out within 80%-200% bounds with aria-live output and zero a11y violations", async () => {
    const { container, unmount } = render(<ZoomHarness initial={90} />);
    const toolbar = screen.getByRole("toolbar", { name: "Terminal zoom" });
    const output = within(toolbar).getByRole("status", { name: "Terminal zoom percentage" });
    const zoomOut = within(toolbar).getByRole("button", { name: "Zoom out" });
    const zoomIn = within(toolbar).getByRole("button", { name: "Zoom in" });

    expect(output).toHaveAttribute("aria-live", "polite");
    expect(output).toHaveTextContent("90%");
    expect(zoomOut).not.toBeDisabled();

    fireEvent.click(zoomOut);
    expect(output).toHaveTextContent("80%");
    expect(zoomOut).toBeDisabled();

    fireEvent.click(zoomIn);
    expect(output).toHaveTextContent("90%");
    await expectNoA11yViolations(container);

    unmount();
    window.localStorage.clear();

    // Verify upper bound 200%
    const upper = render(<UpperZoomHarness />);
    const shellZoomIn = screen.getByRole("button", { name: "Shell zoom in" });
    const shellOutput = screen.getByRole("status", { name: "Shell zoom percentage" });
    expect(shellOutput).toHaveTextContent("190%");
    fireEvent.click(shellZoomIn);
    expect(shellOutput).toHaveTextContent("200%");
    expect(shellZoomIn).toBeDisabled();
    await expectNoA11yViolations(upper.container);
  });
});

describe("TerminalClipboardNotice", () => {
  it("renders pending, copying, and blocked states, suppresses copied/empty, and passes a11y", async () => {
    const onCopy = vi.fn();
    const onDismiss = vi.fn();

    const { container, rerender } = render(
      <TerminalClipboardNotice onCopy={onCopy} onDismiss={onDismiss} state={undefined} />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <TerminalClipboardNotice
        onCopy={onCopy}
        onDismiss={onDismiss}
        state={{ text: "done", status: "copied" }}
      />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <TerminalClipboardNotice
        onCopy={onCopy}
        onDismiss={onDismiss}
        state={{ text: "npm test", status: "pending" }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Text is ready to copy.");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(onCopy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss clipboard notice" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await expectNoA11yViolations(container);

    rerender(
      <TerminalClipboardNotice
        onCopy={onCopy}
        onDismiss={onDismiss}
        state={{ text: "npm test", status: "copying" }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Copying…");
    expect(screen.queryByRole("button", { name: "Copy" })).not.toBeInTheDocument();

    rerender(
      <TerminalClipboardNotice
        onCopy={onCopy}
        onDismiss={onDismiss}
        state={{ text: "echo fallback", status: "blocked" }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Browser copy was blocked. Click Copy to retry.",
    );
    expect(screen.getByRole("textbox", { name: "Text to copy" })).toHaveValue("echo fallback");
    await expectNoA11yViolations(container);
  });
});

describe("TerminalQuestionNavigator", () => {
  const questions: TerminalQuestionEntry[] = [
    {
      id: "q-1",
      text: "Explain how the session board persists column ordering.",
      available: true,
    },
    {
      id: "q-2",
      text: "Summarize the terminal zoom bounds.",
      available: false,
    },
  ];

  it("toggles panel, previews tooltips, jumps to questions, shows unavailable notice, and passes a11y", async () => {
    const onToggle = vi.fn();
    const onJump = vi.fn(async (id: string) => id === "q-1");

    const { container, rerender } = render(
      <TerminalQuestionNavigator
        loading={false}
        onJump={onJump}
        onToggle={onToggle}
        open={false}
        questions={questions}
      />,
    );

    const toggle = screen.getByRole("button", { name: "Question navigator" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(true);

    rerender(
      <TerminalQuestionNavigator
        loading={false}
        onJump={onJump}
        onToggle={onToggle}
        open
        questions={questions}
      />,
    );

    const panel = screen.getByRole("region", { name: "Questions" });
    const [firstRow, secondRow] = within(panel)
      .getAllByRole("button")
      .filter((btn) => btn.classList.contains("terminal-question-row"));
    expect(firstRow).toBeDefined();
    expect(secondRow).toBeDefined();

    // Focus reveals tooltip with full text
    if (secondRow) fireEvent.focus(secondRow);
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip).toHaveTextContent("Summarize the terminal zoom bounds.");
    expect(tooltip).toHaveTextContent("Not currently located in the terminal history.");

    await expectNoA11yViolations(container);

    // Jump to available question marks aria-current="location"
    if (firstRow) fireEvent.click(firstRow);
    await waitFor(() => {
      expect(onJump).toHaveBeenCalledWith("q-1");
      expect(firstRow).toHaveAttribute("aria-current", "location");
    });

    // Jump to unavailable question surfaces status notice
    if (secondRow) fireEvent.click(secondRow);
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/not in the loaded terminal history/i);
    });

    // Escape dismisses navigator
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("renders empty and error states cleanly with zero a11y violations", async () => {
    const { container } = render(
      <TerminalQuestionNavigator
        error="Could not fetch question history."
        loading={false}
        onJump={vi.fn()}
        onToggle={vi.fn()}
        open
        questions={[]}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Could not fetch question history.");
    expect(screen.getByText("No sent questions yet.")).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });
});

describe("TerminalLinkPopover (useTerminalLinkPreview)", () => {
  it("opens preview for safe HTTP(S) links, rejects non-HTTP schemes, dismisses on Escape, and passes a11y", async () => {
    const { rerender } = render(<LinkPreviewHarness sessionId="sess-1" />);

    fireEvent.click(screen.getByRole("button", { name: "Trigger unsafe link" }));
    expect(screen.queryByRole("dialog", { name: "Open link" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Trigger HTTPS link" }));
    const dialog = screen.getByRole("dialog", { name: "Open link" });
    const anchor = within(dialog).getByRole("link", { name: "Open link in a new tab" });
    expect(anchor).toHaveAttribute("href", "https://docs.example.com/guide?tab=1");
    expect(anchor).toHaveAttribute("target", "_blank");
    expect(within(dialog).getByText("docs.example.com")).toBeInTheDocument();

    await expectNoA11yViolations(dialog);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Open link" })).not.toBeInTheDocument();

    // Changing sessionId clears open link preview
    fireEvent.click(screen.getByRole("button", { name: "Trigger HTTPS link" }));
    expect(screen.getByRole("dialog", { name: "Open link" })).toBeInTheDocument();
    rerender(<LinkPreviewHarness sessionId="sess-2" />);
    expect(screen.queryByRole("dialog", { name: "Open link" })).not.toBeInTheDocument();
  });
});

describe("TerminalShellAction", () => {
  const readyTarget: ShellSelectionTarget = {
    state: "ready",
    cwd: "/workspace/demo",
    shellId: "shell-1",
    revision: 2,
  };

  it("loads destination, edits selected commands, submits to shell, handles Cancel/Escape, and passes a11y", async () => {
    const postPayloads: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      if (init?.method === "POST") {
        postPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return jsonResponse({ ok: true });
      }
      return jsonResponse(readyTarget);
    });

    const onOpenShell = vi.fn();
    const onFocusTerminal = vi.fn();
    const onDismissSelection = vi.fn();

    const { rerender } = render(
      <TerminalShellAction
        onDismissSelection={onDismissSelection}
        onFocusTerminal={onFocusTerminal}
        onOpenShell={onOpenShell}
        selection={{ text: "npm run lint\nnpm test", x: 100, y: 120 }}
        sessionId="sess-shell-1"
        sessionTitle="Web Refactor"
        token="tok-shell"
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Run in Shell" });
    await waitFor(() => {
      expect(within(dialog).getByText("/workspace/demo")).toBeInTheDocument();
      expect(within(dialog).getByText("Existing Shell · empty prompt")).toBeInTheDocument();
    });

    const commandsBox = within(dialog).getByRole("textbox", { name: "Selected commands" });
    expect(commandsBox).toHaveValue("npm run lint\nnpm test");
    expect(within(dialog).getByText("2 lines · editable")).toBeInTheDocument();

    await expectNoA11yViolations(dialog);

    fireEvent.change(commandsBox, { target: { value: "npm run typecheck" } });
    expect(within(dialog).getByText("1 line · editable")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: /Run in Shell/i }));
    await waitFor(() => {
      expect(postPayloads).toHaveLength(1);
      expect(postPayloads[0]?.content).toBe("npm run typecheck");
      expect(onDismissSelection).toHaveBeenCalledTimes(1);
      expect(onOpenShell).toHaveBeenCalledTimes(1);
    });

    // Null selection renders nothing
    rerender(
      <TerminalShellAction
        onDismissSelection={onDismissSelection}
        onFocusTerminal={onFocusTerminal}
        onOpenShell={onOpenShell}
        selection={undefined}
        sessionId="sess-shell-1"
        sessionTitle="Web Refactor"
        token="tok-shell"
      />,
    );
    expect(screen.queryByRole("dialog", { name: "Run in Shell" })).not.toBeInTheDocument();
  });

  it("disables Run in Shell when target is blocked or selection exceeds limit, and cancels on Escape", async () => {
    const blockedTarget: ShellSelectionTarget = {
      state: "blocked",
      cwd: "/workspace/demo",
      shellId: "shell-1",
      revision: 3,
      reason: "Shell is currently running a foreground command.",
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(blockedTarget));

    const onFocusTerminal = vi.fn();
    const onDismissSelection = vi.fn();

    render(
      <TerminalShellAction
        onDismissSelection={onDismissSelection}
        onFocusTerminal={onFocusTerminal}
        onOpenShell={vi.fn()}
        selection={{ text: "a".repeat(SHELL_SELECTION_LIMIT + 1), x: 50, y: 50 }}
        sessionId="sess-shell-2"
        sessionTitle="Blocked Shell"
        token="tok-shell"
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Run in Shell" });
    await waitFor(() => {
      expect(
        within(dialog).getByText("Shell is currently running a foreground command."),
      ).toBeInTheDocument();
    });
    expect(
      within(dialog).getByText("Selection exceeds 65,536 characters. Select a smaller block."),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /Run in Shell/i })).toBeDisabled();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismissSelection).toHaveBeenCalledTimes(1);
    expect(onFocusTerminal).toHaveBeenCalledTimes(1);
  });
});

describe("TerminalInputTrace", () => {
  it("hides without ?inputDebug=1 and renders interactive trace dialog when enabled with zero a11y violations", async () => {
    const writeText = stubClipboard();
    const read = vi.fn().mockReturnValue('{"format":"terminal-input-v3","events":[]}');

    const first = render(<TerminalInputTrace read={read} />);
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();

    window.history.replaceState({}, "", "/?inputDebug=1");
    const { container } = render(<TerminalInputTrace read={read} />);

    const trigger = screen.getByRole("button", { name: "Input trace" });
    fireEvent.click(trigger);
    expect(read).toHaveBeenCalledTimes(1);

    const dialog = screen.getByRole("dialog", { name: "Input event trace" });
    expect(within(dialog).getByRole("textbox", { name: "Input trace report" })).toHaveValue(
      '{"format":"terminal-input-v3","events":[]}',
    );
    await expectNoA11yViolations(container);

    fireEvent.click(within(dialog).getByRole("button", { name: "Copy trace" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('{"format":"terminal-input-v3","events":[]}');
      expect(within(dialog).getByRole("button", { name: "Copied" })).toBeInTheDocument();
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Input event trace" })).not.toBeInTheDocument();
  });
});

describe("ProjectShellPanel", () => {
  it("renders empty placeholder when no task is selected with zero a11y violations", async () => {
    const { container } = render(<ProjectShellPanel token="tok-shell" />);
    expect(screen.getByText("Select a session to open a shell.")).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it("renders shell controls, zoom, clipboard notice, scroll-to-bottom button, error banner, and passes a11y", async () => {
    const task = makeTask();
    mockTerminalSession.status = "running";
    mockTerminalSession.cwd = "/workspace/demo";
    mockTerminalSession.isAtBottom = false;
    mockTerminalSession.error = "Shell socket temporarily disconnected.";
    mockTerminalSession.clipboardState = { text: "ls -la", status: "blocked" };

    const { container, rerender } = render(<ProjectShellPanel task={task} token="tok-shell" />);

    expect(screen.getByRole("heading", { level: 3, name: "Shell" })).toBeInTheDocument();
    expect(screen.getByText("/workspace/demo")).toBeInTheDocument();
    expect(screen.getByText("running")).toBeInTheDocument();
    expect(screen.getByText("Shell socket temporarily disconnected.")).toBeInTheDocument();
    expect(screen.getByRole("toolbar", { name: "Shell zoom" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Text to copy" })).toHaveValue("ls -la");

    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(mockTerminalSession.reconnect).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(mockTerminalSession.clear).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(mockTerminalSession.stop).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Back to bottom" }));
    expect(mockTerminalSession.scrollToBottom).toHaveBeenCalledTimes(1);

    await expectNoA11yViolations(container);

    // Exited state swaps Reconnect -> Start and disables Stop
    mockTerminalSession.status = "exited";
    mockTerminalSession.error = undefined;
    mockTerminalSession.isAtBottom = true;
    mockTerminalSession.clipboardState = undefined;
    rerender(<ProjectShellPanel task={makeTask({ id: "task-shell-2" })} token="tok-shell" />);

    expect(screen.getByRole("button", { name: "Start" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Back to bottom" })).not.toBeInTheDocument();
    await expectNoA11yViolations(container);
  });
});
