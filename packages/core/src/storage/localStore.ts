import { chmod, mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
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
  MoveSessionBoardRequest,
  SessionCustomization,
  UpdateSessionCustomizationRequest,
  Task,
  SavedPrompt,
  SavePromptRequest,
  SavedShellCommand,
  SaveShellCommandRequest,
  SessionGraphState,
  SessionGraphOperation,
} from "@agent-workbench/protocol";

export interface StoreData {
  handoffs: SessionHandoff[];
  projects: Project[];
  tasks: Task[];
  events: Record<string, AgentEvent[]>;
  approvals: ApprovalRequest[];
  diffs: DiffSnapshot[];
  snapshots: SessionSnapshot[];
  sessionBoards: Record<string, SessionBoardState>;
  sessionCustomizations: Record<string, Record<string, SessionCustomization>>;
  prompts: SavedPrompt[];
  shellCommands: SavedShellCommand[];
  sessionGraphs: Record<string, SessionGraphState>;
}

export interface LocalStoreHealth {
  backupExists: boolean;
  backupPath: string;
  backupSizeBytes?: number;
  exists: boolean;
  lastRecovery?: {
    at: string;
    source: "backup" | "primary_trailing_data";
  };
  path: string;
  sizeBytes?: number;
}

export interface WorkbenchStore {
  listHandoffs(): Promise<SessionHandoff[]>;
  putHandoff(record: SessionHandoff, expectedRevision: number): Promise<void>;
  readonly path: string;
  init(): Promise<void>;
  getSessionGraph(backendId: string): Promise<SessionGraphState>;
  updateSessionGraph(backendId: string, operation: SessionGraphOperation, sessionIds: string[], revision: number): Promise<SessionGraphState>;
  listPrompts(): Promise<SavedPrompt[]>;
  createPrompt(input: SavePromptRequest): Promise<SavedPrompt>;
  updatePrompt(id: string, input: Partial<SavePromptRequest> & { pinned?: boolean }): Promise<SavedPrompt | undefined>;
  deletePrompt(id: string): Promise<boolean>;
  listShellCommands(): Promise<SavedShellCommand[]>;
  createShellCommand(input: SaveShellCommandRequest): Promise<SavedShellCommand>;
  updateShellCommand(id: string, input: Partial<SaveShellCommandRequest> & { pinned?: boolean }): Promise<SavedShellCommand | undefined>;
  deleteShellCommand(id: string): Promise<boolean>;
  listProjects(): Promise<Project[]>;
  upsertProject(project: Project): Promise<Project>;
  deleteProject(projectId: string): Promise<void>;
  listTasks(): Promise<Task[]>;
  getTask(taskId: string): Promise<Task | undefined>;
  upsertTask(task: Task): Promise<Task>;
  deleteTask(taskId: string): Promise<void>;
  getSessionBoard(backendId: string): Promise<SessionBoardState>;
  moveSessionOnBoard(move: MoveSessionBoardRequest, sessions: readonly import("@agent-workbench/protocol").BoardSession[]): Promise<SessionBoardState>;
  getSessionCustomizations(backendId: string): Promise<Record<string, SessionCustomization>>;
  updateSessionCustomization(input: UpdateSessionCustomizationRequest): Promise<SessionCustomization>;
  deleteNativeSessions(backendId: string, sessionIds: string[], profile?: string): Promise<string[]>;
  appendEvent(taskId: string, event: AgentEvent): Promise<void>;
  listEvents(taskId: string): Promise<AgentEvent[]>;
  appendDiff(snapshot: DiffSnapshot): Promise<void>;
  latestDiff(taskId: string): Promise<DiffSnapshot | undefined>;
  appendSnapshot(snapshot: SessionSnapshot): Promise<void>;
  getSnapshot(taskId: string, snapshotId: string): Promise<SessionSnapshot | undefined>;
  listSnapshots(taskId: string): Promise<SessionSnapshot[]>;
  updateSnapshot(snapshot: SessionSnapshot): Promise<SessionSnapshot>;
  deleteSnapshot(taskId: string, snapshotId: string): Promise<void>;
  health(): Promise<LocalStoreHealth>;
}

function ownValue<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function setOwnValue<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, { configurable: true, enumerable: true, value, writable: true });
}

