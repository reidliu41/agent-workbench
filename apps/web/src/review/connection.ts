import { useSyncExternalStore } from "react";
import type { Api } from "../pulls/api";

type Connected = { connection: string; login: string; until: number };
const listeners = new Set<() => void>();
let account: Connected | undefined;
let expires: number | undefined;
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const useReviewAccount = () => useSyncExternalStore(subscribe, () => account);
export function rememberAccount(next?: Connected) {
  window.clearTimeout(expires);
  account = next;
  if (next) expires = window.setTimeout(() => rememberAccount(), Math.max(0, next.until - Date.now()));
  for (const update of listeners) update();
}
export function disconnect(api: Api, key: string) {
  return api("/api/pr/review/disconnect", { method: "POST", body: JSON.stringify({ key }) });
}
