import type { SessionQuestion, SessionQuestionListResponse } from "@agent-workbench/protocol";
import { cleanQuestionText } from "@agent-workbench/protocol";
import type { IBuffer } from "@xterm/xterm";
import { apiFetch } from "./auth";

interface PromptBlock {
  line: number;
  text: string;
  shaded: boolean;
}

export interface TerminalQuestionEntry extends SessionQuestion {
  available: boolean;
}

export async function readSessionQuestions(
  taskId: string,
  token: string,
  signal: AbortSignal,
): Promise<SessionQuestion[]> {
  const response = await apiFetch(
    `/api/sessions/${encodeURIComponent(taskId)}/questions`,
    { signal, cache: "no-store" },
    token,
  );
  if (!response.ok) throw new Error("Could not load questions. Please try again.");
  return ((await response.json()) as SessionQuestionListResponse).questions;
}

export function normalizeQuestion(text: string): string {
  return cleanQuestionText(text).normalize("NFKC").replace(/\s+/gu, "");
}

// Codex renders committed user messages as shaded blocks prefixed with ›.
// Match against saved questions, not keystrokes, and exclude the live composer.
export function locateTerminalQuestions(
  buffer: IBuffer,
  questions: SessionQuestion[],
  options: { endLine?: number; cursorLine?: number; preferShaded?: boolean } = {},
): Map<string, number> {
  const blocks: PromptBlock[] = [];
  const cursor = options.cursorLine ?? buffer.baseY + buffer.cursorY;
  const endLine = Math.min(buffer.length, options.endLine ?? buffer.length);
  for (let row = 0; row < endLine; row++) {
    const line = buffer.getLine(row);
    if (line?.isWrapped || !/^\s*[›❯>]/u.test(line?.translateToString(false, 0, 4) ?? "")) continue;
    const text = line?.translateToString(true) ?? "";
    const prefix = /^\s*[›❯>]\s?(.*)$/u.exec(text);
    if (!prefix) continue;
    const firstCell = line?.getCell(0);
    const background =
      firstCell && !firstCell.isBgDefault()
        ? `${firstCell.getBgColorMode()}:${firstCell.getBgColor()}`
        : undefined;
    let content = prefix[1] ?? "";
    let end = row + 1;
    for (; end < endLine; end++) {
      const continuation = buffer.getLine(end);
      const next = continuation?.translateToString(true) ?? "";
      const cell = continuation?.getCell(0);
      const sameBackground =
        background &&
        cell &&
        !cell.isBgDefault() &&
        `${cell.getBgColorMode()}:${cell.getBgColor()}` === background;
      if (/^\s*[›❯>]\s/u.test(next) && !continuation?.isWrapped) break;
      if (
        background
          ? !sameBackground
          : !continuation?.isWrapped && (!next.trim() || !/^\s{2}/u.test(next))
      )
        break;
      content += `\n${next.trimStart()}`;
      if (content.length > 32_000) break;
    }
    // The current draft can look exactly like an earlier submitted question.
    if (row <= cursor && cursor < end) continue;
    const normalized = normalizeQuestion(content);
    if (normalized) blocks.push({ line: row, text: normalized, shaded: Boolean(background) });
  }
  const hasShadedPrompts = options.preferShaded !== false && blocks.some((block) => block.shaded);
  const result = new Map<string, number>();
  let before = blocks.length;
  for (let questionIndex = questions.length - 1; questionIndex >= 0; questionIndex--) {
    const question = questions[questionIndex];
    if (!question) continue;
    const text = normalizeQuestion(question.text);
    if (!text) continue;
    let best = -1;
    let bestScore = 0;
    for (let blockIndex = before - 1; blockIndex >= 0; blockIndex--) {
      const block = blocks[blockIndex];
      if (!block || (hasShadedPrompts && !block.shaded)) continue;
      let common = 0;
      const limit = Math.min(text.length, block.text.length, 512);
      while (common < limit && text[common] === block.text[common]) common++;
      const exact = text === block.text;
      const score = exact ? 10_000 + common : common >= 12 && common === limit ? common : 0;
      if (score > bestScore) {
        best = blockIndex;
        bestScore = score;
      }
    }
    const matched = best !== -1 ? blocks[best] : undefined;
    if (matched) {
      result.set(question.id, matched.line);
      before = best;
    }
  }
  return result;
}

const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });

export function questionPreview(text: string): string {
  let preview = "";
  let count = 0;
  for (const { segment } of graphemes.segment(cleanQuestionText(text).replace(/\s+/gu, " "))) {
    if (count++ === 10) return `${preview}…`;
    preview += segment;
  }
  return preview;
}
