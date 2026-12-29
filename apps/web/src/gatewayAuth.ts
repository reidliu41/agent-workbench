const desktopKey = "agent-workbench-token";
let signIn: { key: string; token: string } | undefined;

// Consume private links before navigation or API calls. Preserve session,
// backend, view and any hash when replacing the current history entry.
export function readAccessToken(mobileKey?: string): string {
  const url = new URL(location.href);
  const supplied = url.searchParams.get("token");
  if (url.searchParams.has("token")) {
    url.searchParams.delete("token");
    history.replaceState(history.state, "", url);
  }
  if (supplied) {
    signIn = { key: mobileKey ?? desktopKey, token: supplied };
    return supplied;
  }
  try {
    if (mobileKey) return localStorage.getItem(mobileKey) || localStorage.getItem(desktopKey) || "";
    return localStorage.getItem(desktopKey) ?? "dev-token";
  } catch {
    return "";
  }
}

export function apiFetch(
  token: string,
  path: string | URL,
  options?: RequestInit,
): Promise<Response> {
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) {
    throw new Error("Expected a Workbench API path.");
  }
  const headers = new Headers(options?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const request = fetch(url, {
    ...options,
    headers,
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
  });
  // Use the first successful protected request as confirmation. A stale
  // link should never overwrite a working login in other tabs.
  if (!signIn || url.pathname === "/api/health") return request;
  return request.then((response) => {
    if (response.ok && signIn?.token === token) {
      try {
        localStorage.setItem(signIn.key, token);
      } catch {
        /* Use in-memory credentials for this tab. */
      }
      signIn = undefined;
    }
    return response;
  });
}

export class LoginError extends Error {}

// Browsers cannot set Authorization on the WebSocket handshake. Exchange
// the bearer once per connection and keep even the ticket out of the URL.
export async function openSocket(
  token: string,
  target: string,
  signal: AbortSignal,
): Promise<WebSocket> {
  signal.throwIfAborted();
  const response = await apiFetch(token, "/api/ws-ticket", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target }),
    signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : signal,
  });
  if (response.status === 401 || response.status === 403)
    throw new LoginError("Check the Workbench token.");
  if (response.status === 404)
    throw new Error("Restart the Workbench gateway to enable secure connections.");
  if (!response.ok) throw new Error("Could not connect to the Workbench gateway.");
  const { ticket } = await response.json();
  signal.throwIfAborted();
  const url = new URL(target, location.origin);
  if (url.origin !== location.origin || typeof ticket !== "string" || !/^[\w-]{32}$/.test(ticket)) {
    throw new Error("Invalid gateway connection ticket.");
  }
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(url, ["aw.v1", `aw.ticket.${ticket}`]);
}
