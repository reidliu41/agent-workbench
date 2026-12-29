import type { LinkedPull, PullOverview, Task } from "@agent-workbench/protocol";
import { useEffect, useState } from "react";
import { linkChanged } from "./api";

// Links ride along with the normal open response. No extra HTTP request per
// terminal, and no polling or catalog scans when other sessions change.
export function useLinkedPulls(task: Task & { pullLinks?: LinkedPull[] }) {
  const [links, setLinks] = useState<LinkedPull[]>(() => task.pullLinks ?? []);
  const backendId = task.backendId;
  const sessionId = task.agentSessionId ?? task.id;
  useEffect(() => {
    function refresh(event: Event) {
      const data = (event as CustomEvent).detail;
      if (data?.backendId === backendId && data.sessionId === sessionId) setLinks(data.links);
    }
    window.addEventListener(linkChanged, refresh);
    return () => window.removeEventListener(linkChanged, refresh);
  }, [backendId, sessionId]);
  function update(overview: PullOverview) {
    setLinks((previous) =>
      previous.map((link) =>
        link.repo === overview.repo && link.number === overview.number
          ? { ...link, state: overview.state, title: overview.title, updated: overview.updated }
          : link,
      ),
    );
  }
  return [links, update] as const;
}

// Pass a confirmed prompt only to the newly created task. Never put its text
// in navigation URLs or in shared localStorage. Consume before any paste.
const key = "aw.new-pull-session";
let pending: { id: string; text: string; until: number } | undefined;
export function passPrompt(id: string, text: string, tab?: Window) {
  const message = { id, text, until: Date.now() + 60000 };
  if (tab) tab.sessionStorage.setItem(key, JSON.stringify(message));
  else pending = message;
}
export function takePrompt(id: string): string | undefined {
  if (pending && (pending.id === id || pending.until <= Date.now())) {
    const message = pending;
    pending = undefined;
    if (message.until > Date.now()) return message.text;
  }
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    const copy = JSON.parse(raw);
    if (copy.id !== id && copy.until > Date.now()) return;
    sessionStorage.removeItem(key);
    if (copy.until > Date.now() && typeof copy.text === "string") return copy.text;
  } catch {
    /* sessionStorage may be unavailable. */
  }
}
