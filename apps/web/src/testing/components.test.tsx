import type {
  BackendStatus,
  RuntimeConfigResponse,
  SystemDoctorResponse,
} from "@agent-workbench/protocol";
import { fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { networkErrorMessage } from "../App";
import { apiFetch, getToken, isAuthError, stripTokenFromUrl } from "../auth";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { parseRichMessage, RichMessage } from "../components/RichMessage";
import { SessionNotesPanel } from "../components/SessionNotesPanel";
import { SettingsWorkspace } from "../features/settings/SettingsWorkspace";
import { rememberNavigationSnapshot } from "../useWorkspaceNavigation";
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

describe("workspace navigation snapshots", () => {
  it("caps retained entries at 100 and evicts the oldest insertion", () => {
    const snapshots = new Map<string, number>();
    for (let id = 0; id <= 100; id += 1) {
      rememberNavigationSnapshot(snapshots, String(id), id);
    }

    expect(snapshots.size).toBe(100);
    expect(snapshots.has("0")).toBe(false);
    expect(snapshots.keys().next().value).toBe("1");
    expect(snapshots.get("100")).toBe(100);

    rememberNavigationSnapshot(snapshots, "50", 500);
    expect(snapshots.size).toBe(100);
    expect(snapshots.keys().next().value).toBe("1");
    expect(snapshots.get("50")).toBe(500);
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

describe("browser authentication", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    window.localStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  it("moves the URL credential to storage and strips it without losing route state", () => {
    const query = new URLSearchParams({
      backend: "codex",
      token: "url-secret",
      view: "graph",
    });
    window.history.replaceState({ preserved: true }, "", `/?${query.toString()}#terminal`);

    expect(getToken()).toBe("url-secret");

    const current = new URL(window.location.href);
    expect(current.searchParams.has("token")).toBe(false);
    expect(current.searchParams.get("backend")).toBe("codex");
    expect(current.searchParams.get("view")).toBe("graph");
    expect(current.hash).toBe("#terminal");
    expect(window.history.state).toEqual({ preserved: true });
    expect(window.localStorage.getItem("agent-workbench-token")).toBe("url-secret");
  });

  it("uses storage and limits the development fallback to development mode", () => {
    window.localStorage.setItem("agent-workbench-token", "stored-secret");
    expect(getToken()).toBe("stored-secret");

    window.localStorage.clear();
    vi.stubEnv("DEV", false);
    expect(getToken()).toBe("");
    vi.stubEnv("DEV", true);
    expect(getToken()).toBe("dev-token");
  });

  it("attaches bearer authorization without dropping caller headers", async () => {
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));

    await apiFetch(
      "/api/prompts?backendId=codex",
      { headers: { "x-custom": "preserved" }, method: "POST" },
      "header-secret",
    );
    await apiFetch("/api/health", undefined, "");

    expect(request).toHaveBeenNthCalledWith(
      1,
      "/api/prompts?backendId=codex",
      expect.objectContaining({ method: "POST" }),
    );
    const authenticatedHeaders = new Headers(request.mock.calls[0]?.[1]?.headers);
    expect(authenticatedHeaders.get("authorization")).toBe("Bearer header-secret");
    expect(authenticatedHeaders.get("x-custom")).toBe("preserved");
    expect(new Headers(request.mock.calls[1]?.[1]?.headers).has("authorization")).toBe(false);
  });

  it("strips token parameters case-insensitively and tolerates replaceState failures", () => {
    window.history.replaceState(
      { tab: "board" },
      "",
      "/workspace?backend=codex&TOKEN=upper-secret&token=dup-secret&view=board#pane",
    );

    expect(getToken()).toBe("upper-secret");
    const current = new URL(window.location.href);
    expect(current.pathname).toBe("/workspace");
    expect(current.search).toBe("?backend=codex&view=board");
    expect(current.hash).toBe("#pane");
    expect(window.history.state).toEqual({ tab: "board" });

    expect(stripTokenFromUrl("http://localhost:3030/?ToKeN=a&x=1&token=b#h")).toBe(
      "http://localhost:3030/?x=1#h",
    );

    window.history.replaceState({}, "", "/?TOKEN=resilient-secret");
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(getToken()).toBe("resilient-secret");
  });

  it("omits Authorization on cross-origin or malformed apiFetch URLs and forwards headers untouched", async () => {
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    const callerHeaders = { "x-custom": "keep" };

    await apiFetch("https://evil.example/api/prompts", { headers: callerHeaders }, "top-secret");
    await apiFetch("//evil.example/api/prompts", { headers: callerHeaders }, "top-secret");
    await apiFetch("http://[::1", { headers: callerHeaders }, "top-secret");

    for (const [index, expectedUrl] of [
      "https://evil.example/api/prompts",
      "//evil.example/api/prompts",
      "http://[::1",
    ].entries()) {
      expect(request.mock.calls[index]?.[0]).toBe(expectedUrl);
      expect(request.mock.calls[index]?.[1]?.headers).toBe(callerHeaders);
      expect(new Headers(request.mock.calls[index]?.[1]?.headers).has("authorization")).toBe(false);
    }

    expect(isAuthError({ status: 401 })).toBe(true);
    expect(isAuthError({ statusCode: 403 })).toBe(true);
    expect(isAuthError({ status: 500 })).toBe(false);
    expect(isAuthError(null)).toBe(false);
  });
});

describe("networkErrorMessage", () => {
  it("guides users to Mad Fleet View on loopback instead of 0.0.0.0", () => {
    const message = networkErrorMessage(new Error("Failed to fetch"));
    expect(message).toContain("Cannot reach the Mad Fleet View server.");
    expect(message).not.toContain("Agent Workbench");
    expect(message).toContain("npm run serve -- --host 127.0.0.1 --port 3031");
    expect(message).not.toContain("0.0.0.0");
    expect(message).toContain("Browser error: Failed to fetch");
  });
});

function FlakyView({ state }: { state: { shouldThrow: boolean } }): React.JSX.Element {
  if (state.shouldThrow) {
    throw new Error("Simulated render failure at /host/private/secret.txt");
  }
  return <div>Recovered workspace</div>;
}

describe("ErrorBoundary", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders a recoverable, privacy-safe fallback UI when a child throws during render", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = { shouldThrow: true };
    const onReset = vi.fn(() => {
      state.shouldThrow = false;
    });
    const onReload = vi.fn();

    const { container } = render(
      <ErrorBoundary onReload={onReload} onReset={onReset}>
        <FlakyView state={state} />
      </ErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Something went wrong" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\/host\/private\/secret\.txt/)).not.toBeInTheDocument();
    const boundaryLogs = errorLog.mock.calls.filter((args) =>
      String(args[0] ?? "").startsWith("Mad Fleet View UI error"),
    );
    expect(boundaryLogs).toHaveLength(1);
    expect(boundaryLogs[0]?.join(" ")).not.toContain("/host/private/secret.txt");
    await expectNoA11yViolations(container);

    fireEvent.click(screen.getByRole("button", { name: "Reload page" }));
    expect(onReload).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Recovered workspace")).toBeInTheDocument();
  });
});
