import Database from "better-sqlite3";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { putSessionHandoff, type SessionHandoff } from "@agent-workbench/protocol";
import { emptySessionGraph, normalizeSessionGraph, updateSessionGraph, removeGraphSessions, moveSessionOnBoard, mergeSessionCustomization } from "@agent-workbench/protocol";
import type {
  AgentEvent,
  ApprovalRequest,
  DiffSnapshot,
  Project,
  SessionSnapshot,
  SessionBoardState,
  BoardSession,
  MoveSessionBoardRequest,
  SessionCustomization,
  SessionLaunch,
  UpdateSessionCustomizationRequest,
  Task,
  SavedPrompt,
  SavePromptRequest,
  SavedShellCommand,
  SaveShellCommandRequest,
  SessionGraphState,
  SessionGraphOperation,
} from "@agent-workbench/protocol";
import { defaultStorePath, type LocalStoreHealth, parseStore, type WorkbenchStore } from "./localStore.js";

export function defaultSqliteStorePath(): string {
  return join(homedir(), ".agent-workbench", "agent-workbench.sqlite");
}

export class SqliteStore implements WorkbenchStore {
  async listHandoffs(): Promise<SessionHandoff[]> {
    const row = this.open().prepare("SELECT value FROM meta WHERE key = 'handoffs'").get() as { value: string } | undefined;
    return row ? parseJson<SessionHandoff[]>(row.value) : [];
  }
  async putHandoff(record: SessionHandoff, expectedRevision: number): Promise<void> {
    this.open().transaction(() => {
      const row = this.open().prepare("SELECT value FROM meta WHERE key = 'handoffs'").get() as { value: string } | undefined;
      const records: SessionHandoff[] = row ? parseJson(row.value) : [];
      putSessionHandoff(records, record, expectedRevision);
      this.open().prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('handoffs', ?)").run(JSON.stringify(records));
    })();
  }
  private db?: Database.Database;

  constructor(readonly path = defaultSqliteStorePath(), private readonly legacyJsonPath = defaultStorePath()) {}

