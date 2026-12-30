import {
  type AnswerLineWindow,
  answerLineKey,
  answerLineText,
  answerMatchScore,
  type SessionQuestion,
} from "@agent-workbench/protocol";
import type { IBuffer } from "@xterm/xterm";
import { normalizeQuestion } from "./terminalQuestions";

export interface AnswerRow {
  row: number;
  text: string;
  wrapped: boolean;
}
export interface AnswerBlock {
  heading: string;
  rows: AnswerRow[];
}

// A pinned question at the top of a Codex screen identifies a turn, not
// the first line of its answer. Never use the viewport as a line counter.
export function visibleAnswers(buffer: IBuffer, height: number): AnswerBlock[] {
  const start = buffer.viewportY;
  const blocks: AnswerBlock[] = [];
  let end = start + height;
  const shaded = (y: number) => buffer.getLine(y)?.getCell(0)?.isBgDefault() === false;
  const marker = (y: number) => buffer.getLine(y)?.getCell(0)?.getChars() === "›";
  const prompt = (y: number) => marker(y) && shaded(y);
  const rule = (y: number) => buffer.getLine(y)?.translateToString(false, 0, 3) === "───";
  if (buffer.type === "alternate" || start === buffer.baseY) {
    // The bottom prompt can contain the exact same text as a saved question.
    // Some Codex terminals use horizontal rules instead of a shaded input.
    let composer = end - 1;
    while (composer >= start && !(marker(composer) && (shaded(composer) || rule(composer - 1))))
      composer--;
    if (buffer.type === "alternate" && (composer < start || composer < end - 12)) return [];
    if (
      composer >= start &&
      (buffer.type === "alternate" || composer <= buffer.baseY + buffer.cursorY)
    )
      end = composer;
  }
  let first = start;
  if (buffer.type === "normal") {
    // A heading just above the viewport is cheap to recover. Do not walk
    // the entire scrollback on a wheel event.
    while (first > 0 && start - first < 128 && !prompt(first)) first--;
  }
  // Codex can replace the pinned question with a shaded, empty strip.
  // Keep the leading answer even at the bottom, where there is no hint.
  if (
    buffer.type === "alternate" &&
    /↓\s*Back to (?:bottom|latest)\s*·\s*esc/i.test(
      buffer.getLine(end - 2)?.translateToString(true) ?? "",
    )
  ) {
    end -= 2;
  }
  let block: AnswerBlock | undefined;
  for (let y = first; y < end; y++) {
    if (prompt(y)) {
      const promptLine = buffer.getLine(y);
      if (!promptLine) continue;
      let heading = promptLine.translateToString(true, 2).trimEnd();
      while (y + 1 < end && shaded(y + 1) && !prompt(y + 1)) {
        const next = buffer.getLine(y + 1);
        if (!next) break;
        heading += ` ${next.translateToString(true).trim()}`;
        y++;
      }
      block = { heading: heading.trimEnd(), rows: [] };
      blocks.push(block);
    } else if (y >= start) {
      const line = buffer.getLine(y);
      if (!line || shaded(y)) continue;
      const text = line.translateToString(true);
      if (!block) {
        if (!text.trim() || (buffer.type === "normal" && first === 0)) continue;
        block = { heading: "", rows: [] };
        blocks.push(block);
      }
      block.rows.push({ row: y - start, text, wrapped: line.isWrapped });
    }
  }
  return blocks;
}

// Match once per new heading. Repeated or clipped prompts must resolve
// unambiguously, including when one of the turns is still in progress.
export function questionLookup(questions: SessionQuestion[]) {
  const entries = questions.map((q) => ({ text: normalizeQuestion(q.text), question: q }));
  const cache = new Map<string, string | null | undefined>();
  return (heading: string) => {
    if (!heading)
      return questions.length === 1 && questions[0]?.replySize ? questions[0].id : undefined;
    if (cache.has(heading)) return cache.get(heading);
    const clipped = /…\s*$/u.test(heading);
    const text = normalizeQuestion(heading.replace(/…\s*$/u, ""));
    const matches = entries.filter((q) => (clipped ? q.text.startsWith(text) : q.text === text));
    const question = text && matches.length === 1 ? matches[0]?.question : undefined;
    // A known pending turn has no saved answer. Do not search older replies
    // for fragments of a live response or its tool output.
    const id = question ? (question.replySize ? question.id : null) : undefined;
    if (cache.size >= 64) cache.clear();
    cache.set(heading, id);
    return id;
  };
}

export function indexAnswer(value: number[] | AnswerLineWindow) {
  const { keys, offset, total, repeated } = Array.isArray(value)
    ? { keys: value, offset: 0, total: value.length, repeated: [] }
    : value;
  const unique = new Map<number, number>();
  for (const [i, key] of keys.entries()) {
    if (key > 0) unique.set(key, unique.has(key) ? -1 : i);
  }
  for (const key of repeated) unique.set(key, -1);
  return { keys, unique, offset, total };
}

// A known question can use even a short line to locate its window. For an
// unknown question require longer samples from independent source lines.
export function answerSamples(rows: AnswerRow[], known = false) {
  const samples = new Set<number>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.wrapped) continue;
    let text = answerLineText(row.text);
    while (rows[i + 1]?.wrapped) {
      const next = rows[++i];
      if (!next) break;
      text += answerLineText(next.text);
    }
    if (text.length >= (known ? 1 : 6) && /[\p{Letter}\p{Number}]/u.test(text))
      samples.add(answerLineKey(text));
    if (samples.size === 12) break;
  }
  return [...samples];
}

export function cachedAnswer(
  samples: number[],
  answers: Map<string, ReturnType<typeof indexAnswer>>,
) {
  let best = 0,
    winner: string | undefined;
  for (const [id, answer] of answers) {
    const score = answerMatchScore(samples, (key) => answer.unique.get(key));
    if (score > best) {
      best = score;
      winner = id;
    } else if (score === best) winner = undefined;
  }
  return winner;
}

export function matchAnswerRows(rows: AnswerRow[], answer: ReturnType<typeof indexAnswer>) {
  const text = rows.map((r) => answerLineText(r.text));
  const matches = new Map<number, number>();
  let next: number | undefined;
  // A non-empty line can anchor repeated text such as "Example:" across
  // blank lines and invisible Markdown fences. Never number blank padding
  // at the top or bottom of the viewport.
  const blanks = new Map<number, number>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    while (next !== undefined && answer.keys[next] === -1) next++;
    if (row.wrapped || !text[i]) {
      if (!row.wrapped && next !== undefined && answer.keys[next] === 0) {
        blanks.set(row.row, answer.offset + ++next);
      } else {
        next = undefined;
        blanks.clear();
      }
      continue;
    }
    let combined = "";
    let found = false;
    // xterm wraps and CLI-side wrapping both consume one source line.
    for (let j = i; j < Math.min(rows.length, i + 12) && text[j]; j++) {
      combined += text[j];
      if (rows[j + 1]?.wrapped) continue;
      const key = answerLineKey(combined);
      const at: number | undefined =
        next !== undefined && answer.keys[next] === key ? next : answer.unique.get(key);
      if (at === undefined || at < 0) continue;
      if (at === next) {
        for (const [y, number] of blanks) matches.set(y, number);
      }
      matches.set(row.row, answer.offset + at + 1);
      next = at + 1;
      i = j;
      found = true;
      break;
    }
    blanks.clear();
    if (!found) next = undefined;
  }
  return matches;
}
