import { lstat, mkdir } from "node:fs/promises";
import { isAbsolute, parse, resolve } from "node:path";

export const SESSION_DIRECTORY_DEPTH_LIMIT = 32;
export const NEW_SESSION_DIRECTORY_DEPTH_LIMIT = 8;

function invalid(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), {
    code: statusCode === 403 ? "PATH_ESCAPE" : "INVALID_PATH",
    statusCode,
  });
}

export function validateSessionDirectoryPath(input: unknown): string {
  if (typeof input !== "string" || !input.trim() || input.length > 4096) {
    invalid("An absolute session folder path is required.");
  }
  if (/\0|[\x01-\x1f\x7f]/.test(input)) invalid("The session folder contains invalid characters.");
  if (!isAbsolute(input)) invalid("The session folder must be an absolute path.");
  const parts = input.split(/[\\/]+/);
  if (parts.includes("..")) invalid("The session folder cannot contain parent traversal.", 403);
  const target = resolve(input);
  const depth = target.split(/[\\/]+/).filter(Boolean).length;
  if (depth > SESSION_DIRECTORY_DEPTH_LIMIT) invalid("The session folder path is too deep.");
  return target;
}

export async function prepareSessionDirectory(input: unknown, create = false): Promise<string> {
  const target = validateSessionDirectoryPath(input);
  const { root } = parse(target);
  const parts = target.slice(root.length).split(/[\\/]+/).filter(Boolean);
  if (create && parts.length === 0) invalid("Choose a folder below the filesystem root.");
  let current = root;
  let missing = 0;
  for (const part of [undefined, ...parts]) {
    if (part) current = resolve(current, part);
    let info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!info) {
      if (!create || !part) {
        if (create && !part) invalid("The filesystem root is unavailable.", 403);
        return target;
      }
      missing += 1;
      if (missing > NEW_SESSION_DIRECTORY_DEPTH_LIMIT) {
        invalid("Too many missing folders must be created.", 403);
      }
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          const code = (error as NodeJS.ErrnoException).code;
          const statusCode = code === "EACCES" || code === "EPERM" || code === "EROFS" ? 403 : 400;
          invalid("The session folder could not be created in this location.", statusCode);
        }
      }
      info = await lstat(current);
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      invalid("Session folders cannot contain symbolic links or non-directory entries.", 403);
    }
  }
  return target;
}
