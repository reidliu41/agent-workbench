import type { LinkedPull, PullLink, PullRef } from "@agent-workbench/protocol";

export type Api = <T>(path: string, init?: RequestInit) => Promise<T>;
export const linkChanged = "aw-pull-links-changed";
export function query(path: string, values: object) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (Array.isArray(value)) for (const v of value) params.append(key, v);
    else if (value !== undefined) params.set(key, String(value));
  }
  return "/api/pr/" + path + "?" + params;
}

export async function linkPull(api: Api, link: PullLink & { folder?: string; unlink?: boolean }) {
  const links = await api<LinkedPull[]>("/api/pr/link", { method: "POST", body: JSON.stringify(link) });
  notifyPullLinks(link.backendId, link.sessionId, links);
  return links;
}

export function notifyPullLinks(backendId: string, sessionId: string, links: LinkedPull[]) {
  window.dispatchEvent(new CustomEvent(linkChanged, { detail: { backendId, sessionId, links } }));
}

export const refOf = ({ repo, number }: PullRef): PullRef => ({ repo, number });
const retryTime = /Retry after (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/;

// Only schedule a single retry when the gateway supplied a reset time.
export function retryAtReset(error: unknown, signal: AbortSignal, retry: () => void) {
  const stamp = retryTime.exec(error instanceof Error ? error.message : String(error))?.[1];
  const time = Date.parse(stamp ?? "");
  if (!Number.isFinite(time) || signal.aborted) return;
  const run = () => {
    if (signal.aborted) return;
    if (document.hidden) {
      document.addEventListener("visibilitychange", run, { once: true, signal });
      return;
    }
    retry();
  };
  const timer = window.setTimeout(run, Math.max(0, time - Date.now()) + 1000);
  signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
  return new Date(time + 1000).toLocaleTimeString();
}

export function messageOf(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(retryTime, (_, stamp: string) => {
    const date = new Date(stamp);
    const minutes = Math.ceil((date.getTime() - Date.now()) / 60000);
    return "Retry after " + date.toLocaleTimeString() + (minutes > 0 ? " (about " + minutes + " min)" : "");
  });
}
