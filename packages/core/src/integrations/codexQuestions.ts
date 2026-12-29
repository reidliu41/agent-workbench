import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import type { AnswerLineWindow, SessionQuestion } from "@agent-workbench/protocol";
import { answerMatchScore, answerSourceKey, cleanQuestionText, INLINE_ANSWER_LINES } from "@agent-workbench/protocol";
import { readNativeCodexThread } from "./codexRpc.js";

interface QuestionIndex {
  path: string;
  inode: number;
  offset: number;
  questions: SessionQuestion[];
  legacy: SessionQuestion[];
  pendingReply?: SessionQuestion;
  questionEvent?: "user_message" | "item_completed";
  checkedAt: number;
  turnStarts: number[];
}

const indexes = new Map<string, QuestionIndex>();
const pending = new Map<string, Promise<SessionQuestion[]>>();
interface ReplyRecord { offset: number; bytes: number; lines: number }
interface ReplyIndex { keys: number[]; positions?: Map<number, number> }
const replies = new WeakMap<SessionQuestion, ReplyRecord>();
// Only populated when numbers are requested. A record is tied to its original
// question object, so a rewritten file cannot reuse the old numeric keys.
const cachedKeys = new Map<ReplyRecord, ReplyIndex>();
const maxNumberedLines = 30_000;
const cacheBudget = 160_000;
let cachedLines = 0;

async function readKeys(file: Awaited<ReturnType<typeof open>>, record: ReplyRecord) {
  const cached = cachedKeys.get(record);
  if (cached) return cached;
  const buffer = Buffer.alloc(record.bytes);
  for (let pos = 0; pos < buffer.length;) {
    const { bytesRead } = await file.read(buffer, pos, Math.min(512 * 1024, buffer.length - pos), record.offset + pos);
    if (!bytesRead) return;
    pos += bytesRead;
  }
  const row = JSON.parse(buffer.toString("utf8"));
  const text = row.payload?.last_agent_message;
  if (row.type !== "event_msg" || row.payload?.type !== "task_complete" || typeof text !== "string") return;
  const keys: number[] = [];
  const positions = record.lines > INLINE_ANSWER_LINES ? new Map<number, number>() : undefined;
  // Walk the string without allocating an array of every source line. Yield
  // between batches so a large reply doesn't monopolize the gateway.
  let batchStart = 0;
  for (let start = 0, i = 0; ; i++) {
    const end = text.indexOf("\n", start);
    const key = answerSourceKey(text.slice(start, end < 0 ? text.length : end));
    if (i < maxNumberedLines) {
      keys.push(key);
      if (positions && key > 0) positions.set(key, positions.has(key) ? -1 : i);
    } else if (positions?.has(key)) {
      // Later copies cannot anchor a line in the numbered prefix.
      positions.set(key, -1);
    }
    if (end < 0) break;
    start = end + 1;
    if (start - batchStart >= 128 * 1024 || (i + 1) % 4096 === 0) {
      batchStart = start;
      await setImmediate();
    }
  }
  const index = { keys, positions };
  if (!cachedKeys.has(record)) {
    cachedKeys.set(record, index);
    cachedLines += keys.length;
    while (cachedLines > cacheBudget || cachedKeys.size > 1024) {
      const oldest = cachedKeys.keys().next().value!;
      cachedLines -= cachedKeys.get(oldest)!.keys.length;
      cachedKeys.delete(oldest);
    }
  }
  return index;
}

function uniquePosition({ keys, positions }: ReplyIndex, key: number) {
  if (positions) return positions.get(key);
  const i = keys.indexOf(key);
  return i >= 0 && keys.indexOf(key, i + 1) === -1 ? i : -1;
}

