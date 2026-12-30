import type { NativeCliSession } from "@agent-workbench/protocol";

export interface ProjectGroup {
  path: string;
  name: string;
  sessions: NativeCliSession[];
  lastUpdated: string;
}

export function projectSessionKey(
  session: Pick<NativeCliSession, "backendId" | "id" | "profile">,
): string {
  return `${session.backendId}:${session.profile ?? ""}:${session.id}`;
}

export function normalizeProjectPath(cwd: string): string {
  const input = cwd.trim().replaceAll("\\", "/");
  if (!input) return "Unknown folder";
  const drive = /^([a-z]):(?:\/|$)/i.exec(input);
  const prefix = drive ? `${(drive[1] ?? "").toUpperCase()}:` : "";
  const rest = drive ? input.slice(2) : input;
  const absolute = rest.startsWith("/");
  const parts: string[] = [];
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts.at(-1) !== "..") parts.pop();
      else if (!absolute) parts.push(part);
    } else {
      parts.push(part);
    }
  }
  const joined = parts.join("/");
  if (prefix) {
    const separator = absolute ? "/" : "";
    return `${prefix}${separator}${joined}` || `${prefix}${separator}`;
  }
  if (absolute) return `/${joined}`;
  return joined || ".";
}

function newest(left: string, right: string): number {
  const leftTime = Date.parse(left);
  const rightTime = Date.parse(right);
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) return rightTime - leftTime;
  return right.localeCompare(left);
}

export function groupSessionsByProject(sessions: readonly NativeCliSession[]): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();
  for (const session of sessions) {
    const path = normalizeProjectPath(session.cwd);
    let group = groups.get(path);
    if (!group) {
      const name = path.split("/").filter(Boolean).at(-1) || path;
      group = { path, name, sessions: [], lastUpdated: session.lastUpdated };
      groups.set(path, group);
    }
    group.sessions.push(session);
    if (newest(group.lastUpdated, session.lastUpdated) > 0) {
      group.lastUpdated = session.lastUpdated;
    }
  }
  for (const group of groups.values()) {
    group.sessions.sort(
      (left, right) =>
        Number(Boolean(right.customization?.pinned)) -
          Number(Boolean(left.customization?.pinned)) ||
        newest(left.lastUpdated, right.lastUpdated) ||
        projectSessionKey(left).localeCompare(projectSessionKey(right)),
    );
  }
  return [...groups.values()].sort(
    (left, right) =>
      newest(left.lastUpdated, right.lastUpdated) || left.path.localeCompare(right.path),
  );
}
