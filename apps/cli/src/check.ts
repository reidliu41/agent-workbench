import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Command } from "commander";
import { assertSessionId, checkGit, checkPushTarget, checkSnapshot, CheckError, DocumentStore, readCheckConfig, readChecks, writeChecks, type CheckSnapshot } from "@agent-workbench/core";
import { commitCommand, validCommitMessage, type CommitReport, type DocOwner } from "@agent-workbench/protocol";
import { testPlan, type Job } from "./checkTests.js";

const privatePath = /(?:^|\/)(?:\.env(?:\..+)?|\.npmrc|\.netrc|\.aws|\.ssh|\.agent-workbench|\.aw-checks\.local\.json|\.checks\..+|id_(?:rsa|ed25519)|credentials\.json|auth\.json|sessions|uploads|backups|captures|node_modules)(?:\/|$)|\.(?:key|pem|p12|pfx|sqlite3?|db|jsonl|log)(?:$|[.-])/i;
const secret = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|AKIA)[\w-]{16,}|(?:password|secret|api[_-]?key|token)["']?\s*[:=]\s*["'][a-zA-Z0-9/+=_-]{16,}["']|https?:\/\/[^\s/@]+:[^\s/@]+@/i;
const personal = /(?:\/(?:home|Users)\/(?!user\b|example\b)[\w.-]+\/|\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b|[\w.+-]+@(?!example\.|localhost\b)[\w-]+\.[a-z]{2,}\b)/i;
const list = (files: string[]) => files.slice(0,5).join(", ") + (files.length > 5 ? " and " + (files.length-5) + " more" : "");

