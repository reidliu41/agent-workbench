import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { prepareSessionDirectory } from "../security/sessionDirectory.js";

export const BACKUP_SOURCE_LIMIT = 32 * 1024 * 1024;
export const BACKUP_REDACTED = "[REDACTED]";
const sensitiveKey = /api[-_]?key|auth(?:orization)?|cookie|credential|pass(?:phrase|word)|secret|session[-_]?key|token/i;
const bearer = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const userInfo = /([a-z][a-z\d+.-]*:\/\/)[^\s/@]+@/gi;

function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { code: "BACKUP_ERROR", statusCode });
}

export function redactBackupValue(value: unknown, depth = 0): unknown {
  if (depth > 64) return BACKUP_REDACTED;
  if (typeof value === "string") {
    return value.replace(bearer, "Bearer [REDACTED]").replace(userInfo, `$1${BACKUP_REDACTED}@`);
  }
  if (Array.isArray(value)) return value.map((item) => redactBackupValue(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        sensitiveKey.test(key) ? BACKUP_REDACTED : redactBackupValue(item, depth + 1),
      ]),
    );
  }
  return value;
}

async function regularFile(path: string): Promise<void> {
  await prepareSessionDirectory(dirname(path), false);
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") fail("No Workbench state is available to back up.", 404);
    throw error;
  });
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
    fail("The backup source must be a regular, unlinked file.", 403);
  }
  if (info.size > BACKUP_SOURCE_LIMIT) fail("Workbench state exceeds the backup size limit.", 413);
}

async function privateDirectory(path: string): Promise<void> {
  await prepareSessionDirectory(path, false);
  const info = await lstat(path);
  if (process.getuid && info.uid !== process.getuid()) fail("Invalid backup directory owner.", 403);
}

export interface BackupExport {
  path: string;
  bytes: number;
  files: number;
  redactions: number;
}

export async function createBackup(directory: string, store: string, activity?: string): Promise<BackupExport> {
  const destination = resolve(directory);
  const source = resolve(store);
  await Promise.all([privateDirectory(destination), regularFile(source)]);
  const input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let raw: string;
  try {
    const info = await input.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > BACKUP_SOURCE_LIMIT) {
      fail("The backup source changed or exceeds the size limit.", 413);
    }
    raw = await input.readFile("utf8");
  } finally {
    await input.close();
  }
  let state: unknown;
  try {
    state = JSON.parse(raw);
  } catch {
    fail("Workbench state is not valid JSON.");
  }
  const before = JSON.stringify(state);
  const stateForExport = redactBackupValue(state);
  const redactions = before === JSON.stringify(stateForExport)
    ? 0
    : (JSON.stringify(stateForExport).match(/\[REDACTED\]/g) ?? []).length;
  // The gateway supplies its own durable Activity Center snapshot. Redact it
  // like the store state so backups never gain unreviewed fields.
  let activityForExport: unknown;
  if (activity !== undefined) {
    try {
      activityForExport = redactBackupValue(JSON.parse(activity));
    } catch {
      activityForExport = undefined;
    }
  }
  const content = `${JSON.stringify({
    version: 1,
    createdAt: new Date().toISOString(),
    format: "agent-workbench-state",
    state: stateForExport,
    ...(activityForExport !== undefined ? { activity: activityForExport } : {}),
  }, null, 2)}\n`;
  if (Buffer.byteLength(content) > BACKUP_SOURCE_LIMIT + 1024 * 1024) {
    fail("The redacted backup exceeds the size limit.", 413);
  }
  const path = join(destination, "backup.json");
  const output = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
    (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    await output.writeFile(content, "utf8");
    await output.sync();
    const info = await output.stat();
    if (!info.isFile() || info.nlink !== 1) fail("Invalid backup output.", 403);
    return { path, bytes: info.size, files: 1, redactions };
  } finally {
    await output.close();
  }
}
