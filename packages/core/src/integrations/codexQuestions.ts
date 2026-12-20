import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { SessionQuestion } from "@agent-workbench/protocol";
import { cleanQuestionText } from "@agent-workbench/protocol";
import { readNativeCodexThread } from "./codexRpc.js";

interface QuestionIndex {
  path: string;
  inode: number;
  offset: number;
  questions: SessionQuestion[];
  legacy: SessionQuestion[];
  pendingReply?: SessionQuestion;
  checkedAt: number;
  turnStarts: number[];
}

const indexes = new Map<string, QuestionIndex>();
const pending = new Map<string, Promise<SessionQuestion[]>>();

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
    let tail = Buffer.alloc(0);
    const input = createReadStream(index.path, { start: index.offset, end: info.size - 1 });
    for await (const chunk of input) {
      const data: Buffer = tail.length ? Buffer.concat([tail, chunk as Buffer]) : chunk as Buffer;
      let start = 0;
      let end: number;
      while ((end = data.indexOf(10, start)) !== -1) {
        appendQuestion(index, threadId, data.subarray(start, end).toString("utf8"), index.offset);
        index.offset += end - start + 1;
        start = end + 1;
      }
      // Do not consume an incomplete JSON record, including split UTF-8 text.
      // The next request reads it again once Codex has finished writing it.
      tail = Buffer.from(data.subarray(start));
    }
  }
  indexes.delete(threadId);
  indexes.set(threadId, index);
  while (indexes.size > 20) indexes.delete(indexes.keys().next().value!);
  return index.questions.length ? [...index.questions] : [...index.legacy];
}

function appendQuestion(index: QuestionIndex, threadId: string, line: string, offset: number): void {
  if (!/"(?:user_message|thread_rolled_back|task_started|turn_started|task_complete)"|"role"\s*:\s*"user"/.test(line)) return;
  let record: { type?: string; role?: string; content?: unknown; timestamp?: string; payload?: Record<string, unknown> };
  try { record = JSON.parse(line); } catch { return; }
  const payload = record.payload;
  if (record.type === "event_msg" && payload) {
    if (payload.type === "task_started" || payload.type === "turn_started") {
      index.pendingReply = undefined;
      index.turnStarts.push(index.questions.length);
    } else if (payload.type === "task_complete") {
      // Fullscreen Codex exposes no scroll range. Keep only two counters in
      // the incremental index, never the reply, tool output or rendered rows.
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
      }
    } else if (payload.type === "thread_rolled_back" && typeof payload.num_turns === "number") {
      index.pendingReply = undefined;
      const count = Math.max(0, Math.floor(payload.num_turns));
      const boundary = index.turnStarts[Math.max(0, index.turnStarts.length - count)];
      if (count && boundary !== undefined) {
        index.questions.splice(boundary);
        index.turnStarts.splice(Math.max(0, index.turnStarts.length - count));
      }
    } else if (payload.type === "user_message") {
      const raw = typeof payload.message === "string" ? payload.message : "";
      const text = cleanQuestionText(raw);
      if (raw.trim() || Array.isArray(payload.images) && payload.images.length || Array.isArray(payload.local_images) && payload.local_images.length) {
        index.questions.push({ id: `${threadId}:${offset}`, text: text || "[Image]", createdAt: record.timestamp });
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
  if (!text.trim() || /^(?:# AGENTS\.md instructions|<environment_context>|<permissions instructions>|<turn_aborted>)/.test(text.trim())) return;
  index.legacy.push({ id: `${threadId}:${offset}`, text: cleanQuestionText(text) || "[Image]", createdAt: record.timestamp });
  if (!index.questions.length) index.pendingReply = index.legacy.at(-1);
}