function inspections({ info, contents, untracked }: CheckSnapshot): Job[] {
  const diff = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", ...(info.scope === "staged" ? ["--cached"] : [])];
  return [
    { name: "Private data", run: async () => {
      const files = [], binary = [];
      for (const [path, {bytes}] of contents) {
        if (privatePath.test(path) && !/\.env\.(example|sample|template)$/.test(path)) files.push(path);
        else if (bytes.includes(0)) binary.push(path);
        else if (secret.test(bytes.toString())) files.push(path);
      }
      if (files.length) throw new CheckError("Review sensitive files or values in " + list(files));
      const patch = await checkGit(info.root, [...diff,"-U0","--"]);
      const added = patch.toString().split("\n").filter(line => line.startsWith("+") && !line.startsWith("+++ "));
      if (added.some(line => personal.test(line)) || info.scope === "working" && [...contents.values()].some(({bytes}) => !bytes.includes(0) && personal.test(bytes.toString())))
        return { state: "warning", detail: "Review possible local paths, addresses or emails." };
      if (binary.length) return { state: "warning", detail: "Inspect binary files manually: " + list(binary) };
      return { detail: "No matching sensitive paths or credential patterns" };
    }},
    { name: ".gitignore", run: async () => {
      const exposed = untracked.filter(path => privatePath.test(path) && !/\.env\.(example|sample|template)$/.test(path));
      if (exposed.length) return { state:"warning", detail:"Review local files outside the staged set: " + list(exposed) };
      const ignored = (await checkGit(info.root, ["ls-files","-ci","--exclude-standard","-z"])).toString().split("\0").filter(Boolean);
      if (ignored.length) return { state: "warning", detail: "Already tracked but ignored: " + list(ignored) };
      return { detail: "No tracked files matched active ignore rules" };
    }},
    { name: "Licenses and branding", run: async () => {
      const review = [...contents].filter(([path, {bytes}]) =>
        /(?:^|\/)(?:vendor|licenses?|third[-_]party|.*(?:logo|branding|trademark))|\.(?:svg|webp|png|jpg|gif|woff2?|mp4)$|(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i.test(path) ||
        /(?:^|\s)(?:SPDX-License-Identifier:|all rights reserved|©\s?\d{4}|proprietary software)/i.test(bytes.toString())).map(([path]) => path);
      const manifest = (await checkGit(info.root, [...diff,"-U0","--","package.json","*/package.json"])).toString();
      if (/^\+\s*".+":\s*"(?:[~^]?\d+\.\d+|git\+|https?:)/m.test(manifest)) review.push("package dependencies");
      return review.length ? { state: "warning", detail: "Review source and permissions: " + list(review) } :
        { detail: "No matching asset, attribution or dependency changes" };
    }},
    { name: "Diff integrity", run: async () => {
      await checkGit(info.root, [...diff, "--check"]).catch(() => { throw new CheckError("Run git diff " + (info.scope === "staged" ? "--cached " : "") + "--check for details."); });
      if (info.scope === "working") {
        for (const file of untracked) {
          const bytes = contents.get(file)?.bytes;
          if (bytes && !bytes.includes(0) && /[ \t]+\r?$|^<{7} /m.test(bytes.toString())) throw new CheckError("Check whitespace or conflict markers in " + file);
        }
      }
      return { detail: "Whitespace and conflict markers checked" };
    }}
  ];
}

async function run(owner: DocOwner, message: string, verify: boolean) {
  const store = new DocumentStore(process.env.AGENT_WORKBENCH_DOCS_DIR);
  store.prepare();
  const report: CommitReport = {
    id: randomUUID(), state:"running", started:Date.now(), branch:"", root:"", head:"", fingerprint:"",
    scope:"working", files:[], staged:0, unstaged:0, untracked:0, message,
    steps:[{ name:"Git changes", state:"running" }]
  };
  const save = async () => {
    if ((await readChecks(store.root, owner))?.id !== report.id) throw new CheckError("A newer run superseded this check.");
    await writeChecks(store.root, owner, report);
  };
  const cleanup: (()=>Promise<void>)[] = [];
  const first = report.steps[0]!;
  const detail = (e: unknown) => e instanceof CheckError ? e.message : "Check the repository, branch and local configuration.";
  await writeChecks(store.root, owner, report);
  try {
    const snapshot = await checkSnapshot(owner.project);
    const { info } = snapshot;
    Object.assign(report, info);
    Object.assign(first, { state:"passed", ms:Date.now() - report.started, detail: info.files.length + " files · " + info.scope });
    const jobs = inspections(snapshot);
    const { config, revision } = await readCheckConfig(info.root);
    report.configRevision = revision;
    for (const rule of config.rules ?? []) jobs.push({ name: rule.name, run: async () => {
      const matches: string[] = [];
      for (const [path, { bytes }] of snapshot.contents) {
        if (rule.target === "path" ? path.includes(rule.contains) : !bytes.includes(0) && bytes.includes(rule.contains))
          matches.push(path);
      }
      if (matches.length) throw new CheckError("Review matches in " + list(matches));
      return { detail: "No matches in selected " + (rule.target === "path" ? "paths" : "text files") };
    }});
    const required = jobs.length;
    await testPlan(snapshot, config, verify, jobs, cleanup);
    jobs.push({ name: "Recheck changes", run: async () => {
      if ((await readCheckConfig(info.root)).revision !== revision) throw new CheckError("Settings changed. Run checks again.");
      const current = (await checkSnapshot(owner.project)).info;
      if (info.fingerprint !== current.fingerprint || info.scope !== current.scope) throw new CheckError("Changes detected. Run checks again.");
      report.excluded = current.excluded;
      report.unstaged = current.unstaged;
      report.untracked = current.untracked;
      report.pushTarget = await checkPushTarget(info.root, info.branch, info.head);
      return { detail: "Same branch, revision and file contents" };
    }});
    report.steps.push(...jobs.map(job => ({name:job.name, state:"waiting" as const})));
    console.log(info.branch + " · " + info.files.length + " " + info.scope + " files");
    for (const [i, job] of jobs.entries()) {
      const step = report.steps[i+1]!;
      step.state = "running";
      await save();
      const start = performance.now();
      try {
        const result = i >= required && i < jobs.length-1 && report.steps.slice(1,required + 1).some(s => s.state === "failed")
          ? { state:"skipped" as const, detail:"Resolve blocking checks first." } : await job.run();
        step.state = result.state ?? "passed";
        step.detail = result.detail;
      } catch (e) {
        step.state = "failed";
        step.detail = detail(e);
      }
      step.ms = Math.round(performance.now() - start);
      console.log(step.state + " · " + step.name + " · " + step.ms + " ms · " + step.detail);
    }
  } catch (e) {
    const step = report.steps.find(s => s.state === "running");
    if (step) Object.assign(step, { state:"failed", detail:detail(e) });
    report.error = detail(e);
  } finally {
    for (const dispose of cleanup) await dispose().catch(() => { report.error = "Could not remove the temporary workspace."; });
    store.close();
  }
  report.state = report.error || report.steps.some(s => s.state === "failed") ? "blocked" : "ready";
  report.finished = Date.now();
  await save();
  if (report.state === "blocked") {
    console.error(report.error ?? "Resolve failed checks and rerun.");
    process.exitCode = 1;
  } else {
    console.log("Review in Dev → Checks. No Git changes made.");
    console.log(commitCommand(report, message));
  }
}

export function registerCheck(program: Command) {
  program.command("check").description("Run pre-commit checks and review results in Dev → Checks.")
    .option("-m, --message <text>", "Suggested commit message")
    .option("--message-file <file>", "Read a message from a file or - for stdin")
    .option("--verify", "Run trusted npm scripts in a temporary copy")
    .action(async opts => {
      try {
        const env = process.env, native = env.AGENT_WORKBENCH_CAPTURE_BACKEND;
        const backend = native || (env.CODEX_THREAD_ID ? "codex" : "local");
        const session = native ? env.AGENT_WORKBENCH_AGENT_SESSION_ID : env.CODEX_THREAD_ID || "manual";
        if (!["codex","claude","opencode","local"].includes(backend)) throw new CheckError("Unknown session.");
        assertSessionId(session, backend);
        const project = resolve(env.AGENT_WORKBENCH_WORKTREE || process.cwd());
        let message = opts.message ?? "chore: update project files";
        if (opts.messageFile === "-") {
          message = "";
          for await (const chunk of process.stdin.setEncoding("utf8")) message += chunk;
        } else if (opts.messageFile) message = await readFile(opts.messageFile, "utf8");
        if (!validCommitMessage(message)) throw new CheckError("Use a plain commit message without model names or attribution.");
        await run({ backend, session, project }, message.trim(), !!opts.verify);
      } catch (e) {
        console.error(e instanceof CheckError ? e.message : "Cannot start checks. Verify the session, message and private storage.");
        process.exitCode = 1;
      }
    });
}