  async init(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const existed = (await fileExists(this.path));
    const db = this.open();
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS prompts (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shell_commands (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        path TEXT UNIQUE NOT NULL,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_task_id_id ON events(task_id, id);
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS diffs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_diffs_task_id_created ON diffs(task_id, created_at);
      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_snapshots_task_id_created ON snapshots(task_id, created_at);
    `);
    this.ensureProjectsUpdatedAtColumn();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', '1')").run();
    if (!existed) {
      await this.importLegacyJsonIfPresent();
    }
  }

  async getSessionGraph(backendId: string): Promise<SessionGraphState> {
    const row = this.open().prepare("SELECT value FROM meta WHERE key = ?").get(`session_graph:${backendId}`) as { value: string } | undefined;
    return normalizeSessionGraph(row ? parseJson<SessionGraphState>(row.value) : emptySessionGraph());
  }

  async updateSessionGraph(backendId: string, operation: SessionGraphOperation, sessionIds: string[], revision: number): Promise<SessionGraphState> {
    return this.open().transaction(() => {
      const key = `session_graph:${backendId}`;
      const row = this.open().prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
      const graph = updateSessionGraph(row ? parseJson<SessionGraphState>(row.value) : emptySessionGraph(), operation, sessionIds, revision, { id: randomUUID(), now: new Date().toISOString() });
      this.open().prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, JSON.stringify(graph));
      return graph;
    })();
  }

  async listPrompts(): Promise<SavedPrompt[]> {
    return (this.open().prepare("SELECT json FROM prompts ORDER BY created_at, rowid").all() as JsonRow[]).map((row) => parseJson<SavedPrompt>(row.json));
  }

  async listShellCommands(): Promise<SavedShellCommand[]> {
    return (this.open().prepare("SELECT json FROM shell_commands ORDER BY created_at, rowid").all() as JsonRow[]).map((row) => parseJson<SavedShellCommand>(row.json));
  }

  async createShellCommand(input: SaveShellCommandRequest): Promise<SavedShellCommand> {
    const now = new Date().toISOString();
    const command = { ...input, id: randomUUID(), createdAt: now, updatedAt: now };
    this.open().prepare("INSERT INTO shell_commands (id, created_at, json) VALUES (?, ?, ?)").run(command.id, now, JSON.stringify(command));
    return command;
  }

  async updateShellCommand(id: string, input: Partial<SaveShellCommandRequest> & { pinned?: boolean }): Promise<SavedShellCommand | undefined> {
    return this.open().transaction(() => {
      const row = this.open().prepare("SELECT json FROM shell_commands WHERE id = ?").get(id) as JsonRow | undefined;
      if (!row) return undefined;
      const command = { ...parseJson<SavedShellCommand>(row.json), ...input, updatedAt: new Date().toISOString() };
      this.open().prepare("UPDATE shell_commands SET json = ? WHERE id = ?").run(JSON.stringify(command), id);
      return command;
    })();
  }

  async deleteShellCommand(id: string): Promise<boolean> {
    return this.open().prepare("DELETE FROM shell_commands WHERE id = ?").run(id).changes > 0;
  }

  async createPrompt(input: SavePromptRequest): Promise<SavedPrompt> {
    const now = new Date().toISOString();
    const prompt = { ...input, id: randomUUID(), createdAt: now, updatedAt: now };
    this.open().prepare("INSERT INTO prompts (id, created_at, json) VALUES (?, ?, ?)").run(prompt.id, now, JSON.stringify(prompt));
    return prompt;
  }

  async updatePrompt(id: string, input: Partial<SavePromptRequest> & { pinned?: boolean }): Promise<SavedPrompt | undefined> {
    return this.open().transaction(() => {
      const row = this.open().prepare("SELECT json FROM prompts WHERE id = ?").get(id) as JsonRow | undefined;
      if (!row) return undefined;
      const prompt = { ...parseJson<SavedPrompt>(row.json), ...input, updatedAt: new Date().toISOString() };
      this.open().prepare("UPDATE prompts SET json = ? WHERE id = ?").run(JSON.stringify(prompt), id);
      return prompt;
    })();
  }

  async deletePrompt(id: string): Promise<boolean> {
    return this.open().prepare("DELETE FROM prompts WHERE id = ?").run(id).changes > 0;
  }

  async listProjects(): Promise<Project[]> {
    const rows = this.open().prepare("SELECT json FROM projects ORDER BY updated_at DESC").all() as JsonRow[];
    return rows.map((row) => parseJson<Project>(row.json));
  }

  async listProjectPins(): Promise<string[]> {
    const rows = this.open().prepare("SELECT value FROM meta WHERE key LIKE 'project-pin:%'").all() as { value: string }[];
    return rows.map(row => row.value);
  }

  async setProjectPin(path: string, pinned: boolean): Promise<string[]> {
    const key = "project-pin:" + path;
    if (pinned) this.open().prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(key, path);
    else this.open().prepare("DELETE FROM meta WHERE key = ?").run(key);
    return this.listProjectPins();
  }

  async upsertProject(project: Project): Promise<Project> {
    this.open().prepare("INSERT OR REPLACE INTO projects (id, path, updated_at, json) VALUES (?, ?, ?, ?)").run(
      project.id,
      project.path,
      project.updatedAt,
      JSON.stringify(project),
    );
    return project;
  }

  async deleteProject(projectId: string): Promise<void> {
    this.open().prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  }

  async listTasks(): Promise<Task[]> {
    const rows = this.open().prepare("SELECT json FROM tasks ORDER BY updated_at DESC").all() as JsonRow[];
    return rows.map((row) => parseJson<Task>(row.json));
  }

  async getTask(taskId: string): Promise<Task | undefined> {
    const row = this.open().prepare("SELECT json FROM tasks WHERE id = ?").get(taskId) as JsonRow | undefined;
    return row ? parseJson<Task>(row.json) : undefined;
  }

  async upsertTask(task: Task): Promise<Task> {
    this.open().prepare("INSERT OR REPLACE INTO tasks (id, project_id, updated_at, json) VALUES (?, ?, ?, ?)").run(
      task.id,
      task.projectId,
      task.updatedAt,
      JSON.stringify(task),
    );
    return task;
  }

  async getSessionBoard(backendId: string): Promise<SessionBoardState> {
    const row = this.open().prepare("SELECT value FROM meta WHERE key = ?").get(`session_board:${backendId}`) as { value: string } | undefined;
    return row ? parseJson<SessionBoardState>(row.value) : { todo: [], doing: [], done: [] };
  }

  async moveSessionOnBoard(move: MoveSessionBoardRequest, sessions: readonly BoardSession[]): Promise<SessionBoardState> {
    return this.open().transaction(() => {
      const key = `session_board:${move.backendId}`;
      const row = this.open().prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
      const board = moveSessionOnBoard(row ? parseJson<SessionBoardState>(row.value) : { todo: [], doing: [], done: [] }, sessions, move);
      this.open().prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, JSON.stringify(board));
      return board;
    })();
  }

  async deleteTask(taskId: string): Promise<void> {
    const db = this.open();
    const remove = db.transaction(() => {
      db.prepare("DELETE FROM tasks WHERE id = ?").run(taskId);
      db.prepare("DELETE FROM events WHERE task_id = ?").run(taskId);
      db.prepare("DELETE FROM approvals WHERE task_id = ?").run(taskId);
      db.prepare("DELETE FROM diffs WHERE task_id = ?").run(taskId);
      db.prepare("DELETE FROM snapshots WHERE task_id = ?").run(taskId);
    });
    remove();
  }

  async getSessionCustomizations(backendId: string): Promise<Record<string, SessionCustomization>> {
    const row = this.open().prepare("SELECT value FROM meta WHERE key = ?").get(`session_customizations:${backendId}`) as { value: string } | undefined;
    return row ? parseJson<Record<string, SessionCustomization>>(row.value) : {};
  }

  async deleteNativeSessions(backendId: string, sessionIds: string[]): Promise<string[]> {
    const ids = new Set(sessionIds);
    return this.open().transaction(() => {
      const db = this.open();
      const tasks = (db.prepare("SELECT json FROM tasks").all() as JsonRow[]).map((row) => parseJson<Task>(row.json));
      const handoffRow = db.prepare("SELECT value FROM meta WHERE key = 'handoffs'").get() as { value: string } | undefined;
      if (handoffRow) {
        const records = parseJson<SessionHandoff[]>(handoffRow.value).filter((item) => item.backendId !== backendId || !ids.has(item.source) && !ids.has(item.target));
        db.prepare("UPDATE meta SET value = ? WHERE key = 'handoffs'").run(JSON.stringify(records));
      }
      const taskIds = tasks.filter((task) => task.backendId === backendId && ids.has(task.agentSessionId ?? task.id)).map((task) => task.id);
      for (const id of taskIds) {
        db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
        for (const table of ["events", "approvals", "diffs", "snapshots"]) db.prepare(`DELETE FROM ${table} WHERE task_id = ?`).run(id);
      }
      const boardKey = `session_board:${backendId}`;
      const boardRow = db.prepare("SELECT value FROM meta WHERE key = ?").get(boardKey) as { value: string } | undefined;
      if (boardRow) {
        const board = parseJson<SessionBoardState>(boardRow.value);
        for (const column of ["todo", "doing", "done"] as const) board[column] = board[column].filter((id) => !ids.has(id));
        db.prepare("UPDATE meta SET value = ? WHERE key = ?").run(JSON.stringify(board), boardKey);
      }
      const preferenceKey = `session_customizations:${backendId}`;
      const preferenceRow = db.prepare("SELECT value FROM meta WHERE key = ?").get(preferenceKey) as { value: string } | undefined;
      if (preferenceRow) {
        const preferences = parseJson<Record<string, SessionCustomization>>(preferenceRow.value);
        for (const id of ids) delete preferences[id];
        db.prepare("UPDATE meta SET value = ? WHERE key = ?").run(JSON.stringify(preferences), preferenceKey);
      }
      const graphKey = `session_graph:${backendId}`;
      const graphRow = db.prepare("SELECT value FROM meta WHERE key = ?").get(graphKey) as { value: string } | undefined;
      if (graphRow) db.prepare("UPDATE meta SET value = ? WHERE key = ?").run(JSON.stringify(removeGraphSessions(parseJson<SessionGraphState>(graphRow.value), ids)), graphKey);
      return taskIds;
    })();
  }

  async getLaunchDefault(backendId: string): Promise<SessionLaunch | undefined> {
    return this.readLaunchDefault(backendId);
  }

  private readLaunchDefault(backendId: string): SessionLaunch | undefined {
    const row = this.open().prepare("SELECT value FROM meta WHERE key = ?").get(`launch_default:${backendId}`) as { value: string } | undefined;
    return row ? parseJson<SessionLaunch>(row.value) : undefined;
  }

  async updateSessionCustomization(input: UpdateSessionCustomizationRequest, rememberModel = false): Promise<SessionCustomization> {
    return this.open().transaction(() => {
      if (input.launch && (input.saveDefault || rememberModel)) {
        const launch = input.saveDefault ? input.launch : { ...input.launch, network: this.readLaunchDefault(input.backendId)?.network ?? "auto" };
        this.open().prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(`launch_default:${input.backendId}`, JSON.stringify(launch));
      }
      const key = `session_customizations:${input.backendId}`;
      const row = this.open().prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
      const entries = row ? parseJson<Record<string, SessionCustomization>>(row.value) : {};
      const next = mergeSessionCustomization(entries[input.sessionId] ?? {}, input);
      if (Object.keys(next).length) entries[input.sessionId] = next;
      else delete entries[input.sessionId];
      this.open().prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, JSON.stringify(entries));
      return next;
    })();
  }

  async appendEvent(taskId: string, event: AgentEvent): Promise<void> {
    this.open().prepare("INSERT INTO events (task_id, timestamp, json) VALUES (?, ?, ?)").run(taskId, event.timestamp, JSON.stringify(event));
  }

  async listEvents(taskId: string): Promise<AgentEvent[]> {
    const rows = this.open().prepare("SELECT json FROM events WHERE task_id = ? ORDER BY id ASC").all(taskId) as JsonRow[];
    return rows.map((row) => parseJson<AgentEvent>(row.json));
  }

  async appendDiff(snapshot: DiffSnapshot): Promise<void> {
    this.open().prepare("INSERT OR REPLACE INTO diffs (id, task_id, created_at, json) VALUES (?, ?, ?, ?)").run(
      snapshot.id,
      snapshot.taskId,
      snapshot.createdAt,
      JSON.stringify(snapshot),
    );
  }

  async latestDiff(taskId: string): Promise<DiffSnapshot | undefined> {
    const row = this.open().prepare("SELECT json FROM diffs WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(taskId) as JsonRow | undefined;
    return row ? parseJson<DiffSnapshot>(row.json) : undefined;
  }

  async appendSnapshot(snapshot: SessionSnapshot): Promise<void> {
    this.open().prepare("INSERT OR REPLACE INTO snapshots (id, task_id, created_at, json) VALUES (?, ?, ?, ?)").run(
      snapshot.id,
      snapshot.taskId,
      snapshot.createdAt,
      JSON.stringify(snapshot),
    );
  }

  async getSnapshot(taskId: string, snapshotId: string): Promise<SessionSnapshot | undefined> {
    const row = this.open().prepare("SELECT json FROM snapshots WHERE task_id = ? AND id = ?").get(taskId, snapshotId) as JsonRow | undefined;
    return row ? parseJson<SessionSnapshot>(row.json) : undefined;
  }

  async listSnapshots(taskId: string): Promise<SessionSnapshot[]> {
    const rows = this.open().prepare("SELECT json FROM snapshots WHERE task_id = ? ORDER BY created_at ASC").all(taskId) as JsonRow[];
    return rows.map((row) => parseJson<SessionSnapshot>(row.json));
  }

  async updateSnapshot(snapshot: SessionSnapshot): Promise<SessionSnapshot> {
    const result = this.open().prepare("UPDATE snapshots SET json = ? WHERE task_id = ? AND id = ?").run(JSON.stringify(snapshot), snapshot.taskId, snapshot.id);
    if (result.changes === 0) {
      throw new Error("Snapshot not found.");
    }
    return snapshot;
  }

  async deleteSnapshot(taskId: string, snapshotId: string): Promise<void> {
    this.open().prepare("DELETE FROM snapshots WHERE task_id = ? AND id = ?").run(taskId, snapshotId);
  }

  async health(): Promise<LocalStoreHealth> {
    const primary = await fileStats(this.path);
    return {
      backupExists: false,
      backupPath: `${this.path}.bak`,
      exists: primary.exists,
      path: this.path,
      sizeBytes: primary.sizeBytes,
    };
  }

  private open(): Database.Database {
    this.db ??= new Database(this.path);
    return this.db;
  }

  private async importLegacyJsonIfPresent(): Promise<void> {
    try {
      const raw = await readFile(this.legacyJsonPath, "utf8");
      const { data } = parseStore(raw);
      const db = this.open();
      const importAll = db.transaction(() => {
        const projectStmt = db.prepare("INSERT OR IGNORE INTO projects (id, path, updated_at, json) VALUES (?, ?, ?, ?)");
        const taskStmt = db.prepare("INSERT OR IGNORE INTO tasks (id, project_id, updated_at, json) VALUES (?, ?, ?, ?)");
        const eventStmt = db.prepare("INSERT INTO events (task_id, timestamp, json) VALUES (?, ?, ?)");
        const approvalStmt = db.prepare("INSERT OR IGNORE INTO approvals (id, task_id, json) VALUES (?, ?, ?)");
        const diffStmt = db.prepare("INSERT OR IGNORE INTO diffs (id, task_id, created_at, json) VALUES (?, ?, ?, ?)");
        const snapshotStmt = db.prepare("INSERT OR IGNORE INTO snapshots (id, task_id, created_at, json) VALUES (?, ?, ?, ?)");
        for (const project of data.projects) {
          projectStmt.run(project.id, project.path, project.updatedAt, JSON.stringify(project));
        }
        for (const task of data.tasks) {
          taskStmt.run(task.id, task.projectId, task.updatedAt, JSON.stringify(task));
        }
        for (const [taskId, events] of Object.entries(data.events)) {
          for (const event of events) {
            eventStmt.run(taskId, event.timestamp, JSON.stringify(event));
          }
        }
        for (const approval of data.approvals) {
          approvalStmt.run(approval.id, approval.taskId, JSON.stringify(approval));
        }
        for (const diff of data.diffs) {
          diffStmt.run(diff.id, diff.taskId, diff.createdAt, JSON.stringify(diff));
        }
        for (const snapshot of data.snapshots) {
          snapshotStmt.run(snapshot.id, snapshot.taskId, snapshot.createdAt, JSON.stringify(snapshot));
        }
        for (const [backendId, board] of Object.entries(data.sessionBoards)) {
          db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(`session_board:${backendId}`, JSON.stringify(board));
        }
        for (const [backendId, entries] of Object.entries(data.sessionCustomizations)) {
          db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(`session_customizations:${backendId}`, JSON.stringify(entries));
        }
        for (const path of data.projectPins) {
          db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run("project-pin:" + path, path);
        }
        for (const [backendId, launch] of Object.entries(data.launchDefaults)) {
          db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(`launch_default:${backendId}`, JSON.stringify(launch));
        }
        for (const prompt of data.prompts) {
          db.prepare("INSERT OR IGNORE INTO prompts (id, created_at, json) VALUES (?, ?, ?)").run(prompt.id, prompt.createdAt, JSON.stringify(prompt));
        }
        for (const command of data.shellCommands) {
          db.prepare("INSERT OR IGNORE INTO shell_commands (id, created_at, json) VALUES (?, ?, ?)").run(command.id, command.createdAt, JSON.stringify(command));
        }
        for (const [backendId, graph] of Object.entries(data.sessionGraphs)) {
          db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(`session_graph:${backendId}`, JSON.stringify(graph));
        }
        db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('handoffs', ?)").run(JSON.stringify(data.handoffs));
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_imported_from', ?)").run(this.legacyJsonPath);
      });
      importAll();
    } catch {
      // No legacy JSON store to import.
    }
  }

  private ensureProjectsUpdatedAtColumn(): void {
    const columns = this.open().prepare("PRAGMA table_info(projects)").all() as TableInfoRow[];
    if (columns.some((column) => column.name === "updated_at")) {
      return;
    }
    this.open().exec("ALTER TABLE projects ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''");
    const rows = this.open().prepare("SELECT id, json FROM projects WHERE updated_at = ''").all() as ProjectRow[];
    const update = this.open().prepare("UPDATE projects SET updated_at = ? WHERE id = ?");
    for (const row of rows) {
      update.run(parseJson<Project>(row.json).updatedAt, row.id);
    }
  }
}

interface JsonRow {
  json: string;
}

interface ProjectRow extends JsonRow {
  id: string;
}

interface TableInfoRow {
  name: string;
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function fileStats(path: string): Promise<{ exists: boolean; sizeBytes?: number }> {
  try {
    const value = await stat(path);
    return {
      exists: true,
      sizeBytes: value.size,
    };
  } catch {
    return {
      exists: false,
    };
  }
}
