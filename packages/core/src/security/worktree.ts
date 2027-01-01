import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { assertSessionId } from "./sessionId.js";

function outside(): never {
  throw Object.assign(new Error("Session file path escapes the session worktree."), {
    code: "SESSION_FILE_ERROR", statusCode: 400,
  });
}

function checkChild(root: string, path: string): string {
  const name = relative(root, path);
  if (!name || name === ".." || name.startsWith(".." + sep) || isAbsolute(name)) outside();
  return name;
}

// Resolve existing ancestors before creating anything. A dangling link is not
// equivalent to a missing directory, even when its target does not yet exist.
async function canonicalPath(path: string, allowMissing: boolean): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!allowMissing || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const missing: string[] = [];
  for (;;) {
    const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (entry) {
      const ancestor = await realpath(path);
      return join(ancestor, ...missing.reverse());
    }
    const parent = dirname(path);
    if (parent === path) outside();
    missing.push(basename(path));
    path = parent;
  }
}

export async function sessionFilePath(worktree: string, name: string, create = false) {
  const path = name.trim();
  if (!path) throw new Error("Missing required field: path");
  if (isAbsolute(path) || path.includes("\0")) outside();
  const absolute = resolve(worktree, path);
  const relativePath = checkChild(worktree, absolute).split(sep).join("/");
  const [root, target] = await Promise.all([realpath(worktree), canonicalPath(absolute, create)]);
  checkChild(root, target);
  return { absolutePath: target, relativePath };
}

// Only AW-managed worktrees have this layout. Native sessions may run in
// arbitrary project directories chosen by the operator.
export async function managedWorktreePath(root: string, project: string, id: string): Promise<string> {
  assertSessionId(id);
  if (!project || project === "." || project === ".." || /[\\/\0]/.test(project) || isAbsolute(project)) {
    throw new Error("Invalid session worktree directory.");
  }
  const path = resolve(root, project, id);
  checkChild(root, path);
  const [base, target] = await Promise.all([canonicalPath(resolve(root), true), canonicalPath(path, true)]);
  if (target !== join(base, project, id)) throw new Error("Invalid session worktree directory.");
  return path;
}
