const tokenStorageKey = "agent-workbench-token";

function deleteTokenParams(params: URLSearchParams): void {
  const keys = [...new Set([...params.keys()].filter((key) => key.toLowerCase() === "token"))];
  for (const key of keys) {
    params.delete(key);
  }
}

export function stripTokenFromUrl(value: string | URL): string {
  const url = typeof window !== "undefined" ? new URL(value, window.location.href) : new URL(value);
  deleteTokenParams(url.searchParams);
  return url.href;
}

export function getToken(): string {
  if (typeof window === "undefined") {
    return "";
  }
  const url = new URL(window.location.href);
  let hasToken = false;
  let fromUrl: string | null = null;
  for (const [key, value] of url.searchParams.entries()) {
    if (key.toLowerCase() === "token") {
      hasToken = true;
      if (fromUrl === null) fromUrl = value;
    }
  }
  if (hasToken) {
    try {
      window.history.replaceState(window.history.state, "", stripTokenFromUrl(url));
    } catch {
      // History replacement may be blocked in restricted browsing contexts.
    }
  }

  const fallback = import.meta.env.DEV ? "dev-token" : "";
  if (fromUrl) {
    try {
      window.localStorage.setItem(tokenStorageKey, fromUrl);
    } catch {
      // The URL token still works when storage is unavailable.
    }
    return fromUrl;
  }

  try {
    return window.localStorage.getItem(tokenStorageKey) || fallback;
  } catch {
    return fallback;
  }
}

export function authHeaders(token = getToken(), headers?: HeadersInit): Headers {
  const result = new Headers(headers);
  if (token) result.set("authorization", `Bearer ${token}`);
  return result;
}

function isSameOriginUrl(url: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

export function apiFetch(url: string, init?: RequestInit, token?: string): Promise<Response> {
  if (!isSameOriginUrl(url)) {
    return fetch(url, init);
  }
  return fetch(url, { ...init, headers: authHeaders(token ?? getToken(), init?.headers) });
}

export function isAuthError(failure: unknown): boolean {
  if (!failure || typeof failure !== "object") return false;
  const candidate = failure as { status?: unknown; statusCode?: unknown };
  const status = candidate.status ?? candidate.statusCode;
  return status === 401 || status === 403;
}
