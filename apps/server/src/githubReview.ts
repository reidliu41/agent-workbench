import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { reviewError } from "@agent-workbench/core";
import type { PullRef, ReviewDraft, ReviewSubmission } from "@agent-workbench/protocol";

interface Device {
  client: string;
  code: string;
  interval: number;
  next: number;
  until: number;
}
interface Account {
  token: string;
  login: string;
  until: number;
}

async function request(path: string, token?: string, data?: object) {
  const oauth = path.startsWith("/login/");
  const response = await fetch((oauth ? "https://github.com" : "https://api.github.com") + path, {
    method: data ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(25000),
    headers: {
      Accept: "application/json",
      "User-Agent": "Agent-Workbench",
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(data ? { "Content-Type": "application/json" } : {}),
    },
    ...(data ? { body: JSON.stringify(data) } : {}),
  }).catch(() =>
    reviewError(
      oauth
        ? "Cannot reach GitHub for authorization."
        : data
          ? "Delivery unknown. Check GitHub before trying again."
          : "Cannot verify the GitHub account.",
      502
    )
  );
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 422)
      reviewError("GitHub rejected the review. Check for a pending review, your permissions and the line ranges.", 409);
    if (response.status === 401) reviewError("Reconnect your GitHub account.", 403);
    reviewError("GitHub returned HTTP " + response.status + ". Check access and review status before retrying.", 502);
  }
  return (await response
    .json()
    .catch(() => reviewError("Invalid GitHub response. Check GitHub before retrying.", 502))) as Record<string, unknown>;
}

// OAuth secrets never enter PR storage, backups, CLI environments or browser storage.
// A separate capability for the initiating tab expires even if it never disconnects.
export function registerReviewConnection(app: FastifyInstance) {
  const pending = new Map<string, Device>();
  const accounts = new Map<string, Account>();
  const timers = new Set<NodeJS.Timeout>();
  function remember<T extends { until: number }>(map: Map<string, T>, item: T) {
    const key = randomUUID();
    map.set(key, item);
    const timer = setTimeout(() => {
      map.delete(key);
      timers.delete(timer);
    }, item.until - Date.now());
    timer.unref();
    timers.add(timer);
    return key;
  }
  app.addHook("onClose", async () => {
    for (const t of timers) clearTimeout(t);
    accounts.clear();
    pending.clear();
  });
  const configured = process.env.AGENT_WORKBENCH_GITHUB_CLIENT_ID?.trim();
  app.get("/api/pr/review/connection", async () => ({ configured: !!configured }));
  app.post<{ Body: { client?: string; enabled?: boolean } }>("/api/pr/review/connect", async ({ body }, reply) => {
    reply.header("Cache-Control", "no-store");
    if (body?.enabled !== true) reviewError("Enable GitHub submission in Settings first.", 403);
    const client = configured || body?.client;
    if (typeof client !== "string" || !/^[a-zA-Z0-9._-]{8,80}$/.test(client))
      reviewError("Configure a GitHub OAuth app client ID with device flow enabled.");
    if (pending.size + accounts.size >= 20) reviewError("Too many connections. Disconnect unused accounts.", 429);
    const data = await request("/login/device/code", undefined, { client_id: client, scope: "public_repo" });
    if (typeof data.device_code !== "string" || typeof data.user_code !== "string" || !Number(data.expires_in))
      reviewError("Check the app client ID and enable GitHub device flow.");
    const interval = Math.max(5, Number(data.interval) || 5) * 1000;
    const until = Date.now() + Math.min(Number(data.expires_in), 900) * 1000;
    const key = remember(pending, { client, code: data.device_code, interval, until, next: Date.now() + interval });
    return { key, code: data.user_code, interval };
  });
  app.post<{ Body: { key: string } }>("/api/pr/review/authorize", async ({ body }, reply) => {
    reply.header("Cache-Control", "no-store");
    const d = pending.get(body?.key);
    if (!d || d.until <= Date.now()) reviewError("The code expired. Connect again.", 409);
    if (d.next > Date.now()) return { interval: d.next - Date.now() };
    d.next = Date.now() + d.interval;
    const data = await request("/login/oauth/access_token", undefined, {
      client_id: d.client,
      device_code: d.code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (data.error === "slow_down") d.interval += 5000;
    if (data.error === "authorization_pending" || data.error === "slow_down") return { interval: d.interval };
    if (!pending.delete(body.key) || typeof data.access_token !== "string")
      reviewError("GitHub authorization cancelled or expired.", 403);
    const token = data.access_token;
    const { login } = await request("/user", token);
    if (typeof login !== "string" || !login) reviewError("Cannot verify GitHub username.", 403);
    const until = Date.now() + Math.min(1800, Number(data.expires_in) || 1800) * 1000;
    return { connection: remember(accounts, { login, token, until }), login, until };
  });
  app.post<{ Body: { key: string } }>("/api/pr/review/disconnect", async ({ body }) => {
    pending.delete(body?.key);
    accounts.delete(body?.key);
    return { ok: true };
  });
  function requireAccount(approval: ReviewSubmission) {
    const account = accounts.get(approval.connection);
    if (!account || account.login !== approval.login || account.until < Date.now())
      reviewError("Connect GitHub and verify the account again.", 403);
    return account;
  }
  async function publish(ref: PullRef, approval: ReviewSubmission, drafts: ReviewDraft[]) {
    const account = requireAccount(approval);
    const { event, summary } = approval;
    const comments = drafts.map(({ body, path, line, side, start }) => ({
      path,
      body,
      line,
      side,
      ...(start ? { start_line: start, start_side: side } : {}),
    }));
    const result = await request("/repos/" + ref.repo + "/pulls/" + ref.number + "/reviews", account.token, {
      commit_id: drafts[0]!.sha,
      comments,
      ...(event === "PENDING" ? {} : { event }),
      ...(summary.trim() ? { body: summary.trim() } : {}),
    });
    if (
      !Number.isSafeInteger(result.id) ||
      result.state !==
        { PENDING: "PENDING", APPROVE: "APPROVED", COMMENT: "COMMENTED", REQUEST_CHANGES: "CHANGES_REQUESTED" }[event]
    )
      reviewError("Unconfirmed response. Check your review on GitHub before retrying.", 502);
    return result.id;
  }
  return { publish, requireAccount };
}
