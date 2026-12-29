// Image attachments can be encoded ahead of the actual question in CLI text.
// Keep their transport paths out of previews and normalize both saved messages
// and rendered terminal blocks in the same way.
export function cleanQuestionText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim()
    .replace(/^(?:<image\b(?=[^>]*\bpath=)[^>]*>\s*(?:<\/image>\s*)?)+/iu, "")
    .replace(/^(?:\[Image\s*#\d+\]\s*)+/iu, "")
    .trim();
}

// Codex displays Markdown and may wrap it before writing terminal cells.
// Keep punctuation in code, but allow rendered headings, bullets and links.
export function answerLineText(text: string): string {
  return text.trim().replace(/^(?:[•●*-]|#{1,6})\s+/u, "")
    .replace(/\[([^[\]\n]{1,512})\]\([^)\n]{0,2048}\)/g, "$1")
    .replace(/\*\*|`|\s/gu, "");
}

// A compact comparison key, not an ID. Duplicate keys need adjacent context.
export function answerLineKey(text: string): number {
  if (!text) return 0;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return text.length * 0x100000000 + (hash >>> 0);
}

// Codex omits Markdown fence rows. Preserve their positions so following
// lines keep their original numbers, including when scrolling into code.
export function answerSourceKey(line: string): number {
  return /^\s*(?:`{3,}|~{3,})/.test(line) ? -1 : answerLineKey(answerLineText(line));
}

// Small answers fit in one response. For larger answers, transfer a window
// around a visible line and keep the original zero-based source offset.
export const INLINE_ANSWER_LINES = 8192;
export interface AnswerLineWindow {
  offset: number;
  total: number;
  keys: number[];
  repeated: number[];
}

// Without a question heading, require independent lines in reading order.
// Many answers share short headings, link labels and fragments of code.
export function answerMatchScore(samples: number[], position: (key: number) => number | undefined) {
  let last = -1, count = 0;
  for (const key of samples) {
    const at = position(key);
    if (at === undefined || at < 0 || at <= last) continue;
    last = at;
    count++;
  }
  return count >= 2 ? count : 0;
}
