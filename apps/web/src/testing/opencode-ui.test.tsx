import type {
  BackendStatus,
  NativeCliSession,
  RuntimeConfigResponse,
  SystemDoctorResponse,
} from "@agent-workbench/protocol";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentSelector, isVisibleAgent } from "../components/AgentSelector";
import { SettingsWorkspace } from "../features/settings/SettingsWorkspace";
import { SessionActionsMenu } from "../SessionActions";
import { expectNoA11yViolations } from "./setup";

const backends: BackendStatus[] = [
  { id: "codex", name: "Codex CLI", kind: "codex", available: true, capabilities: [] },
  { id: "claude", name: "Claude Code", kind: "claude", available: true, capabilities: [] },
  { id: "opencode", name: "OpenCode", kind: "opencode", available: true, capabilities: [] },
  { id: "gemini-acp", name: "Gemini CLI", kind: "gemini", available: true, capabilities: [] },
  { id: "qwen", name: "Qwen Code", kind: "qwen", available: true, capabilities: [] },
  { id: "copilot", name: "GitHub Copilot CLI", kind: "copilot", available: true, capabilities: [] },
  {
    id: "brainstorm-mix",
    name: "Brainstorm Mix",
    kind: "brainstorm",
    available: true,
    capabilities: [],
  },
];

const config: RuntimeConfigResponse = {
  backendCommands: [
    { command: "gemini", envVar: "GEMINI_CLI_COMMAND", id: "gemini-acp", label: "Gemini CLI ACP" },
    { command: "codex", envVar: "CODEX_CLI_COMMAND", id: "codex", label: "Codex CLI terminal" },
    {
      command: "claude",
      envVar: "CLAUDE_CODE_COMMAND",
      id: "claude",
      label: "Claude Code terminal",
    },
    {
      command: "opencode",
      envVar: "OPENCODE_CLI_COMMAND",
      id: "opencode",
      label: "OpenCode terminal",
    },
    { command: "qwen", envVar: "QWEN_CODE_COMMAND", id: "qwen", label: "Qwen Code terminal" },
    { command: "workbench", id: "brainstorm-mix", label: "Brainstorm Mix" },
    { command: "bash", id: "generic-pty", label: "Generic CLI fallback" },
  ],
  host: "127.0.0.1",
  port: 3030,
  security: { allInterfaces: false, tokenSource: "generated" },
  storage: { path: "/tmp/store.json", type: "json" },
  terminal: { command: "gemini" },
  worktrees: { root: "/tmp/worktrees" },
};

const doctor: SystemDoctorResponse = {
  checks: [
    { name: "node", ok: true, output: "v24" },
    { name: "git", ok: true, output: "git version 2" },
    { name: "gemini", ok: false, output: "" },
    { name: "codex", ok: true, output: "0.5" },
    { name: "claude", ok: true, output: "2" },
    { name: "opencode", ok: true, output: "2.5.1" },
    { name: "qwen", ok: false, output: "" },
  ],
  host: "127.0.0.1",
  port: 3030,
  storage: { backupExists: true, exists: true, path: "/tmp/store.json" },
  warnings: [
    "Gemini CLI is not available; structured Gemini ACP sessions will not work until it is installed and authenticated.",
    "Qwen Code is not available; Qwen terminal sessions will not work until it is installed and authenticated.",
  ],
};

