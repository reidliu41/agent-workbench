import Database from "better-sqlite3";
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LaunchOptions, MixModelStatus } from "@agent-workbench/protocol";
import type { Room } from "./mixStore.js";

const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");

export function isModelId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._:/-]{0,127}$/i.test(value) && !value.includes("//");
}

export function isReasoningEffort(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
}

// Suggestions only. A missing, stale or incompatible CLI cache must not block manual entry.
export async function codexModelOptions(): Promise<Pick<LaunchOptions, "codexModels" | "codexEfforts">> {
  const empty = { codexModels: [], codexEfforts: {} };
  try {
    const file = await open(join(codexHome(), "models_cache.json"), "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return empty;
      const { models } = JSON.parse(await file.readFile("utf8"));
      if (!Array.isArray(models)) return empty;
      const names = new Set<string>();
      const codexEfforts: Record<string, string[]> = Object.create(null);
      for (const item of models) {
        if (item?.visibility !== "list" || !isModelId(item.slug) || names.has(item.slug)) continue;
        names.add(item.slug);
        if (Array.isArray(item.supported_reasoning_levels)) {
          const efforts = new Set<string>();
          for (const level of item.supported_reasoning_levels) {
            const effort = typeof level === "string" ? level : level?.effort;
            if (isReasoningEffort(effort)) efforts.add(effort);
          }
          codexEfforts[item.slug] = [...efforts];
        }
        if (names.size === 100) break;
      }
      return { codexModels: [...names], codexEfforts };
    } finally { await file.close(); }
  } catch { return empty; }
}

export async function codexModels(): Promise<string[]> {
  return (await codexModelOptions()).codexModels;
}

// Only on a status request. Look up this room's native thread IDs without reading
// messages or starting a CLI. Never infer an observed model from an override.
export async function reportedModels(room: Room): Promise<Record<string, MixModelStatus>> {
  const result: Record<string, MixModelStatus> = {};
  const threads = new Map<string, string>();
  for (const member of room.members) {
    const session = room.sessions[member.id];
    if (!session) continue;
    if (member.backend === "codex") threads.set(session.id, member.id);
    else if (session.lastModel) result[member.id] = { model: session.lastModel };
  }
  if (!threads.size) return result;
  let db: Database.Database | undefined;
  try {
    const home = codexHome();
    const name = (await readdir(home)).filter(file => /^state_\d+\.sqlite$/.test(file))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
    if (!name) return result;
    db = new Database(join(home, name), { readonly: true, fileMustExist: true, timeout: 0 });
    const query = db.prepare("SELECT model, reasoning_effort AS effort FROM threads WHERE id = ?");
    for (const [id, member] of threads) {
      const row = query.get(id) as MixModelStatus | undefined;
      if (isModelId(row?.model)) {
        result[member] = { model: row.model, effort: isModelId(row.effort) ? row.effort : undefined };
      }
    }
  } catch { /* Older CLIs may have no state database or no model column. */ }
  finally { db?.close(); }
  return result;
}
