import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { childEnvironment, findClaudeSession, readNativeCodexThread, type WorkbenchOrchestrator, type WorkbenchStore } from "@agent-workbench/core";
import { DEFAULT_HANDOFF_INSTRUCTIONS, formatHandoff, supportsSessionHandoffs, validateHandoffFields, type HandoffBackendId, type HandoffFields, type SessionHandoff, type NativeCliSession, type MoveSessionBoardRequest, type SessionBoardState } from "@agent-workbench/protocol";
import { claudeHandoffSender, ClaudeHandoffError, ClaudeHandoffInbox } from "./claudeHandoffInbox.js";

const exec = promisify(execFile);
const plain = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").slice(0, 12000);
const failure = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });
function validate(fields: unknown, complete = true, context?: SessionHandoff): asserts fields is HandoffFields {
  try { validateHandoffFields(fields, complete, context); } catch (error) { throw failure((error as Error).message); }
}
const paths = new Map<string, { path?: string | null; at: number }>();
export async function transcriptPath(id: string, backendId: HandoffBackendId = "codex"): Promise<string | undefined> {
  if (backendId === "claude") return (await findClaudeSession(id))?.filePath;
  const key = `${process.env.CODEX_CLI_COMMAND ?? "codex"}\0${process.env.CODEX_HOME ?? ""}\0${id}`;
  let cached = paths.get(key);
  if (!cached || Date.now() - cached.at > 30000) {
    cached = { path: (await readNativeCodexThread(id)).path, at: Date.now() }; paths.set(key, cached);
    while (paths.size > 100) paths.delete(paths.keys().next().value!);
  }
  return cached.path ?? undefined;
}

