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

export async function linkPull(api: Api, link: PullLink & { folder?: string; unlink?: boolean; reviewed?: string }) {
  const links = await api<LinkedPull[]>("/api/pr/link", { method: "POST", body: JSON.stringify(link) });
  window.dispatchEvent(new CustomEvent(linkChanged, { detail: { backendId: link.backendId, sessionId: link.sessionId, links } }));
  return links;
}

export const refOf = ({ repo, number }: PullRef): PullRef => ({ repo, number });
export function messageOf(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/Retry after (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/, (_, stamp: string) => {
    const date = new Date(stamp);
    const minutes = Math.ceil((date.getTime() - Date.now()) / 60000);
    return "Retry after " + date.toLocaleTimeString() + (minutes > 0 ? " (about " + minutes + " min)" : "");
  });
}
