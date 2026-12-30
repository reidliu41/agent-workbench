import type { ShellLayout, Task } from "@agent-workbench/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ProjectShellPanel } from "../ProjectShellPanel";
import { expectNoA11yViolations } from "./setup";

const mockTerminalSession = vi.hoisted(() => ({
  status: "running",
  cwd: "/tmp/demo",
  error: undefined as string | undefined,
  isAtBottom: true,
  clipboardState: undefined,
  reconnect: vi.fn(),
  clear: vi.fn(),
  stop: vi.fn(),
  scrollToBottom: vi.fn(),
}));

vi.mock("../useTerminalSession", () => ({
  useTerminalSession: () => {
    const containerRef = useRef<HTMLDivElement>(null);
    const connectionRef = useRef({
      reconnect: mockTerminalSession.reconnect,
      clear: mockTerminalSession.clear,
      stop: mockTerminalSession.stop,
      scrollToBottom: mockTerminalSession.scrollToBottom,
    });
    return {
      containerRef,
      connectionRef,
      status: mockTerminalSession.status,
      cwd: mockTerminalSession.cwd,
      error: mockTerminalSession.error,
      isAtBottom: mockTerminalSession.isAtBottom,
      clipboardState: mockTerminalSession.clipboardState,
    };
  },
}));

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    class MockResizeObserver implements ResizeObserver {
      disconnect(): void {}
      observe(): void {}
      unobserve(): void {}
    }
    Object.defineProperty(globalThis, "ResizeObserver", {
      value: MockResizeObserver,
      configurable: true,
    });
  }
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList?.contains("shell-workspace") ? 620 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList?.contains("shell-workspace") ? 600 : 0;
    },
  });
  afterAll(() => {
    Object.defineProperty(
      HTMLElement.prototype,
      "clientWidth",
      original ?? { configurable: true, value: 0 },
    );
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 0 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal("fetch", undefined);
});

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-shell-panel",
    backendId: "codex",
    title: "Shell panel task",
    agentSessionId: "00000000-0000-4000-8000-000000000002",
    ...overrides,
  } as Task;
}

describe("ProjectShellPanel splits, tabs, rename and maximize", () => {
  it("renders a single pane with rename affordance", async () => {
    const layout: ShellLayout = { version: 1, tabs: [{ id: "main", name: "Shell" }] };
    const calls: { url: string; body?: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        calls.push({
          url: String(input),
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        const url = String(input);
        if (init?.method === "POST")
          return {
            ok: true,
            json: async () => ({
              layout: {
                version: 2,
                tabs: [
                  { id: "main", name: "Shell" },
                  { id: "second", name: "Logs" },
                ],
              },
            }),
          };
        if (url.includes("/shell/layout")) return { ok: true, json: async () => layout };
        return { ok: true, json: async () => ({}) };
      }),
    );
    const { container } = render(
      <ProjectShellPanel
        enabled
        maxWidth={640}
        onClose={vi.fn()}
        onExpand={vi.fn()}
        task={makeTask()}
        token="tok"
      />,
    );
    expect(await screen.findByRole("heading", { level: 3, name: "Shell" })).toBeInTheDocument();
    expect(container.querySelector('.shell-pane[data-pane="main"]')).toBeTruthy();
    fireEvent.doubleClick(screen.getByRole("button", { name: "Shell" }));
    expect(await screen.findByLabelText("Shell name")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Shell name"), { target: { value: "Logs" } });
    fireEvent.blur(screen.getByLabelText("Shell name"));
    await waitFor(() =>
      expect(calls.some((call) => (call.body as { action?: string })?.action === "rename")).toBe(
        true,
      ),
    );
    await expectNoA11yViolations(container);
  });

  it("splits down, maximizes and restores", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "POST") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { action?: string; id?: string };
          if (body.action === "down")
            return {
              ok: true,
              json: async () => ({
                layout: {
                  version: 2,
                  tabs: [
                    {
                      id: "tab",
                      axis: "down",
                      ratio: 0.5,
                      first: { id: "main", name: "Shell" },
                      second: { id: "logs", name: "Logs" },
                    },
                  ],
                },
              }),
            };
          return {
            ok: true,
            json: async () => ({ layout: { version: 1, tabs: [{ id: "main", name: "Shell" }] } }),
          };
        }
        if (url.includes("/shell/layout"))
          return {
            ok: true,
            json: async () => ({ version: 1, tabs: [{ id: "main", name: "Shell" }] }),
          };
        return { ok: true, json: async () => ({}) };
      }),
    );
    const { container } = render(
      <ProjectShellPanel
        enabled
        maxWidth={640}
        onClose={vi.fn()}
        onExpand={vi.fn()}
        task={makeTask()}
        token="tok"
      />,
    );
    await screen.findByRole("heading", { level: 3, name: "Shell" });
    fireEvent.click(screen.getByRole("button", { name: "Split down" }));
    await waitFor(() =>
      expect(container.querySelectorAll(".shell-pane[data-pane]")).toHaveLength(2),
    );
    expect(container.querySelector(".shell-divider")).toBeTruthy();
    const maximize = screen.getAllByRole("button", { name: "Maximize Shell" })[0];
    expect(maximize).toBeTruthy();
    if (!maximize) throw new Error("expected Maximize Shell button");
    fireEvent.click(maximize);
    expect(screen.getByRole("button", { name: "Restore Shell" })).toBeInTheDocument();
    const heading = container.querySelector(".native-project-shell-heading");
    if (!heading) throw new Error("expected Shell heading");
    fireEvent.doubleClick(heading);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Restore Shell" })).not.toBeInTheDocument(),
    );
    await expectNoA11yViolations(container);
  });

  it("renders tabs and switches between them", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          version: 1,
          tabs: [
            { id: "a", name: "Alpha" },
            { id: "b", name: "Beta" },
          ],
        }),
      })),
    );
    const { container } = render(
      <ProjectShellPanel
        enabled
        maxWidth={640}
        onClose={vi.fn()}
        onExpand={vi.fn()}
        task={makeTask()}
        token="tok"
      />,
    );
    await waitFor(() =>
      expect(container.querySelectorAll(".shell-tabs button").length).toBeGreaterThanOrEqual(2),
    );
    const tabs = container.querySelectorAll(".shell-tabs button");
    const firstTab = tabs[0];
    const secondTab = tabs[1];
    if (!firstTab || !secondTab) throw new Error("expected both Shell tabs");
    expect(firstTab.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(secondTab);
    expect(secondTab.getAttribute("aria-pressed")).toBe("true");
    await expectNoA11yViolations(container);
  });

  it("closes the panel when the layout has no tabs left", async () => {
    const onClose = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string, init?: RequestInit) => {
        if (init?.method === "POST")
          return { ok: true, json: async () => ({ layout: { version: 2, tabs: [] } }) };
        return {
          ok: true,
          json: async () => ({ version: 1, tabs: [{ id: "main", name: "Shell" }] }),
        };
      }),
    );
    render(
      <ProjectShellPanel
        enabled
        maxWidth={640}
        onClose={onClose}
        onExpand={vi.fn()}
        task={makeTask()}
        token="tok"
      />,
    );
    await screen.findByRole("heading", { level: 3, name: "Shell" });
    fireEvent.click(screen.getByRole("button", { name: "Close terminal" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
