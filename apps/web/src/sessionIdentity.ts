import type { ActivityEntry, NativeCliSession, Task } from "@agent-workbench/protocol";

/** Hermes profiles are part of native session identity. Other agents ignore it. */
export function sameAgentProfile(backendId: string, left?: string, right?: string): boolean {
  return backendId !== "hermes" || (left ?? "") === (right ?? "");
}

/** Use this key for in-flight opens and restored routes. */
export function nativeSessionKey(backendId: string, sessionId: string, profile?: string): string {
  return `${backendId}:${profile ?? ""}:${sessionId}`;
}

export function taskMatchesSession(
  task: Task | undefined,
  session: Pick<NativeCliSession, "backendId" | "id" | "profile"> & { taskId?: string },
): boolean {
  return Boolean(
    task &&
      task.backendId === session.backendId &&
      (task.agentSessionId === session.id ||
        (task.agentSessionId === undefined && task.id === session.id) ||
        (session.taskId !== undefined && task.id === session.taskId)) &&
      sameAgentProfile(session.backendId, task.agentSessionProfile, session.profile),
  );
}

export function taskMatchesRoute(
  task: Task | undefined,
  backendId: string,
  sessionId: string,
  profile?: string,
): boolean {
  return Boolean(
    task &&
      task.backendId === backendId &&
      (task.agentSessionId === sessionId || task.id === sessionId) &&
      sameAgentProfile(backendId, task.agentSessionProfile, profile),
  );
}

export function sessionMatchesIdentity(
  session: Pick<NativeCliSession, "backendId" | "id" | "profile"> & { taskId?: string },
  backendId: string,
  sessionId: string,
  profile?: string,
): boolean {
  return (
    session.backendId === backendId &&
    (session.id === sessionId || session.taskId === sessionId) &&
    sameAgentProfile(backendId, session.profile, profile)
  );
}

export function paneMatchesActivity(
  pane: { agent?: string; sessionId?: string; profile?: string },
  entry: Pick<ActivityEntry, "backendId" | "sessionId" | "profile">,
): boolean {
  return (
    pane.agent === entry.backendId &&
    pane.sessionId === entry.sessionId &&
    sameAgentProfile(entry.backendId, pane.profile, entry.profile)
  );
}

export type ActivityOpenPlan =
  | { target: "split" }
  | { target: "primary"; session: NativeCliSession };

/** Resolve one Activity entry to exactly one pane target. */
export function planActivityOpen(
  entry: Pick<ActivityEntry, "backendId" | "sessionId" | "profile" | "title" | "at">,
  sessions: NativeCliSession[],
  splitTask?: Task,
): ActivityOpenPlan {
  const sessionRef = {
    backendId: entry.backendId,
    id: entry.sessionId,
    profile: entry.profile,
  };
  if (taskMatchesSession(splitTask, sessionRef)) return { target: "split" };
  const known = sessions.find((session) =>
    sessionMatchesIdentity(session, entry.backendId, entry.sessionId, entry.profile),
  );
  if (known) return { target: "primary", session: known };
  return {
    target: "primary",
    session: {
      backendId: entry.backendId,
      backendName: entry.backendId,
      cwd: "",
      displayName: entry.title,
      firstUserMessage: "",
      id: entry.sessionId,
      lastUpdated: entry.at,
      messageCount: 0,
      profile: entry.profile,
      startTime: entry.at,
      taskId: entry.backendId === "brainstorm-mix" ? entry.sessionId : undefined,
    },
  };
}