export function emptyStore(): StoreData {
  return {
    handoffs: [],
    projects: [],
    tasks: [],
    events: {},
    approvals: [],
    diffs: [],
    snapshots: [],
    sessionBoards: {},
    sessionCustomizations: {},
    prompts: [],
    shellCommands: [],
    sessionGraphs: {},
  };
}

export function defaultStorePath(): string {
  return join(homedir(), ".agent-workbench", "store.json");
}

export class LocalStore implements WorkbenchStore {
  async listHandoffs(): Promise<SessionHandoff[]> {
    await this.writeQueue;
    return (await this.read()).handoffs;
  }
  async putHandoff(record: SessionHandoff, expectedRevision: number): Promise<void> {
    await this.mutate((data) => putSessionHandoff(data.handoffs, record, expectedRevision));
  }
  private lastRecovery: LocalStoreHealth["lastRecovery"];
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(readonly path = defaultStorePath()) {}

  get backupPath(): string {
    return `${this.path}.bak`;
  }

  async init(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    try {
      const raw = await readFile(this.path, "utf8");
      parseStore(raw);
      await this.ensureBackupIfMissing();
    } catch (error) {
      if (isNotFoundError(error)) {
        await this.write(emptyStore(), { backupExisting: false });
      }
    }
  }

  async getSessionGraph(backendId: string): Promise<SessionGraphState> {
    await this.writeQueue;
    return normalizeSessionGraph(ownValue((await this.read()).sessionGraphs, backendId) ?? emptySessionGraph());
  }

  async updateSessionGraph(backendId: string, operation: SessionGraphOperation, sessionIds: string[], revision: number): Promise<SessionGraphState> {
    return this.mutate((data) => {
      const graph = updateSessionGraph(ownValue(data.sessionGraphs, backendId) ?? emptySessionGraph(), operation, sessionIds, revision, { id: randomUUID(), now: new Date().toISOString() });
      setOwnValue(data.sessionGraphs, backendId, graph);
      return graph;
    });
  }

  async listPrompts(): Promise<SavedPrompt[]> {
    await this.writeQueue;
    return (await this.read()).prompts;
  }

  async listShellCommands(): Promise<SavedShellCommand[]> {
    await this.writeQueue;
    return (await this.read()).shellCommands;
  }

  async createShellCommand(input: SaveShellCommandRequest): Promise<SavedShellCommand> {
    return this.mutate((data) => {
      const now = new Date().toISOString();
      const command = { ...input, id: randomUUID(), createdAt: now, updatedAt: now };
      data.shellCommands.push(command);
      return command;
    });
  }

  async updateShellCommand(id: string, input: Partial<SaveShellCommandRequest> & { pinned?: boolean }): Promise<SavedShellCommand | undefined> {
    return this.mutate((data) => {
      const index = data.shellCommands.findIndex((command) => command.id === id);
      if (index < 0) return undefined;
      const command = { ...data.shellCommands[index]!, ...input, updatedAt: new Date().toISOString() };
      data.shellCommands[index] = command;
      return command;
    });
  }

  async deleteShellCommand(id: string): Promise<boolean> {
    return this.mutate((data) => {
      const index = data.shellCommands.findIndex((command) => command.id === id);
      if (index < 0) return false;
      data.shellCommands.splice(index, 1);
      return true;
    });
  }

  async createPrompt(input: SavePromptRequest): Promise<SavedPrompt> {
    return this.mutate((data) => {
      const now = new Date().toISOString();
      const prompt = { ...input, id: randomUUID(), createdAt: now, updatedAt: now };
      data.prompts.push(prompt);
      return prompt;
    });
  }

  async updatePrompt(id: string, input: Partial<SavePromptRequest> & { pinned?: boolean }): Promise<SavedPrompt | undefined> {
    return this.mutate((data) => {
      const index = data.prompts.findIndex((prompt) => prompt.id === id);
      if (index < 0) return undefined;
      const prompt = { ...data.prompts[index]!, ...input, updatedAt: new Date().toISOString() };
      data.prompts[index] = prompt;
      return prompt;
    });
  }

  async deletePrompt(id: string): Promise<boolean> {
    return this.mutate((data) => {
      const before = data.prompts.length;
      data.prompts = data.prompts.filter((prompt) => prompt.id !== id);
      return data.prompts.length !== before;
    });
  }