function answerWindow({ keys, positions }: ReplyIndex, samples?: number[]): number[] | AnswerLineWindow | undefined {
  if (!positions) return keys;
  const length = 2048;
  const center = samples ? samples.map(key => positions.get(key) ?? -1).find(i => i >= 0) : 0;
  if (center === undefined) return;
  const offset = Math.max(0, Math.min(center - length / 2, keys.length - length));
  const page = keys.slice(offset, offset + length);
  // A line that occurs once here may be repeated elsewhere in this answer.
  // It can follow a known anchor but must never be an anchor by itself.
  const repeated = [...new Set(page.filter(key => positions.get(key) === -1))];
  return { offset, total: keys.length, keys: page, repeated };
}

// Offsets come exclusively from the selected thread's incremental index. A
// browser can request a question ID, never a file path or an arbitrary range.
export async function codexAnswerLines(threadId: string, ids: string[], samples?: number[]) {
  const questions = await listNativeCodexQuestions(threadId);
  const index = indexes.get(threadId);
  const result: Record<string, number[] | AnswerLineWindow> = {};
  if (!index || (!ids.length && !samples)) return result;
  const file = await open(index.path, "r");
  try {
    const info = await file.stat();
    if (info.ino !== index.inode || info.size < index.offset) return result;
    let best = 0, winner: SessionQuestion | undefined;
    let winnerKeys: ReplyIndex | undefined;
    for (const question of questions) {
      if (ids.length && !ids.includes(question.id)) continue;
      const record = replies.get(question);
      if (!record) continue;
      const keys = await readKeys(file, record);
      if (!keys) continue;
      if (ids.length) {
        const page = answerWindow(keys, samples);
        if (page) result[question.id] = page;
        continue;
      }
      if (!samples) continue;
      const score = answerMatchScore(samples, key => uniquePosition(keys, key));
      if (score > best) {
        best = score;
        winner = question;
        winnerKeys = keys;
      } else if (score === best) winner = undefined;
    }
    if (winner && winnerKeys) {
      const page = answerWindow(winnerKeys, samples);
      if (page) result[winner.id] = page;
    }
  } finally { await file.close(); }
  return result;
}

// Read only the selected native session, then only newly appended bytes. Tool
// outputs are never sent to the browser or retained in this question index.
export function listNativeCodexQuestions(threadId: string): Promise<SessionQuestion[]> {
  const existing = pending.get(threadId);
  if (existing) return existing;
  const operation = readQuestions(threadId).finally(() => pending.delete(threadId));
  pending.set(threadId, operation);
  return operation;
}

async function readQuestions(threadId: string): Promise<SessionQuestion[]> {
  let index = indexes.get(threadId);
  if (!index || Date.now() - index.checkedAt > 30_000) {
    const thread = await readNativeCodexThread(threadId);
    if (!thread.path) return [];
    if (index?.path !== thread.path) index = undefined;
    if (!index) index = { path: thread.path, inode: 0, offset: 0, questions: [], legacy: [], checkedAt: 0, turnStarts: [] };
    index.checkedAt = Date.now();
  }
  const info = await stat(index.path);
  if (info.ino !== index.inode || info.size < index.offset) {
    index.inode = info.ino;
    index.offset = 0;
    index.questions = [];
    index.legacy = [];
    index.pendingReply = undefined;
    index.turnStarts = [];
  }
  if (info.size > index.offset) {
    const fragments: Buffer[] = [];
    const input = createReadStream(index.path, { start: index.offset, end: info.size - 1 });
    for await (const chunk of input) {
      const data = chunk as Buffer;
      let start = 0;
      let end: number;
      while ((end = data.indexOf(10, start)) !== -1) {
        const part = data.subarray(start, end);
        const line = fragments.length ? Buffer.concat([...fragments, part]) : part;
        fragments.length = 0;
        appendQuestion(index, threadId, line.toString("utf8"), index.offset, line.length);
        index.offset += line.length + 1;
        start = end + 1;
      }
      // Do not consume an incomplete JSON record, including split UTF-8 text.
      // The next request reads it again once Codex has finished writing it.
      if (start < data.length) fragments.push(data.subarray(start));
    }
  }
  indexes.delete(threadId);
  indexes.set(threadId, index);
  while (indexes.size > 20) indexes.delete(indexes.keys().next().value!);
  return index.questions.length ? [...index.questions] : [...index.legacy];
}

