import type { ActivityEntry, NativeCliSession, Task } from "@agent-workbench/protocol";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityButton, SessionActivityProvider } from "../SessionActivity";
import {
  nativeSessionKey,
  paneMatchesActivity,
  planActivityOpen,
  taskMatchesRoute,
  taskMatchesSession,
} from "../sessionIdentity";
import { expectNoA11yViolations } from "./setup";

const sharedSessionId = "Session.v1:shared";

function hermesSession(profile: "alpha" | "beta"): NativeCliSession {
  return {
    backendId: "hermes",
    backendName: "Mad Hermes",
    cwd: `/workspace/${profile}`,
    displayName: `${profile === "alpha" ? "Alpha" : "Beta"} session`,
    firstUserMessage: "",
    id: sharedSessionId,
    lastUpdated: "2026-12-25T12:00:00.000Z",
    messageCount: 1,
    profile,
    startTime: "2026-12-25T12:00:00.000Z",
    taskId: `task-${profile}`,
  };
}

function hermesTask(profile: "alpha" | "beta"): Task {
  return {
    id: `task-${profile}`,
    projectId: "project-1",
    backendId: "hermes",
    title: `${profile === "alpha" ? "Alpha" : "Beta"} session`,
    prompt: "",
    status: "running",
    createdAt: "2026-12-25T12:00:00.000Z",
    updatedAt: "2026-12-25T12:00:00.000Z",
    agentSessionId: sharedSessionId,
    agentSessionProfile: profile,
  };
}

function hermesEntry(profile: "alpha" | "beta"): ActivityEntry {
  return {
    id:
      profile === "alpha"
        ? "10000000-0000-4000-8000-00000000000a"
        : "10000000-0000-4000-8000-00000000000b",
    backendId: "hermes",
    profile,
    sessionId: sharedSessionId,
    title: `${profile === "alpha" ? "Alpha" : "Beta"} session`,
    state: "working",
    at: "2026-12-25T12:00:00.000Z",
    read: true,
    muted: false,
  };
}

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

afterEach(() => {
  vi.unstubAllGlobals();
});

// The activity provider exchanges the bearer token for a single-use gateway
// ticket before opening the socket. Answer that exchange like the gateway
// would, with a ticket that matches the format openSocket() accepts.
const wsTicket = "0123456789abcdef0123456789abcdef";

function stubWsTicketEndpoint(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = new URL(String(input), location.origin);
      if (url.pathname !== "/api/ws-ticket") throw new Error(`Unexpected request: ${url.pathname}`);
      return new Response(JSON.stringify({ ticket: wsTicket }), {
        headers: { "content-type": "application/json" },
      });
    }),
  );
}

