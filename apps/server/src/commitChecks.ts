import type { FastifyInstance } from "fastify";
import { CheckError, checkGit, checkPushTarget, checkSettings, checkSnapshot, readCheckConfig, readChecks, saveCheckSettings, writeChecks } from "@agent-workbench/core";
import { validCommitMessage, type CheckSettings, type DocOwner } from "@agent-workbench/protocol";

const committing = new Set<string>();
function conflict(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 409, code: "CHECK_ERROR" });
}

export function registerCommitChecks(app: FastifyInstance, root: string, target: (id: string) => Promise<DocOwner>) {
  type Querystring = { taskId: string };
  type Body = { id: string; fingerprint: string; message: string; confirm: boolean; confirmPush?: string };
  app.get<{ Querystring: Querystring }>("/api/commit-checks", async ({ query }, reply) => {
    reply.header("cache-control", "private, no-store");
    return { report: await readChecks(root, await target(query.taskId)) };
  });
  const settingsError = (e: unknown) => conflict(e instanceof CheckError ? e.message : "Cannot access check settings in this Git working directory.");
  app.get<{ Querystring: Querystring }>("/api/commit-checks/settings", async ({ query }, reply) => {
    reply.header("cache-control", "private, no-store");
    return checkSettings((await target(query.taskId)).project).catch(settingsError);
  });
  app.put<{ Querystring: Querystring; Body: Pick<CheckSettings, "config" | "revision" | "root"> }>(
    "/api/commit-checks/settings", { bodyLimit: 65536 }, async ({ query, body }) => {
      const owner = await target(query.taskId);
      if (committing.has(body?.root)) conflict("A commit is already in progress.");
      return saveCheckSettings(owner.project, body).catch(settingsError);
    });
  app.post<{ Querystring: Querystring; Body: Body }>("/api/commit-checks/approve", { bodyLimit: 32768 }, async ({ query, body }) => {
    const owner = await target(query.taskId);
    const report = await readChecks(root, owner);
    if (!report || report.state !== "ready" || report.id !== body?.id || report.fingerprint !== body.fingerprint ||
      !report.finished || Date.now() - report.finished > 86400000 || !report.steps.length ||
      report.steps.some(step => !["passed", "warning", "skipped"].includes(step.state)))
      conflict("Run checks again before approving.");
    if (body.confirm !== true || !validCommitMessage(body.message)) conflict("Review the commit message first.");
    const message = body.message.trim();
    if (committing.has(report.root)) conflict("A commit is already in progress.");
    committing.add(report.root);
    try {
      // Resolve paths from the task, never from a submitted command or a report.
      const { info } = await checkSnapshot(owner.project).catch(() => conflict("Cannot verify the changes. Run checks again."));
      if ((await readCheckConfig(info.root).catch(settingsError)).revision !== (report.configRevision ?? null))
        conflict("Settings changed. Run checks again before approving.");
      if (info.fingerprint !== report.fingerprint || info.scope !== report.scope || info.root !== report.root ||
          info.branch !== report.branch || info.head !== report.head || JSON.stringify(info.files) !== JSON.stringify(report.files) ||
          (await readChecks(root, owner))?.id !== report.id) conflict("Changes differ from the report. Run checks again.");
      const destination = () => checkPushTarget(info.root, info.branch, info.head);
      const push = await destination().catch(() => conflict("Cannot verify the push destination."));
      if (push?.identity !== report.pushTarget?.identity || push?.identity !== body.confirmPush)
        conflict("Review the push destination and run checks again.");
      if (JSON.stringify(info.excluded) !== JSON.stringify(report.excluded ?? []))
        conflict("The list of excluded files changed. Run checks again.");
      report.state = "committing";
      report.message = message;
      await writeChecks(root, owner, report);
      try {
        if (info.scope === "working") {
          await checkGit(info.root, ["add", "--", ...info.files]);
          const staged = await checkSnapshot(info.root);
          if (staged.info.scope !== "staged" || staged.info.fingerprint !== info.fingerprint)
            throw new Error("Staged contents changed");
        }
        const tree = push && (await checkGit(info.root, ["write-tree"])).toString().trim();
        await checkGit(info.root, ["commit", "-m", message]);
        report.commit = (await checkGit(info.root, ["rev-parse", "HEAD"])).toString().trim();
        report.state = "committed";
        if (push) {
          // Hooks can change the index or branch. Only publish the reviewed tree,
          // with the expected parent, to the exact destination shown for approval.
          const commit = (await checkGit(info.root, ["log","-1","--format=%T%x00%P",report.commit,"--"])).toString().trimEnd();
          const branch = (await checkGit(info.root, ["symbolic-ref","--short","HEAD"])).toString().trim();
          if (commit !== tree + "\0" + info.head || branch !== info.branch || (await destination())?.identity !== push.identity)
            throw new Error("The commit or destination changed.");
          await checkGit(info.root, ["push", "--no-follow-tags", "--recurse-submodules=no", "--", push.remote,
            report.commit + ":refs/heads/" + push.branch]);
          report.state = "pushed";
        }
      } catch {
        report.state = "blocked";
        report.error = report.commit ? "Committed locally. Push not confirmed. Check the destination and remote history before retrying the push." :
          "Check Git status, identity and hooks before retrying. Files may be staged.";
      }
      if ((await readChecks(root, owner))?.id === report.id) await writeChecks(root, owner, report);
      return { report };
    } finally { committing.delete(report.root); }
  });
}
