import type { Command } from "commander";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { assertSessionId, defaultStorePath, DocumentStore, ReviewStore, reviewError } from "@agent-workbench/core";
import { parsePull, type PullRef, type PullOverview } from "@agent-workbench/protocol";

export function registerReview(program: Command) {
  const review = program.command("review").description("Manage local inline PR drafts. This command cannot publish.");
  for (const action of ["list", "save"]) {
    const command = review
      .command(action)
      .description(action === "save" ? "Read a single JSON draft from stdin." : "List PR drafts and the cached head.")
      .option("--pr <ref>", "Linked PR URL or owner/repo#number");
    if (action === "save")
      command.requiredOption("--sha <head>", "Reviewed head SHA").option("--id <draft>").option("--revision <n>");
    command.action(async (opts) => {
      const env = process.env;
      let db: Database.Database | undefined;
      try {
        const backendId = env.AGENT_WORKBENCH_CAPTURE_BACKEND || "codex";
        const sessionId = env.AGENT_WORKBENCH_CAPTURE_BACKEND ? env.AGENT_WORKBENCH_AGENT_SESSION_ID : env.CODEX_THREAD_ID;
        if (!sessionId || !["codex", "claude", "opencode"].includes(backendId))
          reviewError("Run this inside a linked native session.");
        assertSessionId(sessionId, backendId);
        db = new Database(
          env.AGENT_WORKBENCH_REVIEW_DB || (env.AGENT_WORKBENCH_STORE_PATH || defaultStorePath()) + ".pr.sqlite",
          { fileMustExist: true, timeout: 500, readonly: action === "list" }
        );
        const refs = db
          .prepare("SELECT repo,number FROM links WHERE backendId=? AND sessionId=?")
          .all(backendId, sessionId) as PullRef[];
        const wanted = opts.pr ? parsePull(opts.pr) : refs.length === 1 ? refs[0] : undefined;
        const ref = refs.find((x) => x.repo === wanted?.repo && x.number === wanted.number);
        if (!ref) reviewError("Link a PR in AW and select it with --pr owner/repo#number.");
        const data = db
          .prepare("SELECT data FROM cache WHERE path=?")
          .pluck()
          .get("/repos/" + ref.repo + "/pulls/" + ref.number);
        if (typeof data !== "string") reviewError("Open the PR in AW to load its revision first.");
        const head: PullOverview = JSON.parse(data);
        if (action === "list") {
          const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='review_drafts'").get();
          const items = exists ? new ReviewStore(db).list(ref) : [];
          console.log(JSON.stringify({ ...ref, sha: head.sha, items }));
          return;
        }
        if (opts.sha !== head.sha || process.stdin.isTTY) reviewError("Check the PR revision and pipe JSON on stdin.");
        if ((opts.id === undefined) !== (opts.revision === undefined))
          reviewError("Updating requires both --id and --revision.");
        let input = "";
        for await (const chunk of process.stdin.setEncoding("utf8")) {
          input += chunk;
          if (input.length > 100000) reviewError("Review input too large.");
        }
        const docs = new DocumentStore(env.AGENT_WORKBENCH_DOCS_DIR);
        docs.prepare();
        const item = new ReviewStore(db).save(
          ref,
          { id: opts.id, revision: Number(opts.revision), content: JSON.parse(input) },
          head,
          { backendId, sessionId }
        )!;
        const signal = join(docs.root, [".notice", backendId, sessionId, "review", item.id, randomUUID()].join("."));
        await writeFile(signal, "", { flag: "wx", mode: 0o600 })
          .then(() => unlink(signal))
          .catch(() => {});
        console.log(JSON.stringify({ id: item.id, revision: item.revision, stage: item.stage }));
      } catch (e) {
        console.error(
          (e as { code?: string }).code === "PULL_ERROR"
            ? (e as Error).message
            : "Check the local PR library, session and draft JSON."
        );
        process.exitCode = 1;
      } finally {
        db?.close();
      }
    });
  }
}
