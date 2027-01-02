import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { ReviewStore, reviewError, reviewOriginals, type ReviewChange } from "@agent-workbench/core";
import {
  pullUrl,
  type PullEntry,
  type PullOverview,
  type PullRef,
  type ReviewDraft,
  type ReviewLocation,
  type ReviewSelection,
  type ReviewSubmission,
} from "@agent-workbench/protocol";
import { registerReviewConnection } from "./githubReview.js";
import { transcriptPath } from "./sessionHandoffs.js";

type Query = Record<string, unknown>;
export function locateReview(draft: ReviewDraft, head: PullOverview, patch?: string): ReviewLocation {
  const fallback = pullUrl(draft) + "/files";
  if (!draft.line || !draft.path)
    return { state: "Invalid", url: fallback, reason: "Choose a file and line in Edit before posting." };
  if (draft.sha !== head.sha || draft.baseSha !== head.baseSha)
    return { state: "Outdated", url: fallback, reason: "Revision changed. Check the new diff and save the location again." };
  const invalid: ReviewLocation = {
    state: "Invalid",
    url: fallback,
    reason: "No matching line in the returned diff. Check the file, side and range.",
  };
  if (!patch) return invalid;
  const start = draft.start ?? draft.line,
    left = draft.side === "LEFT";
  let n = 0,
    first = -1,
    hunk = -1;
  const lines = patch.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("@@")) {
      const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (!header) return invalid;
      n = Number(header[left ? 1 : 2]);
      hunk = i;
      first = -1;
      continue;
    }
    if (hunk < 0 || !(line.startsWith(" ") || line.startsWith(left ? "-" : "+"))) continue;
    if (n === start && (!left || line.startsWith("-"))) first = i;
    if (n++ !== draft.line || first < 0 || (left && !line.startsWith("-"))) continue;
    const prefix = left ? "L" : "R";
    const hash = createHash("sha256").update(draft.path).digest("hex");
    const url = fallback + "#diff-" + hash + prefix + start + (draft.start ? "-" + prefix + draft.line : "");
    const snippet = lines.slice(Math.max(hunk + 1, first - 1), i + 2);
    const context = (snippet.length > 9 ? [...snippet.slice(0, 4), "…", ...snippet.slice(-4)] : snippet)
      .map((s) => s.slice(0, 350))
      .join("\n");
    return { state: "Verified", context, url };
  }
  return invalid;
}