function appendQuestion(index: QuestionIndex, threadId: string, line: string, offset: number, bytes: number): void {
  if (!/"(?:user_message|UserMessage|thread_rolled_back|task_started|turn_started|task_complete)"|"role"\s*:\s*"user"/.test(line)) return;
  let record: { type?: string; role?: string; content?: unknown; timestamp?: string; payload?: Record<string, unknown> };
  try { record = JSON.parse(line); } catch { return; }
  const payload = record.payload;
  if (record.type === "event_msg" && payload) {
    if (payload.type === "task_started" || payload.type === "turn_started") {
      index.pendingReply = undefined;
      index.turnStarts.push(index.questions.length);
    } else if (payload.type === "task_complete") {
      // Retain dimensions and the record location, never the answer itself.
      const question = index.pendingReply;
      index.pendingReply = undefined;
      if (question && typeof payload.last_agent_message === "string") {
        let lines = 1, cells = 0;
        const text = payload.last_agent_message;
        for (let i = 0; i < text.length; i++) {
          const code = text.charCodeAt(i);
          if (code === 10) lines++;
          else cells += code >= 0x2e80 && code <= 0x9fff ? 2 : 1;
        }
        question.replySize = { lines, cells };
        replies.set(question, { offset, bytes, lines });
      }
    } else if (payload.type === "thread_rolled_back" && typeof payload.num_turns === "number") {
      index.pendingReply = undefined;
      const count = Math.max(0, Math.floor(payload.num_turns));
      const boundary = index.turnStarts[Math.max(0, index.turnStarts.length - count)];
      if (count && boundary !== undefined) {
        index.questions.splice(boundary);
        index.turnStarts.splice(Math.max(0, index.turnStarts.length - count));
      }
    } else if (payload.type === "user_message" || payload.type === "item_completed") {
      // Newer Codex versions emit UserMessage items instead of user_message.
      // A response_item with role=user can also be an internal notification.
      const item = payload.item as { type?: string; content?: unknown } | undefined;
      if (payload.type === "item_completed" && item?.type !== "UserMessage") return;
      const parts = Array.isArray(item?.content) ? item.content : [];
      const raw = typeof payload.message === "string" ? payload.message :
        parts.filter(part => typeof part?.text === "string").map(part => part.text).join("\n");
      const text = cleanQuestionText(raw);
      if (raw.trim() || parts.some(part => /^(?:local_?)?image$/i.test(part?.type)) ||
          Array.isArray(payload.images) && payload.images.length || Array.isArray(payload.local_images) && payload.local_images.length) {
        const label = text || "[Image]";
        // Some versions emit both event formats for the same turn.
        if (index.pendingReply === index.questions.at(-1) && index.pendingReply?.text === label && index.questionEvent !== payload.type) return;
        index.questions.push({ id: `${threadId}:${offset}`, text: label, createdAt: record.timestamp });
        index.questionEvent = payload.type;
        index.pendingReply = index.questions.at(-1);
      }
    }
    return;
  }
  const message = record.type === "response_item" ? payload : record.type === "message" ? record : undefined;
  if (message?.role !== "user") return;
  const content = message.content;
  const text = typeof content === "string" ? content : Array.isArray(content) ? content
    .filter((item): item is { text: string } => typeof item?.text === "string")
    .map((item) => item.text).join("\n") : "";
  if (!text.trim() || /^(?:# AGENTS\.md instructions|<environment_context>|<permissions instructions>|<turn_aborted>|<subagent_notification\b)/.test(text.trim())) return;
  index.legacy.push({ id: `${threadId}:${offset}`, text: cleanQuestionText(text) || "[Image]", createdAt: record.timestamp });
  if (!index.questions.length) index.pendingReply = index.legacy.at(-1);
}