  async listProjects(): Promise<Project[]> {
    await this.writeQueue;
    return (await this.read()).projects;
  }

  async upsertProject(project: Project): Promise<Project> {
    return this.mutate((data) => {
      const index = data.projects.findIndex((item) => item.id === project.id || item.path === project.path);
      if (index >= 0) {
        data.projects[index] = project;
      } else {
        data.projects.push(project);
      }
      return project;
    });
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.mutate((data) => {
      data.projects = data.projects.filter((project) => project.id !== projectId);
    });
  }

  async listTasks(): Promise<Task[]> {
    await this.writeQueue;
    return (await this.read()).tasks;
  }

  async getTask(taskId: string): Promise<Task | undefined> {
    await this.writeQueue;
    return (await this.read()).tasks.find((task) => task.id === taskId);
  }

  async getSessionBoard(backendId: string): Promise<SessionBoardState> {
    await this.writeQueue;
    return ownValue((await this.read()).sessionBoards, backendId) ?? { todo: [], doing: [], done: [] };
  }

  async moveSessionOnBoard(move: MoveSessionBoardRequest, sessions: readonly import("@agent-workbench/protocol").BoardSession[]): Promise<SessionBoardState> {
    return this.mutate((data) => {
      const board = moveSessionOnBoard(ownValue(data.sessionBoards, move.backendId) ?? { todo: [], doing: [], done: [] }, sessions, move);
      setOwnValue(data.sessionBoards, move.backendId, board);
      return board;
    });
  }

  async upsertTask(task: Task): Promise<Task> {
    return this.mutate((data) => {
      const index = data.tasks.findIndex((item) => item.id === task.id);
      if (index >= 0) {
        data.tasks[index] = task;
      } else {
        data.tasks.push(task);
      }
      return task;
    });
  }

  async getSessionCustomizations(backendId: string): Promise<Record<string, SessionCustomization>> {
    await this.writeQueue;
    return ownValue((await this.read()).sessionCustomizations, backendId) ?? {};
  }

  async updateSessionCustomization(input: UpdateSessionCustomizationRequest): Promise<SessionCustomization> {
    return this.mutate((data) => {
      const entries = ownValue(data.sessionCustomizations, input.backendId) ?? {};
      setOwnValue(data.sessionCustomizations, input.backendId, entries);
      const next = mergeSessionCustomization(ownValue(entries, input.sessionId) ?? {}, input);
      if (Object.keys(next).length) setOwnValue(entries, input.sessionId, next);
      else delete entries[input.sessionId];
      return next;
    });
  }

  async deleteTask(taskId: string): Promise<void> {
    await this.mutate((data) => {
      data.tasks = data.tasks.filter((task) => task.id !== taskId);
      delete data.events[taskId];
      data.diffs = data.diffs.filter((diff) => diff.taskId !== taskId);
      data.approvals = data.approvals.filter((approval) => approval.taskId !== taskId);
      data.snapshots = (data.snapshots ?? []).filter((snapshot) => snapshot.taskId !== taskId);
    });
  }

  async deleteNativeSessions(backendId: string, sessionIds: string[], profile?: string): Promise<string[]> {
    return this.mutate((data) => {
      const ids = new Set(sessionIds);
      data.handoffs = data.handoffs.filter((item) => item.backendId !== backendId || !ids.has(item.source) && !ids.has(item.target));
      const taskIds = new Set(data.tasks.filter((task) => task.backendId === backendId && ids.has(task.agentSessionId ?? task.id) &&
        (backendId !== "hermes" || task.agentSessionProfile === profile)).map((task) => task.id));
      data.tasks = data.tasks.filter((task) => !taskIds.has(task.id));
      for (const id of taskIds) delete data.events[id];
      data.diffs = data.diffs.filter((item) => !taskIds.has(item.taskId));
      data.approvals = data.approvals.filter((item) => !taskIds.has(item.taskId));
      data.snapshots = data.snapshots.filter((item) => !taskIds.has(item.taskId));
      const board = ownValue(data.sessionBoards, backendId);
      if (board) for (const column of ["todo", "doing", "done"] as const) board[column] = board[column].filter((id) => !ids.has(id));
      const preferences = ownValue(data.sessionCustomizations, backendId);
      if (preferences) for (const id of ids) delete preferences[id];
      const graph = ownValue(data.sessionGraphs, backendId);
      if (graph) setOwnValue(data.sessionGraphs, backendId, removeGraphSessions(graph, ids));
      return [...taskIds];
    });
  }

