import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
  reviewStages,
  reviewVersionLimit,
  type PullRef,
  type ReviewDraft,
  type ReviewVersion,
  type ReviewText,
  type ReviewSelection,
  type ReviewStage,
} from "@agent-workbench/protocol";

export function reviewError(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { statusCode, code: "PULL_ERROR" });
}
export function reviewText(input: ReviewText, original = false): ReviewText {
  const valid = (s: string, n: number) => typeof s === "string" && !!s.trim() && s.length <= n && !s.includes("\0");
  if (!input || !valid(input.title, 160) || !valid(input.body, 16000))
    reviewError("Enter a short title and a comment (up to 16,000 characters).");
  const { path, line, start, side } = input;
  // Only an explicit local capture may be saved before a line is chosen.
  if (original && path === "" && line === 0 && start === undefined && side === "RIGHT")
    return { title: input.title.trim(), body: input.body, path, line, side };
  if (!valid(path, 1024) || /[\x00-\x1f\x7f]/.test(path) || path.split("/").some((p) => !p || p === "." || p === ".."))
    reviewError("Enter the exact file path relative to the repository.");
  if (
    !Number.isSafeInteger(line) ||
    line < 1 ||
    (start !== undefined && (!Number.isSafeInteger(start) || start < 1 || start > line)) ||
    !["LEFT", "RIGHT"].includes(side)
  )
    reviewError("Check the side, first and last line.");
  return {
    title: input.title.trim(),
    body: original ? input.body : input.body.trim(),
    path,
    line,
    side,
    ...(start && start < line ? { start } : {}),
  };
}

export type ReviewChange = Partial<ReviewSelection> & {
  content?: ReviewText;
  original?: boolean;
  originalSha?: string;
  stage?: ReviewStage;
  pinned?: boolean;
  remove?: boolean;
};
export class ReviewStore {
  constructor(private db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS review_drafts(
        id TEXT PRIMARY KEY, repo TEXT, number INTEGER, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS review_by_pr ON review_drafts(repo,number);
      CREATE TABLE IF NOT EXISTS review_versions(
        id TEXT, version INTEGER, data TEXT NOT NULL, PRIMARY KEY(id,version));
    `);
  }
  list(ref: PullRef): ReviewDraft[] {
    return (
      this.db
        .prepare("SELECT data FROM review_drafts WHERE repo=? AND number=?")
        .pluck()
        .all(ref.repo, ref.number) as string[]
    )
      .map((s) => JSON.parse(s) as ReviewDraft)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);
  }
  get(ref: PullRef, id: string): ReviewDraft {
    const raw =
      typeof id === "string" &&
      this.db
        .prepare("SELECT data FROM review_drafts WHERE repo=? AND number=? AND id=?")
        .pluck()
        .get(ref.repo, ref.number, id);
    if (typeof raw !== "string") reviewError("Draft not found. Refresh to see the latest changes.", 404);
    return JSON.parse(raw);
  }
  history(ref: PullRef, id: string): ReviewVersion[] {
    this.get(ref, id);
    return (
      this.db.prepare("SELECT data FROM review_versions WHERE id=? ORDER BY version DESC").pluck().all(id) as string[]
    ).map((s) => JSON.parse(s));
  }
  current(ref: PullRef, item: ReviewSelection) {
    const draft = this.get(ref, item?.id);
    if (draft.revision !== item.revision) reviewError("This draft has changed. Refresh before continuing.", 409);
    return draft;
  }
  save(
    ref: PullRef,
    change: ReviewChange,
    base?: { sha: string; baseSha?: string },
    source?: ReviewDraft["source"]
  ): ReviewDraft | null {
    return this.db
      .transaction(() => {
        const old = change.id === undefined ? undefined : this.current(ref, change as ReviewSelection);
        if (old && change.remove === true) {
          this.db.prepare("DELETE FROM review_versions WHERE id=?").run(old.id);
          this.db.prepare("DELETE FROM review_drafts WHERE id=?").run(old.id);
          return null;
        }
        const updated = Date.now();
        let data: ReviewDraft;
        if (change.content) {
          if (!base || !/^[a-f0-9]{40,64}$/.test(base.sha)) reviewError("Open this PR to load its revision first.");
          const original = change.original === true;
          const content = reviewText(change.content, original);
          const anchor = original && change.originalSha;
          if (anchor && (typeof anchor !== "string" || !/^[a-f0-9]{40,64}$/.test(anchor)))
            reviewError("Invalid original revision.");
          // An old link must remain visibly outdated even if the same line
          // number also happens to be present in today's diff.
          const outdated = anchor && anchor !== base.sha;
          const id = old?.id ?? randomUUID();
          const version: ReviewVersion = {
            ...content,
            version: (old?.version ?? 0) + 1,
            updated,
            sha: anchor || base.sha,
            baseSha: outdated ? undefined : base.baseSha,
          };
          const same = (d: ReviewDraft) =>
            d.path === content.path && d.line === content.line && d.side === content.side &&
            d.start === content.start && d.body === content.body &&
            d.sha === version.sha && d.baseSha === version.baseSha;
          if (old && original && same(old)) return old;
          if (!old) {
            const list = this.list(ref);
            const duplicate = list.find(same);
            if (duplicate) return duplicate;
            if (list.length >= 250) reviewError("Remove old drafts before adding more to this PR.");
          }
          this.db.prepare("INSERT INTO review_versions VALUES(?,?,?)").run(id, version.version, JSON.stringify(version));
          this.db.prepare("DELETE FROM review_versions WHERE id=? AND version<=?").run(id, version.version - reviewVersionLimit);
          data = {
            ...version,
            repo: ref.repo,
            number: ref.number,
            source: old?.source ?? source,
            id,
            pinned: old?.pinned ?? false,
            stage: "Draft",
            revision: (old?.revision ?? 0) + 1,
          };
        } else {
          if (old && !old.line && change.stage === "Ready") reviewError("Choose a file and line in Edit first.");
          if (
            !old ||
            !((change.stage && reviewStages.includes(change.stage)) || typeof change.pinned === "boolean") ||
            (change.stage !== undefined && !reviewStages.includes(change.stage))
          )
            reviewError("Choose a valid review status.");
          data = {
            ...old,
            stage: change.stage ?? old.stage,
            pinned: typeof change.pinned === "boolean" ? change.pinned : old.pinned,
            revision: old.revision + 1,
            updated,
          };
        }
        this.db
          .prepare("INSERT OR REPLACE INTO review_drafts VALUES(?,?,?,?)")
          .run(data.id, ref.repo, ref.number, JSON.stringify(data));
        return data;
      })
      .immediate();
  }
  markPublished(ref: PullRef, selected: ReviewSelection[], stage: "Added" | "Submitted") {
    return this.db
      .transaction(() => selected.map((item) => this.save(ref, { id: item.id, revision: item.revision, stage })))
      .immediate();
  }
}