// Only the selected transcript is read, with bounded I/O. API requests, tools,
// reasoning and credentials are never included in a handoff draft.
function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
}
async function transcript(id: string, backendId: HandoffBackendId = "codex"): Promise<Array<{ type: string; payload: Record<string, any>; offset: number }>> {
  const path = await transcriptPath(id, backendId);
  if (!path) return [];
  const file = await open(path, "r");
  try {
    const { size } = await file.stat(); const start = Math.max(0, size - 2 * 1024 * 1024);
    const buffer = Buffer.alloc(size - start); const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const data = buffer.subarray(0, bytesRead);
    const records: Array<{ type: string; payload: Record<string, any>; offset: number }> = [];
    let at = start ? data.indexOf(10) + 1 : 0, end: number, lastAssistant = "";
    while ((end = data.indexOf(10, at)) !== -1) {
      const offset = start + at, line = data.subarray(at, end).toString("utf8"); at = end + 1;
      if (backendId === "codex" ? !/^\{"(?:timestamp|type)":/.test(line) || !/"type"\s*:\s*"(?:event_msg|response_item)"/.test(line.slice(0, 256)) : !/"type"\s*:\s*"(?:user|assistant|system)"/.test(line.slice(0, 1024))) continue;
      try {
        const row = JSON.parse(line);
        if (backendId === "claude") {
          if (row.isSidechain) continue;
          const text = messageText(row.message?.content);
          if (row.type === "user" && text && !row.isCompactSummary && (!row.isMeta || row.origin?.kind === "peer")) {
            lastAssistant = "";
            records.push({ type: "event_msg", payload: { type: "user_message", message: text, peerFrom: row.origin?.kind === "peer" ? row.origin.from : undefined }, offset });
          } else if (row.type === "assistant" && text) {
            lastAssistant = text;
            records.push({ type: "response_item", payload: { type: "message", role: "assistant", channel: "final", content: [{ type: "output_text", text }] }, offset });
            if (["end_turn", "stop_sequence"].includes(row.message?.stop_reason)) records.push({ type: "event_msg", payload: { type: "task_complete", last_agent_message: text }, offset });
          } else if (row.type === "system" && row.subtype === "turn_duration" && lastAssistant) records.push({ type: "event_msg", payload: { type: "task_complete", last_agent_message: lastAssistant }, offset });
          continue;
        }
        if (row.type === "event_msg" && ["user_message", "task_complete", "turn_aborted"].includes(row.payload?.type)) records.push({ ...row, offset });
        if (row.type === "response_item" && row.payload?.type === "message" && row.payload.role === "assistant" && row.payload.channel === "final") records.push({ ...row, offset });
      } catch { /* An incomplete native record is retried later. */ }
    }
    return records;
  } finally { await file.close(); }
}

export class SessionHandoffs {
  private boardQueue: Promise<unknown> = Promise.resolve();
  private observing = false;
  private observerOffset = 0;
  private autoSending = new Map<string, Promise<SessionHandoff>>();
  private readonly claude: ClaudeHandoffInbox;
  constructor(private readonly store: WorkbenchStore, private readonly orchestrator: WorkbenchOrchestrator, ensureClaudeTarget?: (sessionId: string) => Promise<number>) { this.claude = new ClaudeHandoffInbox(ensureClaudeTarget); }

  async init(): Promise<void> {
    // A crash during dispatch has an unknown outcome. Never replay it silently.
    for (const item of await this.store.listHandoffs()) if (item.status === "dispatching") {
      await this.store.putHandoff({ ...item, revision: item.revision + 1, status: "uncertain", warning: "The server restarted during delivery. Check the target conversation before creating another handoff." }, item.revision);
    }
    if ((await this.store.listHandoffs()).some((item) => item.backendId === "claude" && item.status === "queued")) {
      await this.observeReplies("claude");
      for (const item of await this.store.listHandoffs()) if (item.backendId === "claude" && item.status === "queued") {
        await this.store.putHandoff({ ...item, revision: item.revision + 1, status: "uncertain", warning: "The server restarted before Claude confirmed delivery. Check the target before sending again; the message will not be replayed automatically." }, item.revision);
      }
    }
  }

  async list(backendId: string): Promise<SessionHandoff[]> {
    return (await this.store.listHandoffs()).filter((item) => item.backendId === backendId);
  }

  private async pair(source: string, target: string, backendId: HandoffBackendId = "codex") {
    if (source === target) throw failure("Choose two different sessions.");
    const graph = await this.store.getSessionGraph(backendId);
    const edge = graph.dependencies.find((item) => item.source === source && item.target === target);
    if (!edge) throw failure("The dependency was removed. Connect the sessions in Graph first.", 409);
    const { sessions } = await this.orchestrator.listNativeSessions(backendId);
    const from = sessions.find((item) => item.id === source), to = sessions.find((item) => item.id === target);
    if (!from || !to) throw failure("A session is no longer available. Refresh Graph.", 409);
    return { from, to, edge };
  }

  private async prepareFields(from: NativeCliSession, to: NativeCliSession, instructions: string): Promise<HandoffFields> {
    const rows = await transcript(from.id, from.backendId as HandoffBackendId).catch(() => []);
    const final = rows.filter((row) => row.type === "response_item").at(-1)?.payload;
    const lastComplete = rows.filter((row) => row.type === "event_msg" && row.payload.type === "task_complete").at(-1)?.payload;
    const finalText = Array.isArray(final?.content) ? final.content.filter((block: { type: string; text?: string }) => block.type === "output_text" && typeof block.text === "string").map((block: { text: string }) => block.text).join("\n") : "";
    const git = async (args: string[]) => plain((await exec("git", ["-C", from.cwd, ...args], { env: childEnvironment(), timeout: 5000, maxBuffer: 65536 })).stdout.trim());
    const [branch, changes] = await Promise.all([
      git(["branch", "--show-current"]).then((value) => value || "Detached HEAD", () => "Not available"),
      git(["status", "--short"]).then((value) => value ? `Current workspace status (not attributed to a particular session):\n${value}` : "No uncommitted changes in the current workspace.", () => "Workspace changes could not be read."),
    ]);
    const task = from.taskId ? await this.store.getTask(from.taskId) : undefined;
    return {
      instructions,
      goal: plain(from.firstUserMessage || from.displayName),
      conclusions: plain(task?.notes || lastComplete?.last_agent_message || finalText || "No saved final reply available. Add the source conclusions here."),
      workspace: `Source: ${from.cwd}\nBranch: ${branch}\nTarget: ${to.cwd}`,
      changes, tests: "Not verified by Workbench. Check the source session and add the actual test commands and results.",
      nextSteps: "Open items and follow-up from the source session have not yet been reviewed.",
    };
  }

  async create(source: string, target: string, trigger: "manual" | "done" = "manual", mode?: SessionHandoff["mode"], backendId: HandoffBackendId = "codex"): Promise<SessionHandoff> {
    const { from, to, edge } = await this.pair(source, target, backendId);
    const fields = await this.prepareFields(from, to, DEFAULT_HANDOFF_INSTRUCTIONS);
    const now = new Date().toISOString();
    const record: SessionHandoff = {
      id: randomUUID(), revision: 0, backendId, source, target, sourceName: from.displayName, targetName: to.displayName,
      mode: mode ?? (trigger === "done" && edge.handoffMode === "auto" ? "auto" : "review"), trigger,
      fields,
      status: "draft", createdAt: now, updatedAt: now,
    };
    await this.store.putHandoff(record, -1);
    return record;
  }

  auto(source: string, target: string, backendId: HandoffBackendId = "codex"): Promise<SessionHandoff> {
    const key = `${backendId}:${source}:${target}`, pending = this.autoSending.get(key);
    if (pending) return pending;
    const operation = this.sendAuto(source, target, backendId);
    this.autoSending.set(key, operation);
    return operation.finally(() => { if (this.autoSending.get(key) === operation) this.autoSending.delete(key); });
  }

  private async sendAuto(source: string, target: string, backendId: HandoffBackendId): Promise<SessionHandoff> {
    const { edge } = await this.pair(source, target, backendId);
    if (edge.handoffMode !== "auto") throw failure("Auto was disabled for this connection. Choose Auto again before sending.", 409);
    const records = (await this.store.listHandoffs()).filter((item) => item.backendId === backendId && item.source === source && item.target === target);
    if (records[0]?.status === "dispatching" || records[0]?.status === "uncertain") throw failure("A previous delivery is in progress or has an unknown outcome. Check Handoffs before sending again.", 409);
    let record = records.find((item) => item.status === "draft");
    if (!record) record = await this.create(source, target, "manual", "auto", backendId);
    if (record.mode !== "auto") {
      const next: SessionHandoff = { ...record, mode: "auto", revision: record.revision + 1, updatedAt: new Date().toISOString() };
      await this.store.putHandoff(next, record.revision); record = next;
    }
    return this.dispatch(record, record.fields);
  }

  async update(id: string, revision: number, action: "save" | "send" | "cancel" | "instructions" | "regenerate", fields?: HandoffFields, reviewedText?: string, instructions?: string): Promise<SessionHandoff> {
    const current = (await this.store.listHandoffs()).find((item) => item.id === id);
    if (!current) throw failure("Handoff not found.", 404);
    if (current.revision !== revision || current.status !== "draft") throw failure("This handoff changed. Reload before continuing.", 409);
    if (action === "cancel") {
      const next: SessionHandoff = { ...current, revision: revision + 1, status: "cancelled", updatedAt: new Date().toISOString() };
      await this.store.putHandoff(next, revision); return next;
    }
    if (action === "instructions") {
      if (typeof instructions !== "string") throw failure("Add message instructions, or use an empty string to clear them.");
      fields = { ...current.fields, instructions };
    } else if (action === "regenerate") {
      const { from, to } = await this.pair(current.source, current.target, current.backendId);
      // Rebuild from local source data only. The saved instructions remain an
      // editable message preface; they are never sent to a model to rewrite it.
      fields = await this.prepareFields(from, to, current.fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS);
    }
    validate(fields, action === "send", current);
    const next: SessionHandoff = { ...current, fields, revision: revision + 1, updatedAt: new Date().toISOString() };
    if (action !== "send") { await this.store.putHandoff(next, revision); return next; }
    if (reviewedText !== formatHandoff(fields, current)) throw failure("The reviewed text differs from the handoff sections. Review the complete message again.");
    return this.dispatch(current, fields);
  }

  private async dispatch(current: SessionHandoff, fields: HandoffFields): Promise<SessionHandoff> {
    const { to, edge } = await this.pair(current.source, current.target, current.backendId);
    if (current.mode === "auto" && edge.handoffMode !== "auto") {
      const review: SessionHandoff = { ...current, mode: "review", revision: current.revision + 1, warning: "Auto was disabled before dispatch. Review this handoff before sending." };
      await this.store.putHandoff(review, current.revision); return review;
    }
    validate(fields, true, current);
    const path = await transcriptPath(current.target, current.backendId);
    const targetOffset = path ? (await stat(path)).size : 0;
    const sending: SessionHandoff = { ...current, fields, targetOffset, sentText: formatHandoff(fields, current), status: "dispatching", revision: current.revision + 1, updatedAt: new Date().toISOString() };
    await this.store.putHandoff(sending, current.revision);
    let next: SessionHandoff;
    try {
      // Native queueing preserves the target's draft and busy turn. The text
      // is exactly what was reviewed; no instructions are appended afterward.
      if (current.backendId === "claude") {
        await this.claude.send(current.target, to.cwd, sending.sentText!, current.id);
        next = { ...sending, status: "queued", warning: "Sent to Claude's local inbox. Its inbound rules may hold or refuse the message. Open the target to review any native approval; delivery is confirmed only when observed in its transcript." };
      } else {
        const { stderr } = await exec(process.env.CODEX_CLI_COMMAND ?? "codex", ["queue", "--thread", current.target, "--message", sending.sentText!, "--resume"], { env: childEnvironment(), cwd: to.cwd, timeout: 30000, maxBuffer: 65536 });
        next = { ...sending, status: "queued", warning: stderr.trim() ? "Codex queued the message with a warning. Open the target session to check whether it resumed." : undefined };
      }
    } catch (error) {
      // A timeout may occur after native acceptance. Retrying could duplicate it.
      const uncertain = Boolean((error as { killed?: boolean }).killed);
      next = { ...sending, status: uncertain ? "uncertain" : "failed", warning: uncertain
        ? "Delivery timed out and its outcome is unknown. Check the target before creating another handoff."
        : current.backendId === "claude" ? `Claude could not queue this handoff. ${error instanceof ClaudeHandoffError ? error.message : "Check the target's native inbox and startup state."} The reviewed message is preserved.` : "Codex could not queue this handoff. Check its login, CLI version and target session. The reviewed message is preserved." };
    }
    next = { ...next, revision: sending.revision + 1, updatedAt: new Date().toISOString() };
    await this.store.putHandoff(next, sending.revision); return next;
  }

  moveBoard(input: MoveSessionBoardRequest, move: () => Promise<SessionBoardState>): Promise<SessionBoardState> {
    if (!supportsSessionHandoffs(input.backendId)) return move();
    const backendId = input.backendId;
    const operation = this.boardQueue.then(async () => {
      const before = await this.store.getSessionBoard(backendId);
      const result = await move();
      if (input.column === "done" && !before.done.includes(input.sessionId)) {
        const graph = await this.store.getSessionGraph(backendId);
        for (const edge of graph.dependencies.filter((item) => item.source === input.sessionId)) {
          const record = await this.create(edge.source, edge.target, "done", undefined, backendId).catch(() => undefined);
          if (record?.mode === "auto") await this.dispatch(record, record.fields).catch(() => undefined);
        }
      }
      return result;
    });
    this.boardQueue = operation.catch(() => undefined); return operation;
  }

  async observeReplies(onlyBackend?: HandoffBackendId): Promise<void> {
    if (this.observing) return; this.observing = true;
    try {
      const pending = (await this.store.listHandoffs()).filter((item) => ["queued", "received", "uncertain"].includes(item.status) && (!onlyBackend || item.backendId === onlyBackend));
      const start = pending.length ? this.observerOffset % pending.length : 0;
      const records = [...pending.slice(start), ...pending.slice(0, start)].slice(0, 32);
      this.observerOffset = pending.length ? (start + records.length) % pending.length : 0;
      const targets = new Map<string, Awaited<ReturnType<typeof transcript>>>();
      for (const record of records) {
        const key = `${record.backendId}:${record.target}`;
        if (!targets.has(key)) targets.set(key, await transcript(record.target, record.backendId).catch(() => []));
        let found = false, received = false, reply: string | undefined;
        for (const row of targets.get(key)!) {
          if (row.offset < (record.targetOffset ?? Number.MAX_SAFE_INTEGER)) continue;
          if (row.type !== "event_msg") continue;
          if (row.payload.type === "user_message") {
            found = record.backendId === "claude"
              ? row.payload.peerFrom === claudeHandoffSender(record.id) && (row.payload.message === record.sentText || row.payload.message.startsWith(`Another Claude session sent a message:\n${record.sentText}\n\n`))
              : row.payload.message === record.sentText;
            received ||= found;
          } else if (found && row.payload.type === "task_complete" && typeof row.payload.last_agent_message === "string") {
            reply = plain(row.payload.last_agent_message); break;
          } else if (row.payload.type === "turn_aborted") found = false;
        }
        const status = reply ? "replied" : received ? "received" : record.status;
        if (status !== record.status) await this.store.putHandoff({ ...record, revision: record.revision + 1, status, reply, warning: record.backendId === "claude" ? undefined : record.warning, updatedAt: new Date().toISOString() }, record.revision).catch(() => undefined);
      }
    } finally { this.observing = false; }
  }
}
