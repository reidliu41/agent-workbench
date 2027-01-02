import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { createHash } from "node:crypto";
import { readNativeCodexThread } from "./codexRpc.js";
import { findClaudeSession } from "./claudeSessions.js";
import { openCodeDocument, openCodeSessionWorking } from "./opencodeSessions.js";
import { docBytes } from "../storage/documents.js";

export interface DocumentReply { text: string; key: string; at: number }

// Most final messages fit in one 64 KiB read even on multi-GB transcripts.
async function* tail(file: FileHandle, size: number) {
  const limit = Math.max(0, size - docBytes * 2);
  let block = 64 * 1024, suffix: Buffer | undefined;
  while (size > limit) {
    const bytes = Math.min(size - limit, block);
    size -= bytes;
    const chunk = Buffer.allocUnsafe(bytes);
    if ((await file.read(chunk, 0, bytes, size)).bytesRead !== bytes) return;
    const data: Buffer = suffix?.length ? Buffer.concat([chunk, suffix]) : chunk;
    let end = data.length;
    while (end > 0) {
      const start = data.lastIndexOf(10, end - 1) + 1;
      if (!start && size) break;
      if (end > start) yield data.subarray(start, end);
      end = start - 1;
    }
    suffix = data.subarray(0, Math.max(0, end));
    block *= 2;
  }
}

// Inspect only the tail of the requested conversation, newest first. Import
// complete assistant text, never terminal screen cells, tool calls or reasoning.
export async function documentReply(backend: string, session: string, knownPath?: string, until?: number): Promise<DocumentReply | undefined> {
  for await (const reply of documentReplies(backend, session, knownPath, until)) return reply;
}

export async function* documentReplies(backend: string, session: string, knownPath?: string, until?: number): AsyncGenerator<DocumentReply> {
  if (backend === "opencode") {
    const reply = openCodeDocument(session, openCodeSessionWorking(session), until);
    if (reply) yield reply;
    return;
  }
  if (backend !== "claude" && backend !== "codex") return;
  const path = knownPath ?? (backend === "codex" ? (await readNativeCodexThread(session)).path : (await findClaudeSession(session))?.filePath);
  if (!path) return;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) return;
    let completed = false, emitted = false;
    for await (const line of tail(file, info.size)) {
      if (!line.includes('"assistant"') && !line.includes('"task_complete"') &&
          !line.includes('"turn_duration"') && !line.includes('"thread_rolled_back"') && !line.includes('"user"')) continue;
      let row;
      try { row = JSON.parse(line.toString()); } catch { continue; }
      if (!row || row.isSidechain || row.isMeta) continue;
      const at = Date.parse(row.timestamp);
      if (until !== undefined && at > until) continue;
      const answer = (text: unknown): DocumentReply | undefined => typeof text === "string" && text.trim()
        ? { text, at, key: createHash("sha256").update(line).digest("hex") } : undefined;
      const claude = backend === "claude";
      if (claude && row.type === "system" && row.subtype === "turn_duration") completed = true;
      if (claude ? row.type === "user" : row.payload?.role === "user") completed = emitted = false;
      if (!claude && row.type === "event_msg") {
        if (row.payload?.type === "thread_rolled_back") return;
        if (row.payload?.type === "task_complete") {
          const reply = answer(row.payload.last_agent_message);
          if (reply) {
            emitted = true;
            yield reply;
          }
          completed = true;
        }
      }
      // The completion event and the final message can contain the same answer.
      if (emitted || (claude ? row.type !== "assistant" : row.type !== "response_item" || row.payload?.type !== "message")) continue;
      const m = claude ? row.message : row.payload;
      if (m?.role !== "assistant" || m.phase === "commentary" || (m.channel && m.channel !== "final") || m.stop_reason === "tool_use") continue;
      if (claude ? !(completed || m.stop_reason === "end_turn" || m.stop_reason === "stop_sequence")
        : !(completed || m.channel === "final" || m.phase === "final_answer")) continue;
      let reply = answer(m.content);
      if (Array.isArray(m.content)) {
        const parts = m.content.filter((p: { type?: string; text?: string }) =>
          p?.type === (claude ? "text" : "output_text") && typeof p.text === "string");
        if (parts.length) reply = answer(parts.map((p: { text: string }) => p.text).join("\n"));
      }
      if (reply) {
        emitted = true;
        yield reply;
      }
    }
  } finally { await file.close(); }
}
