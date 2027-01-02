import type { Command } from "commander";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assertSessionId, defaultStorePath, DocumentStore, ReviewStore, reviewError, reviewOriginals, reviewText } from "@agent-workbench/core";
import { parsePull } from "@agent-workbench/protocol";
import { reviewLibrary } from "@agent-workbench/server";

async function readDraft() {
  if (process.stdin.isTTY) reviewError("Pipe one JSON draft on stdin.");
  let input = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    input += chunk;
    if (input.length > 100000) reviewError("Review input too large.");
  }
  return reviewText(JSON.parse(input));
}

export function registerReview(program: Command) {
  const review = program.command("review").description("Manage local inline PR drafts. This command cannot publish.");
  for (const action of ["list", "save"]) {
    const command = review
      .command(action)
      .description(action === "save" ? "Save an original comment or one JSON draft and link the PR to this session." : "List drafts and the reviewed PR head.")
      .option("--pr <ref>", "Public PR URL or owner/repo#number. Load its overview if missing. Only saving creates a link.");
    if (action === "save")
      command.option("--sha <head>", "Reviewed head SHA (required for JSON input)").option("--id <draft>").option("--revision <n>")
        .option("--original [key]", "Save a recommended comment directly from this discussion, without rewriting or stdin.");
    else command.option("--refresh", "Check the latest public PR revision.")
      .option("--discussion", "Include recent, explicitly labelled original comments and their keys.");
    command.action(async (opts) => {
      const env = process.env;
      const file = env.AGENT_WORKBENCH_REVIEW_DB || (env.AGENT_WORKBENCH_STORE_PATH || defaultStorePath()) + ".pr.sqlite";
      const local = reviewLibrary(file, action === "list");
      try {
        const backendId = env.AGENT_WORKBENCH_CAPTURE_BACKEND || "codex";
        const sessionId = env.AGENT_WORKBENCH_CAPTURE_BACKEND ? env.AGENT_WORKBENCH_AGENT_SESSION_ID : env.CODEX_THREAD_ID;
        if (!sessionId || !["codex", "claude", "opencode"].includes(backendId))
          reviewError("Run this inside a native session.");
        assertSessionId(sessionId, backendId);
        const explicit = opts.pr === undefined ? undefined : parsePull(opts.pr);
        if (opts.pr !== undefined && !explicit) reviewError("Use a full PR URL or owner/repo#number.");
        const links = local.links(backendId, sessionId);
        const ref = explicit ?? (links.length === 1 ? links[0] : undefined);
        if (!ref) {
          const hint = "Use --pr owner/repo#number from the discussion. Saving links it automatically. No manual Link PR step.";
          if (action === "save") reviewError(hint);
          console.log(JSON.stringify({ links, hint }));
          return;
        }
        if ((opts.id === undefined) !== (opts.revision === undefined))
          reviewError("Updating requires both --id and --revision.");
        if (action === "save" && (!opts.original || opts.sha !== undefined) && !/^[a-f0-9]{40,64}$/.test(opts.sha))
          reviewError("Use --sha with the full reviewed head SHA, or --original to keep the agreed text and location.");
        const originals = opts.discussion || opts.original
          ? await reviewOriginals(ref, backendId, sessionId).catch(() => reviewError("Could not read this session. Select the comment and use Save as is."))
          : undefined;
        const original = opts.original === true && originals?.length === 1 ? originals[0]
          : originals?.find(item => item.key === opts.original);
        if (opts.original && !original)
          reviewError("No unique matching original. Check aw review list --discussion or select the text and use Save as is.");
        const content = action === "save" ? original ?? await readDraft() : undefined;
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        const head = await local.head(ref, !!opts.refresh);
        const db = local.db();
        if (action === "list") {
          const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='review_drafts'").get();
          const items = exists ? new ReviewStore(db).list(ref) : [];
          const linked = links.some((x) => x.repo === ref.repo && x.number === ref.number);
          const hint = linked ? undefined : "Save with --pr " + ref.repo + "#" + ref.number + " to link automatically.";
          console.log(JSON.stringify({ ...ref, sha: head.sha, baseSha: head.baseSha, linked, items, originals, hint }));
          return;
        }
        const docs = new DocumentStore(env.AGENT_WORKBENCH_DOCS_DIR);
        docs.prepare();
        const store = new ReviewStore(db);
        const item = db.transaction(() => {
          // Recheck inside the write transaction. Another client may have refreshed or unlinked the PR.
          const current = local.cachedHead(ref);
          if (!current || current.repo !== ref.repo || current.number !== ref.number ||
              (opts.sha !== undefined && current.sha !== opts.sha) || current.sha !== head.sha || current.baseSha !== head.baseSha)
            reviewError("The PR revision differs. Run aw review list --pr " + ref.repo + "#" + ref.number + " --refresh and verify the diff.");
          if (!explicit) {
            const now = local.links(backendId, sessionId);
            if (now.length !== 1 || now[0]?.repo !== ref.repo || now[0]?.number !== ref.number)
              reviewError("Session links changed. Specify the PR with --pr owner/repo#number.");
          }
          const saved = store.save(ref, {
            id: opts.id, revision: Number(opts.revision), content, original: !!original, originalSha: original?.originalSha
          }, current, { backendId, sessionId })!;
          if (explicit) local.linkDraft(current, backendId, sessionId);
          return saved;
        }).immediate();
        const signal = join(docs.root, [".notice", backendId, sessionId, "review", item.id, randomUUID()].join("."));
        await writeFile(signal, "", { flag: "wx", mode: 0o600 })
          .then(() => unlink(signal))
          .catch(() => {});
        console.log(JSON.stringify({ ...ref, id: item.id, revision: item.revision, version: item.version, stage: item.stage, linked: true,
          path: item.path, line: item.line, needsLocation: !item.line || item.sha !== head.sha || item.baseSha !== head.baseSha }));
      } catch (e) {
        console.error(
          (e as { code?: string }).code === "PULL_ERROR"
            ? (e as Error).message
            : "Check the local PR library, session and draft JSON."
        );
        process.exitCode = 1;
      } finally {
        local.close();
      }
    });
  }
}
