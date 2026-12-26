import type { PullEntry, PullItem, PullOverview, PullReview, PullSection } from "@agent-workbench/protocol";

export function pullError(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { code: "PULL_ERROR", statusCode });
}

type Limits = { core: number; search: number; secondary: number; delay: number; searchBudget?: { left: number; reset: number } };
export function createGitHubReader() {
  const limits: Limits = { core: 0, search: 0, secondary: 0, delay: 0 };
  const get = (path: string, etag?: string) => githubGet(path, limits, etag);
  get.checkReviewBudget = (needed: number) => {
    checkLimit(limits, "search");
    const budget = limits.searchBudget;
    // Leave a search available for the next list. A partial batch can't establish a decision.
    if (budget && budget.left <= needed && budget.reset > Date.now())
      pullError("GitHub search quota low. Retry after " + new Date(budget.reset).toISOString() + ".", 429);
  };
  return get;
}

function checkLimit(limits: Limits, bucket: "core" | "search") {
  const until = Math.max(limits[bucket], limits.secondary);
  if (until <= Date.now()) return;
  const label =
    until === limits.secondary
      ? "GitHub is temporarily limiting requests."
      : "GitHub anonymous " + (bucket === "search" ? "search" : "API") + " quota exhausted.";
  pullError(label + " Retry after " + new Date(until).toISOString() + ".", 429);
}

// Only construct GETs from validated repo names, numbers, SHAs and local route
// templates. Never forward request headers, follow pagination URLs or use gh auth.
async function githubGet(path: string, limits: Limits, etag?: string) {
  const bucket = path.startsWith("/search/") ? "search" : "core";
  checkLimit(limits, bucket);
  const response = await fetch("https://api.github.com" + path, {
    redirect: "error",
    signal: AbortSignal.timeout(25_000),
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "Agent-Workbench",
      "Accept-Encoding": "gzip",
      ...(etag ? { "If-None-Match": etag } : {}),
    },
  }).catch(() => pullError("Cannot reach GitHub. Check the gateway network and retry.", 502));
  const remaining = response.headers.get("x-ratelimit-remaining");
  const exhausted = remaining === "0";
  const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
  if (bucket === "search" && remaining !== null && Number.isFinite(reset) && reset > Date.now())
    limits.searchBudget = { left: Number(remaining), reset };
  if (exhausted && Number.isFinite(reset) && reset > Date.now()) limits[bucket] = reset;
  if (response.ok || response.status === 304) limits.delay = 0;
  if (response.status === 304) return;
  if (!response.ok) {
    const retry = response.headers.get("retry-after");
    const denied = response.status === 403 || response.status === 429;
    let secondary = false;
    if (response.status === 403 && !exhausted && !retry) {
      const reader = response.body?.getReader();
      if (reader) {
        const first = await reader.read().catch(() => undefined);
        secondary = /secondary rate limit|abuse detection/i.test(new TextDecoder().decode(first?.value));
        await reader.cancel().catch(() => undefined);
      }
    } else await response.body?.cancel();
    if (response.status === 404) pullError("Not found on GitHub. Check the public repository and PR number.", 404);
    if (denied) {
      if (retry || secondary || (!exhausted && response.status === 429)) {
        const next = retry && /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry ?? "");
        limits.delay = Math.min(3600000, Math.max(60000, limits.delay * 2));
        limits.secondary = Number.isFinite(next) && next > Date.now() ? next : Date.now() + limits.delay;
      }
      if (exhausted && limits[bucket] <= Date.now()) limits[bucket] = Date.now() + 60000;
      checkLimit(limits, bucket);
      pullError("GitHub denied access (403). Check that this resource is public. No retry time was provided.", 403);
    }
    pullError("GitHub returned HTTP " + response.status + ". Check the public repository or try again later.", 502);
  }
  // Bound the decoded response before parsing large diffs on the gateway.
  const reader = response.body?.getReader();
  if (!reader) pullError("Empty GitHub response.", 502);
  const data: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const chunk = await reader.read().catch(() => pullError("GitHub transfer interrupted or timed out. Retry to refresh.", 502));
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > 12 * 1024 * 1024) {
      await reader.cancel();
      pullError("Response too large. View the full results on GitHub.", 502);
    }
    data.push(chunk.value);
  }
  return {
    value: JSON.parse(Buffer.concat(data).toString("utf8")) as unknown,
    etag: response.headers.get("etag"),
    more: /rel="next"/.test(response.headers.get("link") ?? ""),
  };
}

type RecordValue = Record<string, unknown>;
const record = (item: unknown): RecordValue => (item && typeof item === "object" ? (item as RecordValue) : {});
const string = (value: unknown) => (typeof value === "string" ? value : "");
const count = (value: unknown) => (typeof value === "number" ? value : 0);
const login = (row: RecordValue) => string(record(row.user).login) || "Unknown";
const sha = (value: unknown) => {
  const id = string(record(value).sha);
  return /^[a-f0-9]{40,64}$/.test(id) ? id : undefined;
};
function array(value: unknown) {
  if (!Array.isArray(value)) pullError("Unexpected GitHub response.", 502);
  return value.map(record);
}
function item(repo: string, row: RecordValue): PullItem {
  if (!Number.isSafeInteger(row.number) || !string(row.title)) pullError("Invalid PR response from GitHub.", 502);
  const mergedAt = string(row.merged_at) || string(record(row.pull_request).merged_at);
  const state = row.merged === true || mergedAt ? "merged" : row.state === "closed" ? "closed" : "open";
  const created = string(row.created_at);
  return {
    repo,
    number: count(row.number),
    title: string(row.title),
    author: string(record(row.user).login) || undefined,
    created,
    state,
    eventAt: state === "merged" ? mergedAt : state === "closed" ? string(row.closed_at) : created,
    updated: string(row.updated_at),
  };
}