  async appendEvent(taskId: string, event: AgentEvent): Promise<void> {
    await this.mutate((data) => {
      const events = ownValue(data.events, taskId) ?? [];
      events.push(event);
      setOwnValue(data.events, taskId, events);
    });
  }

  async listEvents(taskId: string): Promise<AgentEvent[]> {
    await this.writeQueue;
    return ownValue((await this.read()).events, taskId) ?? [];
  }

  async appendDiff(snapshot: DiffSnapshot): Promise<void> {
    await this.mutate((data) => {
      data.diffs.push(snapshot);
    });
  }

  async latestDiff(taskId: string): Promise<DiffSnapshot | undefined> {
    await this.writeQueue;
    const data = await this.read();
    return data.diffs.filter((snapshot) => snapshot.taskId === taskId).at(-1);
  }

  async appendSnapshot(snapshot: SessionSnapshot): Promise<void> {
    await this.mutate((data) => {
      data.snapshots ??= [];
      data.snapshots.push(snapshot);
    });
  }

  async getSnapshot(taskId: string, snapshotId: string): Promise<SessionSnapshot | undefined> {
    await this.writeQueue;
    const data = await this.read();
    return (data.snapshots ?? []).find((snapshot) => snapshot.taskId === taskId && snapshot.id === snapshotId);
  }

  async listSnapshots(taskId: string): Promise<SessionSnapshot[]> {
    await this.writeQueue;
    const data = await this.read();
    return (data.snapshots ?? []).filter((snapshot) => snapshot.taskId === taskId);
  }

  async updateSnapshot(snapshot: SessionSnapshot): Promise<SessionSnapshot> {
    await this.mutate((data) => {
      data.snapshots ??= [];
      const index = data.snapshots.findIndex((item) => item.taskId === snapshot.taskId && item.id === snapshot.id);
      if (index < 0) {
        throw new Error("Snapshot not found.");
      }
      data.snapshots[index] = snapshot;
    });
    return snapshot;
  }

  async deleteSnapshot(taskId: string, snapshotId: string): Promise<void> {
    await this.mutate((data) => {
      data.snapshots ??= [];
      data.snapshots = data.snapshots.filter((snapshot) => snapshot.taskId !== taskId || snapshot.id !== snapshotId);
    });
  }

  async health(): Promise<LocalStoreHealth> {
    await this.writeQueue;
    const [primary, backup] = await Promise.all([
      fileStats(this.path),
      fileStats(this.backupPath),
    ]);
    return {
      backupExists: backup.exists,
      backupPath: this.backupPath,
      backupSizeBytes: backup.sizeBytes,
      exists: primary.exists,
      lastRecovery: this.lastRecovery,
      path: this.path,
      sizeBytes: primary.sizeBytes,
    };
  }

  private async read(): Promise<StoreData> {
    const result = await this.readOnly();
    if (result.needsRepair) {
      return this.enqueue(async () => (await this.readAndRepair()).data);
    }
    return result.data;
  }

  private async readOnly(): Promise<{ data: StoreData; needsRepair: boolean }> {
    await this.initIfNeeded();
    const raw = await readFile(this.path, "utf8");
    try {
      const parsed = parseStore(raw);
      return { data: parsed.data, needsRepair: parsed.recovered };
    } catch (error) {
      const backup = await this.readBackup();
      if (backup) {
        return { data: backup, needsRepair: true };
      }
      throw error;
    }
  }

  private async readAndRepair(): Promise<{ data: StoreData }> {
    await this.initIfNeeded();
    const raw = await readFile(this.path, "utf8");
    try {
      const parsed = parseStore(raw);
      if (parsed.recovered) {
        this.lastRecovery = { at: new Date().toISOString(), source: "primary_trailing_data" };
        await this.write(parsed.data, { backupExisting: false });
      }
      return { data: parsed.data };
    } catch (error) {
      const backup = await this.readBackup();
      if (backup) {
        this.lastRecovery = { at: new Date().toISOString(), source: "backup" };
        await this.write(backup, { backupExisting: false });
        return { data: backup };
      }
      throw error;
    }
  }