describe("Activity Center UI", () => {
  it("shows shared badges, renders untrusted titles as text, sends read/mute actions and closes on Escape", async () => {
    const sockets: MockActivitySocket[] = [];
    class ActivitySocket extends MockActivitySocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    }
    vi.stubGlobal("WebSocket", ActivitySocket);
    stubWsTicketEndpoint();
    const onChange = vi.fn(async () => undefined);
    const onOpen = vi.fn();
    render(
      <SessionActivityProvider backendId="hermes" token="test-token">
        <ActivityButton onChange={onChange} onOpen={onOpen} sessions={[]} />
      </SessionActivityProvider>,
    );
    await waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    if (!socket) throw new Error("Activity socket was not opened.");
    act(() => socket.open());
    await waitFor(() => expect(socket.sent.length).toBeGreaterThan(0));
    const first = socket.sent[0];
    if (!first) throw new Error("Activity subscription was not sent.");
    const initial = JSON.parse(first) as { backendId: string; center: string };
    expect(initial).toMatchObject({ backendId: "hermes", center: "badge" });

    act(() => socket.message({ type: "activity.center", center: { unread: 2, working: 1 } }));
    const trigger = await screen.findByRole("button", { name: "Activity · 1 working · 2 unread" });
    expect(within(trigger).getByText("2")).toBeInTheDocument();
    expect(trigger.querySelector(".activity-pulse")).not.toBeNull();

    fireEvent.click(trigger);
    const panel = await screen.findByRole("dialog", { name: "Activity" });
    await waitFor(() =>
      expect(
        socket.sent.some((item) => {
          const message = JSON.parse(item) as { center?: string };
          return message.center === "open";
        }),
      ).toBe(true),
    );

    const id = "10000000-0000-4000-8000-000000000001";
    const title = "<img src=x onerror=alert(1)>";
    const entry: ActivityEntry = {
      id,
      backendId: "hermes",
      profile: "work",
      sessionId: "session-shared",
      title,
      state: "approval",
      at: "2026-12-25T12:00:00.000Z",
      read: false,
      muted: false,
    };
    act(() =>
      socket.message({
        type: "activity.center",
        center: { unread: 1, working: 0, reset: true, entries: [entry] },
      }),
    );
    expect(within(panel).getByText(title)).toBeInTheDocument();
    expect(panel.querySelector("img")).toBeNull();
    expect(within(panel).getByText(/work/)).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole("button", { name: "Mute session" }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ action: "mute", id }));
    expect(onOpen).not.toHaveBeenCalled();
    await expectNoA11yViolations(panel);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Activity" })).not.toBeInTheDocument(),
    );
  });

  it("opens both Hermes profiles that share one native session ID from Activity Center", async () => {
    const sockets: MockActivitySocket[] = [];
    class ActivitySocket extends MockActivitySocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    }
    vi.stubGlobal("WebSocket", ActivitySocket);
    stubWsTicketEndpoint();
    const onOpen = vi.fn();
    render(
      <SessionActivityProvider backendId="hermes" token="test-token">
        <ActivityButton
          onChange={vi.fn(async () => undefined)}
          onOpen={onOpen}
          sessions={[hermesSession("alpha"), hermesSession("beta")]}
        />
      </SessionActivityProvider>,
    );
    await waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    if (!socket) throw new Error("Activity socket was not opened.");
    act(() => socket.open());
    await waitFor(() => expect(socket.sent.length).toBeGreaterThan(0));

    act(() => socket.message({ type: "activity.center", center: { unread: 0, working: 2 } }));
    fireEvent.click(await screen.findByRole("button", { name: /Activity/ }));
    await screen.findByRole("dialog", { name: "Activity" });
    act(() =>
      socket.message({
        type: "activity.center",
        center: {
          unread: 0,
          working: 2,
          reset: true,
          entries: [hermesEntry("alpha"), hermesEntry("beta")],
        },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Open Alpha session/ }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ profile: "alpha" }));

    fireEvent.click(screen.getByRole("button", { name: /Activity/ }));
    await screen.findByRole("dialog", { name: "Activity" });
    act(() =>
      socket.message({
        type: "activity.center",
        center: {
          unread: 0,
          working: 2,
          reset: true,
          entries: [hermesEntry("alpha"), hermesEntry("beta")],
        },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Open Beta session/ }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ profile: "beta" }));
  });
});

describe("Activity Center Hermes profile navigation", () => {
  it("switches from profile alpha to profile beta when both share one native session ID", () => {
    const alpha = hermesSession("alpha");
    const beta = hermesSession("beta");
    expect(taskMatchesSession(hermesTask("alpha"), alpha)).toBe(true);
    expect(taskMatchesSession(hermesTask("alpha"), beta)).toBe(false);
    expect(taskMatchesRoute(hermesTask("alpha"), "hermes", sharedSessionId, "beta")).toBe(false);
    expect(taskMatchesRoute(hermesTask("beta"), "hermes", sharedSessionId, "beta")).toBe(true);

    const plan = planActivityOpen(hermesEntry("beta"), [alpha, beta]);
    expect(plan.target).toBe("primary");
    if (plan.target !== "primary") throw new Error("Expected a primary pane plan.");
    expect(plan.session.profile).toBe("beta");
    expect(plan.session.id).toBe(sharedSessionId);
  });

  it("selects the matching Hermes split pane or activates the primary pane", () => {
    const alpha = hermesSession("alpha");
    const beta = hermesSession("beta");
    const alphaTask = hermesTask("alpha");
    expect(planActivityOpen(hermesEntry("alpha"), [alpha, beta], alphaTask)).toEqual({
      target: "split",
    });
    const primary = planActivityOpen(hermesEntry("beta"), [alpha, beta], alphaTask);
    expect(primary.target).toBe("primary");
    if (primary.target !== "primary") throw new Error("Expected a primary pane plan.");
    expect(primary.session.profile).toBe("beta");

    expect(
      paneMatchesActivity(
        { agent: "hermes", sessionId: sharedSessionId, profile: "alpha" },
        hermesEntry("alpha"),
      ),
    ).toBe(true);
    expect(
      paneMatchesActivity(
        { agent: "hermes", sessionId: sharedSessionId, profile: "alpha" },
        hermesEntry("beta"),
      ),
    ).toBe(false);
    expect(
      paneMatchesActivity(
        { agent: "hermes", sessionId: sharedSessionId, profile: "beta" },
        hermesEntry("beta"),
      ),
    ).toBe(true);
  });

  it("allows concurrent opens of both Hermes profiles with the same native session ID", () => {
    const opening = new Set<string>();
    const begin = (profile: "alpha" | "beta"): boolean => {
      const key = nativeSessionKey("hermes", sharedSessionId, profile);
      if (opening.has(key)) return false;
      opening.add(key);
      return true;
    };
    expect(begin("alpha")).toBe(true);
    expect(begin("beta")).toBe(true);
    expect(begin("alpha")).toBe(false);
  });
});
