#!/usr/bin/env node
// Register a built source checkout without using npm as the runtime launcher.
import { constants } from "node:fs";
import { access, chmod, lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

if (process.platform === "win32") throw new Error("Use the npm package's native Windows command shims on this platform.");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = join(root, "dist/cli/index.js");
await access(entry, constants.R_OK);
const directory = resolve(process.env.AGENT_WORKBENCH_BIN_DIR || join(homedir(), "bin"));
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const launcher = `#!/usr/bin/env bash\nexec ${quote(process.execPath)} ${quote(entry)} "$@"\n`;
const plan = [];
for (const name of ["aw", "agent-workbench"]) {
  const target = join(directory, name);
  for (const folder of (process.env.PATH || "").split(":")) {
    const candidate = resolve(folder || ".", name);
    if (candidate === target) continue;
    try { await access(candidate, constants.X_OK); }
    catch { continue; }
    const sameEntry = await realpath(candidate).then((path) => path === entry, () => false);
    if (!sameEntry) throw new Error(`The command ${name} is already supplied by another executable: ${candidate}. It has been left unchanged.`);
  }
  let previous;
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() && await realpath(target) === entry) previous = undefined;
    else if (info.isFile() && info.uid === process.getuid?.()) {
      previous = await readFile(target, "utf8");
      const legacy = name === "agent-workbench" && previous.includes(root) && /exec\s+npm\s+run\s+serve/.test(previous);
      const owned = previous.startsWith("#!/usr/bin/env bash\nexec ") && previous.includes(quote(entry)) && previous.includes('"$@"');
      if (!legacy && !owned && previous !== launcher) throw new Error(`An unrelated ${name} file already exists in ${directory}. It has been left unchanged.`);
    } else throw new Error(`The ${name} command is not an owned Workbench launcher. It has been left unchanged.`);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  plan.push({ name, target, previous });
}
await mkdir(directory, { recursive: true, mode: 0o755 });
await chmod(entry, 0o755);
for (const { name, target, previous } of plan) {
  if (previous && previous !== launcher) {
    const backupDirectory = join(homedir(), ".agent-workbench/backups/launchers");
    await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
    const backup = join(backupDirectory, `${name}-${randomUUID()}.bak`);
    await writeFile(backup, previous, { mode: 0o600, flag: "wx" });
  }
  const temp = target + "." + randomUUID() + ".tmp";
  try { await writeFile(temp, launcher, { mode: 0o755, flag: "wx" }); await rename(temp, target); }
  finally { await unlink(temp).catch(() => undefined); }
  console.log(`Registered ${name}: ${target}`);
}
if (!(process.env.PATH || "").split(":").some((folder) => resolve(folder || ".") === directory)) console.log(`Add ${directory} to PATH to use these commands from any directory.`);