  private async atomicWritePrivate(targetPath: string, content: string): Promise<void> {
    await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
    const tempPath = `${targetPath}.${randomUUID()}.tmp`;
    try {
      const handle = await open(tempPath, "wx", 0o600);
      try {
        await handle.writeFile(content, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await chmod(tempPath, 0o600).catch(() => undefined);
      await rename(tempPath, targetPath);
    } finally {
      await unlink(tempPath).catch(() => undefined);
    }
  }

  private async write(data: StoreData, options: { backupExisting?: boolean } = {}): Promise<void> {
    if (options.backupExisting !== false) {
      const existing = await readFile(this.path, "utf8").catch(() => undefined);
      if (existing !== undefined) {
        await this.atomicWritePrivate(this.backupPath, existing).catch(() => undefined);
      }
    }
    await this.atomicWritePrivate(this.path, `${JSON.stringify(normalizeStore(data), null, 2)}\n`);
  }

  private async readBackup(): Promise<StoreData | undefined> {
    try {
      const raw = await readFile(this.backupPath, "utf8");
      return parseStore(raw).data;
    } catch {
      return undefined;
    }
  }

  private async ensureBackupIfMissing(): Promise<void> {
    const backup = await fileStats(this.backupPath);
    if (backup.exists) {
      return;
    }
    const existing = await readFile(this.path, "utf8").catch(() => undefined);
    if (existing !== undefined) {
      await this.atomicWritePrivate(this.backupPath, existing).catch(() => undefined);
    }
  }

  private async initIfNeeded(): Promise<void> {
    try {
      await readFile(this.path, "utf8");
    } catch {
      await this.init();
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.writeQueue.then(task);
    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async mutate<T>(mutator: (data: StoreData) => T | Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const { data } = await this.readAndRepair();
      const result = await mutator(data);
      await this.write(data);
      return result;
    });
  }
}

function isNotFoundError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

export function parseStore(raw: string): { data: StoreData; recovered: boolean } {
  try {
    const data = normalizeStore(JSON.parse(raw) as Partial<StoreData>);
    return {
      data,
      recovered: false,
    };
  } catch (error) {
    const end = firstJsonObjectEnd(raw);
    if (end > 0) {
      const data = normalizeStore(JSON.parse(raw.slice(0, end)) as Partial<StoreData>);
      return {
        data,
        recovered: true,
      };
    }
    throw error;
  }
}

export function normalizeStore(data: Partial<StoreData>): StoreData {
  return {
    handoffs: Array.isArray(data.handoffs) ? data.handoffs : [],
    approvals: Array.isArray(data.approvals) ? data.approvals : [],
    diffs: Array.isArray(data.diffs) ? data.diffs : [],
    events: data.events && typeof data.events === "object" && !Array.isArray(data.events) ? data.events : {},
    projects: Array.isArray(data.projects) ? data.projects : [],
    snapshots: Array.isArray(data.snapshots) ? data.snapshots : [],
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
    sessionBoards: data.sessionBoards && typeof data.sessionBoards === "object" && !Array.isArray(data.sessionBoards) ? data.sessionBoards : {},
    sessionCustomizations: data.sessionCustomizations && typeof data.sessionCustomizations === "object" && !Array.isArray(data.sessionCustomizations) ? data.sessionCustomizations : {},
    prompts: Array.isArray(data.prompts) ? data.prompts : [],
    shellCommands: Array.isArray(data.shellCommands) ? data.shellCommands : [],
    sessionGraphs: data.sessionGraphs && typeof data.sessionGraphs === "object" && !Array.isArray(data.sessionGraphs) ? data.sessionGraphs : {},
  };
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

function firstJsonObjectEnd(raw: string): number {
  let depth = 0;
  let escaped = false;
  let inString = false;
  let started = false;

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === "\"") {
        inString = false;
      }
      continue;
    }

    if (char === "\"") {
      inString = true;
      continue;
    }
    if (char === "{") {
      depth += 1;
      started = true;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (started && depth === 0) {
        return index + 1;
      }
    }
  }

  return -1;
}