export function preview(repo: string, number: number, value: unknown): PullItem {
  const row = record(value);
  if (row.number !== number || !row.pull_request) pullError("This number is not a pull request.", 404);
  return item(repo, row);
}

export function overview(repo: string, number: number, value: unknown): PullOverview {
  const row = record(value);
  const revision = sha(row.head);
  if (row.number !== number || !revision) pullError("Unexpected GitHub PR number or revision.", 502);
  return {
    ...item(repo, row),
    sha: revision,
    author: login(row),
    body: string(row.body),
    branch: string(record(row.head).label),
    base: string(record(row.base).ref),
    baseSha: sha(row.base),
    files: count(row.changed_files),
    additions: count(row.additions),
    deletions: count(row.deletions),
    mergeable: typeof row.mergeable === "boolean" ? row.mergeable : null,
    draft: row.draft === true,
  };
}

export function listPath(repo: string, state: string, sort: string, labels: string[], page: number,
  review?: { status: PullReview; since: string; until: string }) {
  const paging = new URLSearchParams({ per_page: "100", page: String(page) });
  const order = sort === "oldest" ? "asc" : "desc";
  const field = sort === "updated" ? "updated" : sort === "comments" ? "comments" : "created";
  // Search returns lighter issue records. Beyond its first 1,000 rows,
  // unfiltered open lists can still page through the pulls endpoint.
  if (page <= 10 || labels.length || state !== "open" || field === "comments") {
    if (page > 10) pullError("GitHub Search returns at most 1,000 results per query. Narrow the filters.");
    const query = ["repo:" + repo, "is:pr"];
    if (state) query.push(state === "closed" ? "is:closed -is:merged" : "is:" + state);
    for (const name of labels) query.push('label:"' + name + '"');
    if (review) query.push("review:" + review.status, "created:" + review.since + ".." + review.until);
    const q = query.join(" ");
    return "/search/issues?" + new URLSearchParams({ q, sort: field, order }) + "&" + paging;
  }
  return "/repos/" + repo + "/pulls?state=open&sort=" + field + "&direction=" + order + "&" + paging;
}

export function pullItems(repo: string, value: unknown) {
  return {
    items: array(record(value).items ?? value).map((row) => item(repo, row)),
    total: count(record(value).total_count),
    incomplete: record(value).incomplete_results === true,
  };
}
export const labelNames = (value: unknown) =>
  array(value)
    .map((row) => string(row.name))
    .filter(Boolean);

export function sectionPath(pull: PullOverview, section: PullSection, page: number) {
  const path = {
    files: "pulls/" + pull.number + "/files",
    comments: "issues/" + pull.number + "/comments",
    reviews: "pulls/" + pull.number + "/reviews",
    inline: "pulls/" + pull.number + "/comments",
    commits: "pulls/" + pull.number + "/commits",
    checks: "commits/" + pull.sha + "/check-runs",
    statuses: "commits/" + pull.sha + "/statuses",
  }[section];
  // Files and commits depend on both ends of the comparison. The fragment
  // identifies the local snapshot and never goes to GitHub.
  const revision = section === "files" || section === "commits" ? "#" + pull.sha + "." + (pull.baseSha ?? "") : "";
  return "/repos/" + pull.repo + "/" + path + "?per_page=100&page=" + page + revision;
}

export function entries(section: PullSection, value: unknown): PullEntry[] {
  return array(section === "checks" ? record(value).check_runs : value).map((row) => {
    const url = string(row.html_url || row.details_url || row.target_url || row.blob_url);
    const date = string(row.submitted_at || row.created_at || row.completed_at);
    switch (section) {
      case "files":
        return {
          name: string(row.filename),
          status: string(row.status),
          text: string(row.patch),
          additions: count(row.additions),
          deletions: count(row.deletions),
          url,
        };
      case "commits": {
        const commit = record(row.commit);
        return {
          name: string(row.sha).slice(0, 9),
          text: string(commit.message),
          status: string(record(commit.author).name),
          date: string(record(commit.author).date),
          url,
        };
      }
      case "checks":
        return {
          name: string(row.name),
          text: string(record(row.output).title),
          status: string(row.conclusion || row.status),
          date,
          url,
        };
      case "statuses":
        return { name: string(row.context), text: string(row.description), status: string(row.state), date, url };
      default:
        return {
          name: login(row),
          status: string(row.state),
          text: string(row.body),
          date,
          url,
          path: row.path ? string(row.path) + (row.line ? ":" + count(row.line) : "") : undefined,
        };
    }
  });
}
