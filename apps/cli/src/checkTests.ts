import { execFile } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { CheckConfig as Config, CheckScript as Custom } from "@agent-workbench/protocol";
import { CheckError, checkGit, type CheckSnapshot } from "@agent-workbench/core";

export type JobResult = { state?: "warning" | "skipped"; detail: string };
export type Job = { name: string; run: () => Promise<JobResult> };
const execute = promisify(execFile);
const optional = (e: unknown) => { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; };

// No installs. Build in a disposable export, including relative workspace links.
// This isolates build output, not the execution of untrusted project code.
async function prepare(snapshot: CheckSnapshot, dir: string) {
  const { info, contents } = snapshot;
  await mkdir(dir);
  await checkGit(info.root, ["checkout-index", "--all", "--prefix=" + dir + "/"]);
  if (info.scope === "working") {
    for (const file of info.files) {
      const dest = join(dir, file);
      if (await realpath(dirname(dest)).catch(optional) !== dirname(dest)) {
        let folder = dir;
        for (const part of file.split("/").slice(0,-1)) {
          folder = join(folder, part);
          const st = await lstat(folder).catch(optional);
          if (!st) await mkdir(folder);
          else if (!st.isDirectory()) throw new CheckError("Cannot export a symlinked folder.");
        }
      }
      await unlink(dest).catch(optional);
      const content = contents.get(file);
      if (content) await writeFile(dest, content.bytes, { flag:"wx", mode: content.mode === "100755" ? 0o755 : 0o644 });
    }
  }
  for (const relative of ["node_modules", "apps/web/node_modules", "packages/core/node_modules"]) {
    const src = join(info.root, relative), dest = join(dir, relative);
    if (!(await lstat(src).catch(optional))?.isDirectory()) continue;
    if (await realpath(dirname(dest)).catch(optional) !== dirname(dest) || await lstat(dest).catch(optional))
      throw new CheckError("Cannot copy dependencies into this snapshot.");
    await cp(src, dest, { recursive:true, verbatimSymlinks:true });
  }
}

function testEnvironment(home: string): NodeJS.ProcessEnv {
  return {
    HOME: home, PATH: process.env.PATH, LANG: process.env.LANG || "C.UTF-8", CI: "true",
    npm_config_offline:"true", npm_config_update_notifier:"false", npm_config_cache: join(home,"cache"),
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(),".cache/ms-playwright"),
    AGENT_WORKBENCH_CHROME_PATH: process.env.AGENT_WORKBENCH_CHROME_PATH,
  };
}

export async function testPlan(snapshot: CheckSnapshot, cfg: Config, verify: boolean, jobs: Job[], cleanup: (()=>Promise<void>)[]) {
  const { info, contents } = snapshot;
  const skip = (detail: string) => jobs.push({ name: "Project tests", run: async () => ({ state: "skipped", detail }) });
  if (!verify) return skip("Use --verify to run trusted project scripts.");
  const custom = [...cfg.checks ?? [], ...cfg.tests ?? [], ...cfg.performance ?? []];
  const manifest = contents.get("package.json")?.bytes ?? (info.files.includes("package.json") ? undefined :
    await checkGit(info.root, ["cat-file","blob",":package.json"]).catch(() => undefined));
  if (!manifest && !custom.length) return skip("No npm project found.");
  const pkg = JSON.parse(manifest?.toString() || "{}");
  const has = (key: string) => typeof pkg.scripts?.[key] === "string";
  const aw = pkg.name === "@agent-workbench/cli" && has("build:package");
  const scripts: Custom[] = [];
  if (cfg.defaults !== false) {
    const add = (name: string, script: string) => { if (has(script)) scripts.push({ name, script }); };
    add("Static analysis", "lint");
    add("Type checking", "typecheck");
    add("Build", aw ? "build:package" : "build");
    add("Package contents", "check:package");
    add("Unit tests", "test");
    if (aw) {
      add("Runtime safety", "smoke:security");
      add("Gateway authentication", "smoke:auth");
      add("Skills", "smoke:skills");
      add("Backup and restore", "smoke:backup");
      add("Uploaded screenshots", "smoke:uploads");
      add("Documents · desktop and mobile", "smoke:docs");
      add("PR review drafts", "smoke:review");
      add("Commit workflow", "smoke:checks");
    }
    add("Performance tests", "test:perf");
  }
  const all = [...scripts.map(item => custom.find(c => c.script === item.script) ?? item),
    ...custom.filter(item => !scripts.some(s => s.script === item.script))];
  if (!all.length) return skip("No matching npm scripts. Add local tests to configure coverage.");
  let cwd = "", home = "";
  jobs.push({ name: "Prepare test workspace", run: async () => {
    const temp = await mkdtemp(join(tmpdir(), "aw-verify-"));
    cleanup.push(() => rm(temp, { recursive:true, force:true }));
    home = join(temp,"home");
    await mkdir(home);
    const dir = join(temp,"source");
    await prepare(snapshot, dir);
    cwd = dir;
    return { detail: "Temporary copy · local dependencies" };
  } });
  for (const { name, script, maxMs } of all) jobs.push({ name, run: async () => {
    if (!cwd) return { state: "skipped", detail: "Workspace unavailable." };
    if (!has(script)) throw new CheckError("Missing script: " + script);
    const command = "npm run " + script;
    const start = performance.now();
    let metrics: string | undefined;
    try {
      const { stdout } = await execute("npm", ["run",script], { cwd, env: testEnvironment(home), timeout: 300000, maxBuffer: 4*1024*1024 });
      if (aw && script === "test:perf") metrics = stdout.match(/^Mobile login median \d+ ms · gateway p95 [\d.]+ ms$/m)?.[0];
    } catch (e) {
      const error = e as { killed?: boolean; code?: number };
      throw new CheckError(command + (error.killed ? " · timed out" : " · failed (exit " + (error.code ?? "unknown") + ")"));
    }
    const elapsed = Math.round(performance.now() - start);
    const detail = (metrics ?? command) + (maxMs ? " · limit " + maxMs + " ms" : "");
    if (maxMs && elapsed > maxMs) throw new CheckError(detail + " exceeded");
    return { detail };
  } });
  if (aw && cfg.defaults !== false) jobs.push({ name: "Performance · CLI startup", run: async () => {
    if (!cwd) return { state: "skipped", detail: "Workspace unavailable." };
    const samples = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      await execute(process.execPath, ["dist/cli/index.js","--version"], {cwd, env: testEnvironment(home), timeout: 15000});
      samples.push(Math.round(performance.now() - start));
    }
    samples.sort((a,b) => a-b);
    return { detail: "5 starts · median " + samples[2] + " ms · max " + samples[4] + " ms" };
  } });
}