interface Sources {
  db: () => Database.Database;
  target: (query: Query) => PullRef;
  session: (query: Query) => readonly [string, string];
  head: (ref: PullRef, live: boolean) => Promise<PullOverview>;
  files: (pull: PullOverview, page: number) => Promise<{ items: PullEntry[]; more: boolean }>;
  comments: (pull: PullOverview) => PullEntry[];
}
export function registerReviewDrafts(app: FastifyInstance, src: Sources) {
  let db: ReviewStore | undefined;
  const store = () => (db ??= new ReviewStore(src.db()));
  const { publish, requireAccount } = registerReviewConnection(app);
  const sending = new Set<string>();
  const key = (ref: PullRef) => ref.repo + "#" + ref.number;
  const idle = (ref: PullRef) => {
    if (sending.has(key(ref))) reviewError("This review is being sent.", 409);
  };
  const route = "/api/pr/review";
  app.get<{ Querystring: Query }>(route + "/originals", async ({ query }, reply) => {
    reply.header("cache-control", "private, no-store");
    const ref = src.target(query);
    const [backend, id] = src.session(query);
    try {
      const path = backend === "codex" || backend === "claude" ? await transcriptPath(id, backend) : undefined;
      return await reviewOriginals(ref, backend, id, path, query.latest === "1");
    } catch (error) {
      // A new session without a transcript can still draft from its live context.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      reviewError("Could not read this discussion. Select the comment and use Save as is.", 409);
    }
  });
  app.get<{ Querystring: { id: string } }>(route + "/target", async ({ query }) => {
    store();
    const ref =
      typeof query.id === "string" && src.db().prepare("SELECT repo,number FROM review_drafts WHERE id=?").get(query.id);
    if (!ref) reviewError("Draft not found.", 404);
    return ref;
  });
  app.get<{ Querystring: Query }>(route, async ({ query }, reply) => {
    reply.header("cache-control", "no-store");
    const ref = src.target(query);
    if (query.history) return store().history(ref, String(query.history));
    const head = await src.head(ref, query.live === "1");
    return { items: store().list(ref), sha: head.sha, baseSha: head.baseSha };
  });
  type Change = ReviewChange & { sha?: string; baseSha?: string; source?: ReviewDraft["source"] };
  app.post<{ Querystring: Query; Body: Change }>(route, { bodyLimit: 110000 }, async ({ query, body }) => {
    const ref = src.target(query);
    if (!body) reviewError("Missing review changes.");
    const head = body.content ? await src.head(ref, false) : undefined;
    if (head && (head.sha !== body.sha || head.baseSha !== body.baseSha))
      reviewError("The PR changed. Refresh and verify the location.", 409);
    const source = body.source;
    if (
      source &&
      (!["codex", "claude", "opencode"].includes(source.backendId) ||
        typeof source.sessionId !== "string" ||
        !/^[\w-]{1,160}$/.test(source.sessionId))
    )
      reviewError("Invalid source session.");
    idle(ref);
    return { item: store().save(ref, body, head, source && { backendId: source.backendId, sessionId: source.sessionId }) };
  });
  function selected(ref: PullRef, items: ReviewSelection[]) {
    if (
      !Array.isArray(items) ||
      !items.length ||
      items.length > 100 ||
      new Set(items.map((i) => i?.id)).size !== items.length
    )
      reviewError("Select 1 to 100 unique drafts.");
    return items.map((item) => store().current(ref, item));
  }
  async function verify(ref: PullRef, drafts: ReviewDraft[], live: boolean) {
    const head = await src.head(ref, live);
    const paths = new Set(drafts.filter((d) => d.line && d.sha === head.sha && d.baseSha === head.baseSha).map((d) => d.path));
    const patches = new Map<string, string>();
    for (let i = 1; paths.size && i <= 30; i++) {
      const page = await src.files(head, i);
      for (const file of page.items) if (paths.delete(file.name)) patches.set(file.name, file.text ?? "");
      if (!page.more) break;
    }
    const comments = src.comments(head);
    const locations: Record<string, ReviewLocation> = {};
    for (const d of drafts) {
      const loc = locateReview(d, head, patches.get(d.path));
      if (comments.some((c) => c.path === d.path + ":" + d.line || c.text?.trim() === d.body)) loc.similar = true;
      locations[d.id] = loc;
    }
    return { head: head.sha, baseSha: head.baseSha, locations };
  }
  app.post<{ Querystring: Query; Body: { items: ReviewSelection[]; live?: boolean } }>(
    route + "/verify",
    async ({ query, body }) => {
      const ref = src.target(query);
      return verify(ref, selected(ref, body?.items), body.live === true);
    }
  );
  app.post<{ Querystring: Query; Body: ReviewSubmission }>(
    route + "/submit",
    { bodyLimit: 64000 },
    async ({ query, body }) => {
      const ref = src.target(query);
      if (
        body?.confirm !== true ||
        typeof body.event !== "string" ||
        !["PENDING", "COMMENT", "APPROVE", "REQUEST_CHANGES"].includes(body.event) ||
        typeof body.summary !== "string" ||
        body.summary.length > 8000 ||
        (["COMMENT", "REQUEST_CHANGES"].includes(body.event) && !body.summary.trim())
      )
        reviewError("Review the summary and confirm the action.");
      requireAccount(body);
      const drafts = selected(ref, body.items);
      if (drafts.some((d) => d.stage !== "Ready")) reviewError("Only ready drafts can be sent.", 409);
      idle(ref);
      sending.add(key(ref));
      try {
        const check = await verify(ref, drafts, true);
        if (Object.values(check.locations).some((l) => l.state !== "Verified"))
          reviewError("Check outdated or invalid locations first.", 409);
        const head = await src.head(ref, true);
        if (head.state !== "open" || head.sha !== check.head || head.baseSha !== check.baseSha)
          reviewError("The PR changed or closed. Review it again.", 409);
        selected(ref, body.items);
        const id = await publish(ref, body, drafts);
        try {
          store().markPublished(ref, body.items, body.event === "PENDING" ? "Added" : "Submitted");
        } catch {
          reviewError("GitHub received the review, but local drafts changed. Check GitHub before continuing.", 409);
        }
        return { id };
      } finally {
        sending.delete(key(ref));
      }
    }
  );
}
