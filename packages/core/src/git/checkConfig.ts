import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckConfig, CheckSettings } from "@agent-workbench/protocol";
import { CheckError, checkGit } from "./commitChecks.js";

const filename = ".aw-checks.local.json";
const maxBytes = 32768;
const scriptName = /^[a-zA-Z0-9][\w:.-]{0,99}$/;
const groups = ["checks", "tests", "performance"] as const;
const invalid = () => new CheckError("Check .aw-checks.local.json. Use named npm scripts and positive whole milliseconds.");
const validName = (name: unknown) => typeof name === "string" && !!name.trim() && name.length <= 80 && !/[\x00-\x1f]/.test(name);

function validate(input: unknown): CheckConfig {
  const config = input as CheckConfig;
  if (!config || typeof config !== "object" || Array.isArray(config) ||
    Object.keys(config).some(k => !["defaults", "rules", ...groups].includes(k)) ||
    (config.defaults !== undefined && typeof config.defaults !== "boolean")) throw invalid();
  if (config.rules !== undefined && (!Array.isArray(config.rules) || config.rules.length > 20 ||
    config.rules.some(r => !r || !validName(r.name) || !["path","text"].includes(r.target) ||
      typeof r.contains !== "string" || !r.contains.trim() || r.contains.length > 512))) throw invalid();
  for (const key of groups) {
    const rows = config[key];
    if (rows !== undefined && (!Array.isArray(rows) || rows.length > 20 ||
      rows.some(r => !r || !validName(r.name) || typeof r.script !== "string" || !scriptName.test(r.script) ||
        (r.maxMs !== undefined && (!Number.isSafeInteger(r.maxMs) || r.maxMs < 1))))) throw invalid();
  }
  return config;
}

async function readFile(path: string, limit: number) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(e => {
    if (e.code !== "ENOENT") throw invalid();
  });
  if (!fd) return;
  try {
    const info = await fd.stat();
    if (!info.isFile() || info.size > limit) throw invalid();
    return await fd.readFile();
  } finally { await fd.close(); }
}

export async function readCheckConfig(root: string): Promise<Pick<CheckSettings, "config" | "revision">> {
  const bytes = await readFile(join(root, filename), maxBytes);
  if (!bytes) return { config: {}, revision: null };
  try {
    const config = validate(JSON.parse(bytes.toString()));
    return { config, revision: createHash("sha256").update(bytes).digest("hex") };
  } catch { throw invalid(); }
}

// Offer names only, from the same manifest that a verified run would use.
async function scriptChoices(root: string): Promise<string[]> {
  try {
    const staged = await checkGit(root, ["diff", "--cached", "--quiet", "--no-ext-diff"]).then(() => false, e => {
      if (e.code !== 1) throw e;
      return true;
    });
    const bytes = staged ? await checkGit(root, ["cat-file", "blob", ":package.json"]) :
      await readFile(join(root, "package.json"), 1024 * 1024);
    if (!bytes || bytes.length > 1024 * 1024) return [];
    const scripts = JSON.parse(bytes.toString()).scripts;
    return Object.keys(scripts).filter(name => scriptName.test(name) && typeof scripts[name] === "string").sort();
  } catch { return []; }
}

export async function checkSettings(project: string): Promise<CheckSettings> {
  const root = (await checkGit(project, ["rev-parse", "--show-toplevel"])).toString().replace(/\r?\n$/, "");
  if (!root || /[\x00-\x1f\ufffd]/.test(root)) throw new CheckError("Open a Git working directory first.");
  // check-ignore rejects literal pathspec mode. Its only argument is our fixed filename.
  const [prefs, scripts, ignored] = await Promise.all([
    readCheckConfig(root), scriptChoices(root),
    checkGit(root, ["--no-literal-pathspecs", "check-ignore", "-q", "--", filename]).then(() => true, () => false)
  ]);
  return { root, scripts, ignored, ...prefs };
}

const saving = new Set<string>();
export async function saveCheckSettings(project: string, draft: Pick<CheckSettings, "config" | "revision" | "root">) {
  const config = validate(draft?.config);
  const data = JSON.stringify(config, null, 2) + "\n";
  if (Buffer.byteLength(data) > maxBytes) throw new CheckError("Keep the settings file under 32 KiB.");
  const { root, scripts, ignored } = await checkSettings(project);
  if (!ignored) throw new CheckError("Ignore .aw-checks.local.json in Git before saving.");
  const stale = () => new CheckError("Settings changed. Reload before saving.");
  if (root !== draft.root || saving.has(root)) throw stale();
  for (const key of groups) {
    if (config[key]?.some(item => !scripts.includes(item.script)))
      throw new CheckError("Choose an existing npm script or remove the missing script.");
  }
  saving.add(root);
  const path = join(root, filename);
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, data, { flag: "wx", mode: 0o600 });
    try {
      if ((await readCheckConfig(root)).revision !== draft.revision) throw stale();
      if (draft.revision === null) await link(temp, path);
      else await rename(temp, path);
    } finally { await unlink(temp).catch(() => {}); }
    return { revision: createHash("sha256").update(data).digest("hex") };
  } finally { saving.delete(root); }
}
