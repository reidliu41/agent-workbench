import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, rename, rm, rmdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseDocument } from "yaml";
import { PROMPT_CONTROL_PATTERN, SKILL_CONTENT_LIMIT, SKILL_NAME_PATTERN, skillTitle } from "@agent-workbench/protocol";
import type { CaptureSkill, DeleteSkillRequest, NativeSkill, SaveSkillRequest, SkillBackendId, SkillDeletionPreview, SkillLibraryResponse, SkillLocation, Task } from "@agent-workbench/protocol";

type SkillTask = Pick<Task, "backendId" | "worktreePath">;
interface Location extends SkillLocation { base: string; parts: string[] }
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
function fail(statusCode: number, message: string): never { throw Object.assign(new Error(message), { statusCode, code: "SKILL_LIBRARY_ERROR" }); }
function skillName(name: string): void {
  if (typeof name !== "string" || name.length > 64 || !new RegExp(SKILL_NAME_PATTERN).test(name)) fail(400, "Use a skill name of 1–64 lowercase letters, numbers and single hyphens.");
  if (["synced", "anthropic-skills"].includes(name)) fail(400, "This name is reserved by the native CLI. Choose another skill name.");
}

export function parseSkill(content: string, folderName: string): { name: string; title: string; description: string } {
  skillName(folderName);
  if (typeof content !== "string" || content.length > SKILL_CONTENT_LIMIT || new RegExp(PROMPT_CONTROL_PATTERN).test(content)) fail(400, "SKILL.md is too large or contains terminal control characters.");
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) fail(400, "Start SKILL.md with YAML frontmatter between --- lines, including name and description.");
  let metadata: Record<string, unknown>;
  try {
    const document = parseDocument(match[1]!, { uniqueKeys: true });
    if (document.errors.length) throw document.errors[0];
    metadata = document.toJS({ maxAliasCount: 20 });
  } catch { fail(400, "SKILL.md frontmatter must be valid YAML with unique fields."); }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || metadata.name !== folderName) fail(400, "The frontmatter name must match the skill's folder name.");
  if (typeof metadata.description !== "string" || !metadata.description.trim() || metadata.description.length > 1024) fail(400, "Add a description of 1–1024 characters explaining when to use the skill.");
  return { name: folderName, title: skillTitle(content, folderName), description: metadata.description };
}

function managed(content: string): boolean {
  const footer = /\n<!-- AW managed ([a-f0-9]{64}) -->\n$/.exec(content);
  return Boolean(footer && hash(content.slice(0, footer.index)) === footer[1]);
}

/** Native files only: no model calls, CLI processes or Workbench store copies. */
export class NativeSkillLibrary {
  private readonly writes = new Map<string, Promise<unknown>>();
  constructor(private readonly home = process.env.AGENT_WORKBENCH_TEST_SKILLS_HOME ?? homedir()) {}

  async captureSkill(backend: SkillBackendId, template: string, enabled: boolean, mode: "check" | "sync" | "install"): Promise<CaptureSkill> {
    const task: SkillTask = { backendId: backend };
    const name = "aw-capture";
    const location = (await this.locations(task))[0]!;
    const result = (state: CaptureSkill["state"]): CaptureSkill => ({ backend, state });
    try {
      const content = `${template}\n<!-- AW managed ${hash(template)} -->\n`;
      let current: string | undefined;
      try {
        const folder = await this.directory(location, false, name);
        current = await this.content(join(folder, "SKILL.md"));
      } catch (error) {
        if (!absent(error)) throw error;
      }
      if (current !== undefined && !managed(current)) return result("custom");
      if (!enabled) {
        if (current && mode !== "check") {
          const folder = await this.directory(location, false, name);
          const path = join(folder, "SKILL.md");
          if (await this.content(path) !== current) return result("custom");
          await unlink(path);
          await rmdir(folder).catch(() => undefined);
        }
        return result(current && mode === "check" ? "installed" : "disabled");
      }
      if (current === content) return result("installed");
      if (mode === "check") return result(current ? "outdated" : "missing");
      if (mode === "sync" && !current) {
        const profile = await lstat(dirname(location.directory)).catch(() => undefined);
        if (!profile?.isDirectory()) return result("missing");
      }
      if (mode === "install" && !current) await mkdir(location.base, { recursive: true, mode: 0o700 });
      await this.save(task, { name, content, locationId: location.id, revision: current ? hash(current) : undefined }, !!current);
      return result("installed");
    } catch {
      return result("unavailable");
    }
  }

