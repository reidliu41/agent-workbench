import type {
  BackendStatus,
  RuntimeConfigResponse,
  SystemDoctorResponse,
} from "@agent-workbench/protocol";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { parseRichMessage, RichMessage } from "../components/RichMessage";
import { SessionNotesPanel } from "../components/SessionNotesPanel";
import { SettingsWorkspace } from "../features/settings/SettingsWorkspace";
import { expectNoA11yViolations } from "./setup";

describe("RichMessage", () => {
  it("parses headings, lists, inline code, links, and fenced code blocks", () => {
    const blocks = parseRichMessage(
      "## Plan\n- Inspect `src/App.tsx`\n- Open [docs](https://example.invalid)\n```ts\nconst ok = true;\n```",
    );
    expect(blocks.map((block) => block.kind)).toEqual(["heading", "list", "code"]);

    const { container } = render(
      <RichMessage
        text={"## Plan\n- Inspect **important** `src/App.tsx` via [docs](https://example.invalid)"}
      />,
    );
    expect(screen.getByRole("heading", { level: 3, name: "Plan" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "docs" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
    expect(container.querySelector("code")).toHaveTextContent("src/App.tsx");
  });
});

describe("SettingsWorkspace", () => {
  const backends: BackendStatus[] = [
    { id: "codex", name: "Codex CLI", kind: "codex", available: true, capabilities: [] },
    {
      id: "claude",
      name: "Claude Code",
      kind: "claude",
      available: false,
      capabilities: [],
      details: "Not installed",
    },
  ];
  const config: RuntimeConfigResponse = {
    host: "127.0.0.1",
    port: 3031,
    security: { allInterfaces: false, tokenSource: "generated" },
    storage: { type: "sqlite", path: "/tmp/workbench.db" },
    worktrees: { root: "/tmp/worktrees" },
    terminal: { command: "/bin/bash" },
    backendCommands: [{ id: "codex", label: "Codex CLI", command: "codex", envVar: "CODEX_BIN" }],
  };
  const doctor: SystemDoctorResponse = {
    host: "127.0.0.1",
    port: 3031,
    checks: [{ name: "git", ok: true, output: "git version 2.47" }],
    storage: { path: "/tmp/workbench.db", exists: true, backupExists: true },
    warnings: [],
  };

  it("renders runtime configuration, health badges, and passes axe-core checks", async () => {
    const onRefresh = vi.fn();
    const { container } = render(
      <SettingsWorkspace
        backends={backends}
        config={config}
        doctor={doctor}
        doctorRunning={false}
        onRefresh={onRefresh}
      />,
    );
    expect(screen.getAllByText("127.0.0.1:3031").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.getByText("Offline")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Refresh/i }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    await expectNoA11yViolations(container);
  });
});

describe("SessionNotesPanel", () => {
  it("switches to editor, saves notes, and passes axe-core checks", async () => {
    const task = {
      id: "task-1",
      title: "Demo",
      backendId: "codex",
      status: "idle",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      notes: "Initial note",
    };
    const onSave = vi.fn().mockResolvedValue({ ...task, notes: "Updated note" });
    const { container } = render(
      <SessionNotesPanel
        onSave={onSave}
        task={task as unknown as import("@agent-workbench/protocol").Task}
      />,
    );
    expect(screen.getByText("Initial note")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Edit/i }));
    const textarea = screen.getByRole("textbox", { name: "Session notes" });
    fireEvent.change(textarea, { target: { value: "Updated note" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/i }));
    expect(onSave).toHaveBeenCalledWith("Updated note");
    await expectNoA11yViolations(container);
  });
});