const opencodeSession: NativeCliSession = {
  backendId: "opencode",
  backendName: "OpenCode",
  id: "ses_0123456789abcdef01234567",
  taskId: "task-opencode",
  cwd: "/workspace/demo",
  displayName: "OpenCode demo",
  firstUserMessage: "Hello",
  startTime: "2026-01-01T00:00:00Z",
  lastUpdated: "2026-01-01T00:00:00Z",
  messageCount: 1,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("v0.3.4 OpenCode agent selector", () => {
  it("offers only the visible agents and reports visibility", () => {
    const visible = ["codex", "claude", "opencode", "hermes", "brainstorm-mix"];
    for (const backend of backends) {
      expect(isVisibleAgent(backend.id)).toBe(visible.includes(backend.id));
    }
    render(<AgentSelector backends={backends} onChange={vi.fn()} value="codex" />);
    const trigger = screen.getByRole("combobox", { name: "Agent" });
    expect(trigger).toHaveTextContent("Codex CLI");
    fireEvent.click(trigger);
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "Codex CLI",
      "Claude Code",
      "OpenCode",
      "HMad Hermes",
      "Brainstorm Mix",
    ]);
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Codex CLI");
    expect(screen.getByRole("option", { name: /OpenCode/ })).not.toHaveAttribute("aria-disabled");
  });

  it("selects an agent and closes the menu", () => {
    const onChange = vi.fn();
    render(<AgentSelector backends={backends} onChange={onChange} value="codex" />);
    fireEvent.click(screen.getByRole("combobox", { name: "Agent" }));
    fireEvent.click(screen.getByRole("option", { name: "OpenCode" }));
    expect(onChange).toHaveBeenCalledWith("opencode");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("keeps OpenCode disabled until the server detects it", () => {
    const onChange = vi.fn();
    render(
      <AgentSelector
        backends={backends.filter((b) => b.id !== "opencode")}
        onChange={onChange}
        value="codex"
      />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Agent" }));
    const option = screen.getByRole("option", { name: "OpenCode" });
    expect(option).toHaveAttribute("aria-disabled", "true");
    expect(option).toHaveAttribute("title", "Restart Workbench to enable OpenCode");
    fireEvent.click(option);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("supports keyboard navigation and Escape without stealing focus on hover", async () => {
    const onChange = vi.fn();
    const { container } = render(
      <AgentSelector backends={backends} onChange={onChange} value="codex" />,
    );
    const trigger = screen.getByRole("combobox", { name: "Agent" });
    const option = (index: number): HTMLElement => {
      const option = screen.getAllByRole("option")[index];
      if (!option) throw new Error(`Missing option ${index}`);
      return option;
    };
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    // Hovering opens the menu but must keep the current focus untouched.
    fireEvent.pointerEnter(container.querySelector(".agent-selector") as HTMLElement, {
      pointerType: "mouse",
    });
    await waitFor(() => expect(screen.getByRole("listbox")).toBeInTheDocument());
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    fireEvent.keyDown(option(0), { key: "ArrowDown" });
    fireEvent.keyDown(option(1), { key: "Home" });
    fireEvent.keyDown(option(0), { key: "End" });
    fireEvent.keyDown(option(4), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    fireEvent.keyDown(option(2), { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(option(2));
    expect(onChange).toHaveBeenCalledWith("opencode");
  });

  it("passes axe-core accessibility checks", async () => {
    const { container } = render(
      <AgentSelector backends={backends} onChange={vi.fn()} value="codex" />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Agent" }));
    await expectNoA11yViolations(container);
  });
});

describe("v0.3.4 Settings alignment with visible agents", () => {
  it("shows visible agents only and keeps shared prerequisites", () => {
    render(
      <SettingsWorkspace
        backends={backends}
        config={config}
        doctor={doctor}
        doctorRunning={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText("OpenCode")).toBeInTheDocument();
    expect(screen.getByText("Codex CLI")).toBeInTheDocument();
    expect(screen.queryByText("Gemini CLI")).not.toBeInTheDocument();
    expect(screen.queryByText("Qwen Code")).not.toBeInTheDocument();
    expect(screen.queryByText("GitHub Copilot CLI")).not.toBeInTheDocument();

    expect(screen.getByText("OpenCode terminal")).toBeInTheDocument();
    expect(screen.queryByText("Gemini CLI ACP")).not.toBeInTheDocument();
    expect(screen.queryByText("Generic CLI fallback")).not.toBeInTheDocument();

    expect(screen.getAllByText("opencode").length).toBe(2);
    expect(screen.queryByText("gemini")).not.toBeInTheDocument();
    expect(screen.getByText("node")).toBeInTheDocument();
    expect(screen.queryByText(/Gemini CLI is not available/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Qwen Code is not available/)).not.toBeInTheDocument();
  });

  it("hides the legacy terminal default when it is not a visible agent command", () => {
    render(
      <SettingsWorkspace
        backends={backends}
        config={{ ...config, terminal: { command: "gemini" } }}
        doctor={doctor}
        doctorRunning={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.queryByText("Terminal")).not.toBeInTheDocument();
  });

  it("keeps the terminal card for a visible agent command", () => {
    render(
      <SettingsWorkspace
        backends={backends}
        config={{ ...config, terminal: { command: "opencode" } }}
        doctor={doctor}
        doctorRunning={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText("Terminal")).toBeInTheDocument();
  });
});

describe("v0.3.4 OpenCode session deletion", () => {
  it("offers Delete for OpenCode sessions with a confirmed-native dialog", async () => {
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const trigger = document.createElement("button");
    document.body.append(trigger);
    const { container, unmount } = render(
      <SessionActionsMenu
        anchor={{ x: 100, y: 100, alignEnd: false, trigger }}
        loadBoard={vi.fn().mockResolvedValue({ todo: [], doing: [], done: [] })}
        newTabUrl="/?session=ses_demo"
        onClose={vi.fn()}
        onDelete={onDelete}
        onMove={vi.fn().mockResolvedValue(undefined)}
        onSave={vi.fn().mockResolvedValue(undefined)}
        session={opencodeSession}
      />,
    );
    const menu = screen.getByRole("menu", { name: "Session actions" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete OpenCode session?" });
    expect(within(dialog).getByText("ses_0123456789abcdef01234567")).toBeInTheDocument();
    expect(within(dialog).getByText(/OpenCode conversation/)).toBeInTheDocument();
    await expectNoA11yViolations(container);
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith(opencodeSession));
    unmount();
    trigger.remove();
  });
});