  private async locations(task: SkillTask): Promise<Location[]> {
    if (!["codex", "claude", "opencode", "hermes"].includes(task.backendId)) fail(400, "Native Skills currently support Codex CLI, Claude Code, OpenCode and Mad Hermes.");
    const backend = task.backendId as SkillBackendId;
    const home = resolve(this.home);
    const result: Location[] = [];
    const add = (base: string, parts: string[], scope: Location["scope"], primary: boolean) => {
      const directory = join(base, ...parts);
      if (!result.some((item) => item.directory === directory)) result.push({ base, parts, directory, scope, primary, id: hash(`${backend}:${directory}`).slice(0, 24) });
    };
    if (backend === "codex") {
      const profile = resolve(process.env.CODEX_HOME ?? join(home, ".codex"));
      add(dirname(profile), [basename(profile), "skills"], "personal", true);
    } else if (backend === "opencode") {
      const custom = process.env.OPENCODE_CONFIG_DIR?.trim();
      const xdg = process.env.XDG_CONFIG_HOME?.trim();
      if (custom) {
        const profile = resolve(custom);
        add(dirname(profile), [basename(profile), "skills"], "personal", true);
      } else if (xdg) {
        const profile = resolve(xdg, "opencode");
        add(dirname(profile), [basename(profile), "skills"], "personal", true);
      } else {
        add(home, [".config", "opencode", "skills"], "personal", true);
      }
    } else if (backend === "hermes") {
      const profile = resolve(process.env.HERMES_HOME ?? join(home, ".hermes"));
      add(dirname(profile), [basename(profile), "skills"], "personal", true);
      if (task.worktreePath) add(resolve(task.worktreePath), [".hermes", "skills"], "project", false);
    } else {
      const profile = resolve(process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"));
      add(dirname(profile), [basename(profile), "skills"], "personal", true);
    }
    return result;
  }

  private async directory(location: Location, create: boolean, name?: string): Promise<string> {
    if (name !== undefined) skillName(name);
    let current = await realpath(location.base);
    for (const part of [...location.parts, ...(name ? [name] : [])]) {
      current = join(current, part);
      try {
        const info = await lstat(current);
        if (!info.isDirectory() || info.isSymbolicLink()) fail(400, "Skill directories must be real directories. Manage linked skills outside Workbench.");
      } catch (error) {
        if (!absent(error) || !create) throw error;
        try { await mkdir(current, { mode: 0o700 }); } catch (failure) { if ((failure as NodeJS.ErrnoException).code !== "EEXIST") throw failure; }
        const info = await lstat(current);
        if (!info.isDirectory() || info.isSymbolicLink()) fail(400, "The skill directory changed. Refresh and try again.");
      }
    }
    return current;
  }

  private async content(path: string): Promise<string> {
    if (constants.O_NOFOLLOW === undefined) {
      const linkInfo = await lstat(path);
      if (linkInfo.isSymbolicLink()) fail(400, "SKILL.md must not be a symbolic link. Manage linked skills outside Workbench.");
    }
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ELOOP") fail(400, "SKILL.md must not be a symbolic link. Manage linked skills outside Workbench.");
      throw error;
    });
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size > SKILL_CONTENT_LIMIT * 4) fail(400, "SKILL.md must be a regular, unlinked text file within the size limit.");
      return await handle.readFile("utf8");
    } finally { await handle.close(); }
  }

  private async read(location: Location, name: string, backend: SkillBackendId): Promise<NativeSkill> {
    const directory = await this.directory(location, false, name), path = join(directory, "SKILL.md");
    const content = await this.content(path), metadata = parseSkill(content, name);
    return { ...metadata, id: `${location.id}:${name}`, locationId: location.id, scope: location.scope, path, content, revision: hash(content), invocation: `${backend === "codex" ? "$" : "/"}${name}` };
  }

  async list(task: SkillTask): Promise<SkillLibraryResponse> {
    const locations = await this.locations(task), skills: NativeSkill[] = [];
    let skipped = 0;
    for (const location of locations) {
      let directory: string;
      try { directory = await this.directory(location, false); } catch (error) { if (!absent(error)) skipped++; continue; }
      let entries = await readdir(directory, { withFileTypes: true });
      const maxSkillEntries = 2000;
      if (entries.length > maxSkillEntries) {
        skipped += entries.length - maxSkillEntries;
        entries = entries.slice(0, maxSkillEntries);
      }
      for (let index = 0; index < entries.length; index += 16) {
        const batch = await Promise.all(entries.slice(index, index + 16).filter((entry) => !entry.name.startsWith(".")).map(async (entry) => {
          if (!entry.isDirectory() || entry.isSymbolicLink()) { skipped++; return; }
          try { return await this.read(location, entry.name, task.backendId as SkillBackendId); } catch { skipped++; }
        }));
        skills.push(...batch.filter((entry): entry is NativeSkill => Boolean(entry) &&
          !(entry?.name === "aw-capture" && managed(entry.content))));
      }
    }
    return { backendId: task.backendId as SkillBackendId, locations: locations.map(({ base: _base, parts: _parts, ...location }) => location),
      skills: skills.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path)), skipped };
  }

  private async location(task: SkillTask, id: string): Promise<Location> {
    const location = (await this.locations(task)).find((item) => item.id === id);
    if (!location) fail(400, "The skill location is no longer available for this session. Refresh the library.");
    return location;
  }

  async get(task: SkillTask, locationId: string, name: string): Promise<NativeSkill> {
    try { return await this.read(await this.location(task, locationId), name, task.backendId as SkillBackendId); }
    catch (error) { if (absent(error)) fail(404, "Skill not found. Refresh the library."); throw error; }
  }

  /** Inspect only on an explicit Del request; no polling or background tree scans. */
  private async deletionSnapshot(directory: string): Promise<{ revision: string; files: number; directories: number }> {
    const digest = createHash("sha256");
    let files = 0, directories = 0, entries = 0;
    const walk = async (path: string, relative: string, depth: number): Promise<void> => {
      if (++entries > 20000 || depth > 32) fail(400, "This skill is too large for quick deletion. Manage it through the filesystem.");
      const info = await lstat(path, { bigint: true });
      if (info.isSymbolicLink() || !info.isDirectory() && (!info.isFile() || info.nlink !== 1n)) fail(400, "This skill contains linked or unsupported files. Manage it through the filesystem.");
      // Moving the root changes its ctime; its identity, mtime and children stay verifiable.
      digest.update(JSON.stringify([relative, info.dev.toString(), info.ino.toString(), info.mode.toString(), info.nlink.toString(), info.size.toString(), info.mtimeNs.toString(), relative ? info.ctimeNs.toString() : ""]));
      if (info.isDirectory()) {
        if (relative) directories++;
        for (const name of (await readdir(path)).sort()) await walk(join(path, name), relative ? `${relative}/${name}` : name, depth + 1);
      } else files++;
    };
    await walk(directory, "", 0);
    return { revision: digest.digest("hex"), files, directories };
  }

  async previewDeletion(task: SkillTask, locationId: string, name: string): Promise<SkillDeletionPreview> {
    const skill = await this.get(task, locationId, name), directory = dirname(skill.path);
    return { skill, directory, ...await this.deletionSnapshot(directory) };
  }

  async delete(task: SkillTask, locationId: string, name: string, input: DeleteSkillRequest): Promise<{ deleted: true; directory: string }> {
    const location = await this.location(task, locationId);
    skillName(name);
    if (typeof input.revision !== "string" || !/^[a-f0-9]{64}$/.test(input.revision)) fail(400, "Review the skill directory before deleting it.");
    return this.serialized(`${location.id}:${name}`, async () => {
      // Never use the client-provided path as a filesystem target.
      const directory = await this.directory(location, false, name);
      if (input.confirmedDirectory !== directory) fail(400, "Confirm the exact skill directory shown in the dialog.");
      await this.read(location, name, task.backendId as SkillBackendId);
      const before = await this.deletionSnapshot(directory);
      if (before.revision !== input.revision) fail(409, "The skill directory changed since confirmation. Cancel, refresh and try again.");
      const temporary = join(dirname(directory), `.aw-delete-${randomUUID()}`);
      // Move just this folder out of discovery before removing it, then verify its identity again.
      await this.directory(location, false, name);
      await rename(directory, temporary);
      try {
        if ((await this.deletionSnapshot(temporary)).revision !== input.revision) fail(409, "The skill directory changed while deleting. Refresh and try again.");
        await rm(temporary, { recursive: true, force: false });
      } catch (error) {
        // Restore when possible without replacing another skill created at the original path.
        if (await lstat(directory).then(() => false, absent)) await rename(temporary, directory).catch(() => undefined);
        throw error;
      }
      return { deleted: true, directory };
    });
  }

  private async serialized<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.writes.get(key) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(operation);
    this.writes.set(key, pending);
    try { return await pending; }
    catch (error) { if (absent(error)) fail(404, "Skill not found. Refresh the library."); throw error; }
    finally { if (this.writes.get(key) === pending) this.writes.delete(key); }
  }

  async save(task: SkillTask, input: SaveSkillRequest, updating: boolean): Promise<NativeSkill> {
    parseSkill(input.content, input.name);
    if (updating && (typeof input.revision !== "string" || !/^[a-f0-9]{64}$/.test(input.revision))) fail(400, "Refresh the skill before saving an edit.");
    if (!updating && input.revision !== undefined) fail(400, "Use Edit to update an existing skill.");
    const location = await this.location(task, input.locationId);
    const key = `${location.id}:${input.name}`;
    return this.serialized(key, async () => {
      const directory = await this.directory(location, !updating, input.name), target = join(directory, "SKILL.md");
      if (updating && hash(await this.content(target)) !== input.revision) fail(409, "This skill changed since you opened it. Refresh it before saving your edit.");
      const mode = updating ? (await lstat(target)).mode & 0o777 : 0o600;
      const temporary = join(directory, `.aw-skill-${randomUUID()}.tmp`);
      try {
        const handle = await open(temporary, "wx", mode);
        try { await handle.writeFile(input.content, "utf8"); await handle.sync(); } finally { await handle.close(); }
        await this.directory(location, false, input.name);
        if (updating) {
          if (hash(await this.content(target)) !== input.revision) fail(409, "This skill changed while saving. Refresh it before trying again.");
          await rename(temporary, target);
        } else {
          try { await link(temporary, target); } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") fail(409, "A skill with this folder name already exists. Use Edit or choose another name.");
            throw error;
          }
        }
      } finally { await unlink(temporary).catch(() => undefined); }
      return this.read(location, input.name, task.backendId as SkillBackendId);
    });
  }
}
