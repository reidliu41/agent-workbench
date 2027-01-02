import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { CommitReport, DocOwner, FileChange, PushTarget } from "@agent-workbench/protocol";
import { childEnvironment } from "../security/process.js";
import { assertSessionId } from "../security/sessionId.js";

const execute = promisify(execFile);
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
const lines = (s: string) => s.split("\0").filter(Boolean);
const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
export class CheckError extends Error {}

export async function checkGit(cwd: string, args: string[]) {
  const env = childEnvironment();
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  env.GIT_TERMINAL_PROMPT = "0";
  const { stdout } = await execute("git", ["--no-optional-locks", "--literal-pathspecs", ...args], {
    cwd, env, encoding: "buffer", timeout: 60000, maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

// Inspect local Git metadata only. Keep credentials and push URLs out of reports.
export async function checkPushTarget(root: string, branch: string, head: string): Promise<PushTarget | null> {
  const git = async (...args: string[]) => (await checkGit(root, args)).toString().trimEnd();
  const remotes = (await git("remote")).split("\n").filter(Boolean);
  if (!remotes.length) return null;
  const [tracking, ref] = (await git("for-each-ref", "--format=%(upstream:remotename)%00%(upstream:remoteref)",
    "refs/heads/" + branch)).split("\0");
  const remote = tracking || (remotes.includes("origin") ? "origin" : remotes[0]);
  if (!remote || !remotes.includes(remote) || !/^[a-zA-Z0-9_][\w.-]*$/.test(remote) ||
    (!tracking && remotes.length > 1 && !remotes.includes("origin")))
    throw new CheckError("Set an unambiguous upstream branch before approving a push.");
  const destination = tracking === remote && ref?.startsWith("refs/heads/") ? ref.slice(11) : branch;
  const url = await git("remote", "get-url", "--push", "--all", remote);
  const mirror = await git("config", "--bool", "--get", "remote." + remote + ".mirror").catch(() => "false");
  if (!url || /[\r\n]/.test(url) || mirror === "true" || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(destination))
    throw new CheckError("Review the remote configuration. Checks requires a single non-mirror destination.");
  const ahead = head ? await git("rev-list", "--count", "refs/remotes/" + remote + "/" + destination + ".." + head, "--")
    .then(Number, () => null) : 0;
  const identity = hash(JSON.stringify([remote, destination, url, ahead]));
  return { remote, branch: destination, ahead, identity };
}

function changes(output: string): FileChange[] {
  const parts = lines(output), rows: FileChange[] = [];
  for (let i=0; i<parts.length; i+=2) rows.push({ kind:parts[i]!, path:parts[i+1]! });
  return rows;
}

export type CheckSnapshot = Awaited<ReturnType<typeof checkSnapshot>>;
// Hash exactly one scope. In particular, never mix working tree edits into a
// partially staged file. Read blobs directly, without external diff programs.
export async function checkSnapshot(project: string) {
  const root = (await checkGit(project, ["rev-parse", "--show-toplevel"])).toString().replace(/\r?\n$/, "");
  const git = async (...args: string[]) => (await checkGit(root, args)).toString();
  const [branch, head, gitDir, conflicts, stagedRows, unstagedRows, untracked] = await Promise.all([
    git("symbolic-ref", "--short", "HEAD").then(s => s.trim()),
    git("rev-parse", "--verify", "HEAD").then(s => s.trim()).catch(() => ""),
    git("rev-parse", "--absolute-git-dir").then(s => s.replace(/\r?\n$/, "")),
    git("ls-files", "--unmerged", "-z"),
    git("diff", "--cached", "--no-renames", "--name-status", "-z").then(changes),
    git("diff", "--no-renames", "--name-status", "-z").then(changes),
    git("ls-files", "--others", "--exclude-standard", "-z").then(lines)
  ]);
  if (/[\x00-\x1f\ufffd]/.test(root) || conflicts.length)
    throw new CheckError("Resolve conflicts or unsupported paths before checking.");
  for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer"]) {
    if (await lstat(join(gitDir, name)).catch(e => { if (!missing(e)) throw e; })) throw new CheckError("Finish the current Git operation first.");
  }
  const scope = stagedRows.length ? "staged" as const : "working" as const;
  const unstaged = [...unstagedRows, ...untracked.map(path=>({path,kind:"?"}))];
  const selected = new Map((stagedRows.length ? stagedRows : unstaged).map(row=>[row.path,row.kind]));
  const files = [...selected.keys()].sort();
  if (!files.length) throw new CheckError("Nothing to commit.");
  if (files.length > 500 || files.join("").length > 60000) throw new CheckError("Stage a smaller set of files first.");
  const stagedEntries = stagedRows.length ? await git("ls-files", "--stage", "-z", "--", ...files) : "";
  const entries = new Map(lines(stagedEntries).map(s => [s.slice(s.indexOf("\t")+1), s.slice(0,s.indexOf("\t")).split(" ")]));
  const digest = createHash("sha256").update(JSON.stringify([root, branch, head]));
  const contents = new Map<string, { bytes: Buffer; mode: string }>();
  let total = 0;
  for (const file of files) {
    if (/[\x00-\x1f\x7f\ufffd\u202a-\u202e\u2066-\u2069]/.test(file) || file.split("/").some(c => !c || c === ".." || c === ".git"))
      throw new CheckError("Unsupported filename. Review paths in Git.");
    let mode = "", bytes: Buffer | undefined;
    if (scope === "staged") {
      const entry = entries.get(file);
      if (entry) {
        if (!/^100(644|755)$/.test(entry[0]!)) throw new CheckError("Review symlinks or submodules manually.");
        mode = entry[0]!;
        bytes = await checkGit(root, ["cat-file", "blob", entry[1]!]);
      }
    } else {
      const path = join(root, file);
      const st = await lstat(path).catch(e => { if (!missing(e)) throw e; });
      if (st) {
        if (!st.isFile() || await realpath(dirname(path)) !== dirname(path)) throw new CheckError("Review symlinks or submodules manually.");
        if (st.size > 16 * 1024 * 1024) throw new CheckError("Review files over 16 MiB manually.");
        const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        try { bytes = await fd.readFile(); } finally { await fd.close(); }
        mode = st.mode & 0o100 ? "100755" : "100644";
      }
    }
    if (bytes) {
      if ((total += bytes.length) > 48 * 1024 * 1024) throw new CheckError("Stage a smaller set of changes first.");
      contents.set(file, { bytes, mode });
    }
    digest.update(JSON.stringify([file, mode, bytes && hash(bytes)]));
  }
  return { contents, untracked, info: { root, branch, head, scope, files, fileKinds: files.map(path=>selected.get(path)!),
    excluded: stagedRows.length ? unstaged : [], staged: stagedRows.length, unstaged: unstagedRows.length,
    untracked: untracked.length, fingerprint: digest.digest("hex") } };
}

function reportPath(root: string, owner: DocOwner) {
  assertSessionId(owner.session, owner.backend);
  if (!/^[a-z]+$/.test(owner.backend)) throw new CheckError("Unknown session.");
  return join(root, ".checks." + owner.backend + "." + owner.session + ".json");
}

export async function readChecks(root: string, owner: DocOwner): Promise<CommitReport | null> {
  const fd = await open(reportPath(root, owner), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(e => { if (!missing(e)) throw e; });
  if (!fd) return null;
  try {
    const st = await fd.stat();
    if (!st.isFile() || st.size > 512 * 1024 || (st.mode & 0o077)) throw new CheckError("Invalid report.");
    const data = JSON.parse(await fd.readFile("utf8"));
    if (data.project !== resolve(owner.project)) return null;
    return data.report;
  } finally { await fd.close(); }
}

export async function writeChecks(root: string, owner: DocOwner, report: CommitReport) {
  const path = reportPath(root, owner);
  const temp = path + "." + randomUUID();
  const json = JSON.stringify({ project: resolve(owner.project), report });
  if (Buffer.byteLength(json) > 512 * 1024) throw new CheckError("Report too large.");
  await writeFile(temp, json, { flag: "wx", mode: 0o600 });
  await rename(temp, path);
  const signal = join(root, [".notice", owner.backend, owner.session, "check", report.id, randomUUID()].join("."));
  await writeFile(signal, "", { flag: "wx", mode: 0o600 }).then(() => unlink(signal)).catch(() => {});
}
