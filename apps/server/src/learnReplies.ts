import { open } from "node:fs/promises";
import { openCodeAssistantText } from "@agent-workbench/core";
import { transcriptPath } from "./sessionHandoffs.js";

// A model may quote a previous lesson. Only return an assistant answer with
// the current request's random marker, never the prompt, tools or reasoning.
export function lessonReply(text: unknown, id: string): string | undefined {
  if (typeof text !== "string" || text.length > 65536 || !text.includes(id)) return;
  if (new RegExp('"id"\\s*:\\s*"' + id + '"').test(text)) return text;
}

export function assistantReply(line: string, backend: string, id: string) {
  if (!line.includes(id)) return;
  try {
    const row = JSON.parse(line);
    if (row.isSidechain) return;
    if (backend === "codex" && row.type === "event_msg" && row.payload?.type === "task_complete")
      return lessonReply(row.payload.last_agent_message, id);
    const claude = backend === "claude";
    if (claude ? row.type !== "assistant" : row.type !== "response_item" || row.payload?.type !== "message") return;
    const msg = claude ? row.message : row.payload;
    if (msg?.role !== "assistant" || msg.phase === "commentary" || (msg.channel && msg.channel !== "final")) return;
    const content = Array.isArray(msg.content) ? msg.content
      .filter((p: { type?: string }) => p?.type === (claude ? "text" : "output_text"))
      .map((p: { text: string }) => p.text).join("\n") : msg.content;
    return lessonReply(content, id);
  } catch { return; }
}

export async function readLessonReply(backend: string, session: string, id: string, known?: string) {
  if (backend === "opencode") {
    for (const text of openCodeAssistantText(session)) if (lessonReply(text, id)) return { text };
    return {};
  }
  if (backend !== "codex" && backend !== "claude") return {};
  const path = await transcriptPath(session, backend);
  if (!path) return {};
  const file = await open(path, "r");
  try {
    const { ino, size, mtimeMs } = await file.stat();
    const version = [ino, size, mtimeMs].join("-");
    if (version === known) return { version };
    // Only look at the tail when the selected log actually changed.
    const buffer = Buffer.alloc(Math.min(size, 384 * 1024));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
    const data = buffer.subarray(0, bytesRead);
    if (data.includes(id)) {
      for (const line of data.toString("utf8").split("\n").reverse()) {
        const text = assistantReply(line, backend, id);
        if (text) return { text };
      }
    }
    return { version };
  } finally { await file.close(); }
}
