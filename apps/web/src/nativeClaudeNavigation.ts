import type { SessionQuestion } from "@agent-workbench/protocol";
import type { Terminal } from "@xterm/xterm";
import { locateTerminalQuestions } from "./terminalQuestions";

export function claudeTranscriptViewing(terminal: Terminal): boolean {
  const buffer = terminal.buffer.active;
  const firstRow = buffer.type === "normal" ? 0 : Math.max(0, terminal.rows - 7);
  for (let row = terminal.rows - 1; row >= firstRow; row--) {
    if (
      /Showing detailed transcript.*ctrl\+o to toggle/i.test(
        buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? "",
      )
    )
      return true;
  }
  return false;
}

// Navigate with Claude's read-only transcript controls. Question text is never
// typed into the composer, and normal input/zoom/session changes can abort it.
export async function jumpToClaudeQuestion(
  terminal: Terminal,
  questions: SessionQuestion[],
  id: string,
  send: (data: string) => void,
  current: () => boolean,
  signal: AbortSignal,
): Promise<boolean> {
  const target = questions.findIndex((question) => question.id === id);
  const targetQuestion = target >= 0 ? questions[target] : undefined;
  if (!targetQuestion || signal.aborted) return false;
  const deadline = performance.now() + 8000;
  const active = () => current() && !signal.aborted && performance.now() < deadline;
  let writes = 0;
  const parsed = terminal.onWriteParsed(() => {
    writes++;
  });
  const pause = () => new Promise((resolve) => setTimeout(resolve, 16));
  async function waitFor(check: () => boolean, timeout = 1500): Promise<boolean> {
    const until = performance.now() + timeout;
    while (active() && performance.now() < until) {
      if (check()) return true;
      await pause();
    }
    return active() && check();
  }
  async function input(data: string): Promise<boolean> {
    if (!active()) return false;
    const before = writes;
    send(data);
    return waitFor(() => writes > before);
  }
  try {
    if (!claudeTranscriptViewing(terminal)) {
      if (!(await input("\x0f")) || !(await waitFor(() => claudeTranscriptViewing(terminal))))
        return false;
    }
    if (terminal.buffer.active.type === "normal") {
      const footer = Array.from({ length: 7 }, (_, at) =>
        terminal.buffer.active
          .getLine(terminal.buffer.active.baseY + terminal.rows - 1 - at)
          ?.translateToString(true),
      ).join("\n");
      if (/ctrl\+e to show all/i.test(footer) && !(await input("\x05"))) return false;
      let indexedWrites = -1;
      return waitFor(() => {
        if (writes === indexedWrites) return false;
        indexedWrites = writes;
        const line = locateTerminalQuestions(terminal.buffer.normal, questions, {
          cursorLine: -1,
          preferShaded: false,
        }).get(id);
        if (line === undefined) return false;
        terminal.scrollToLine(Math.max(0, line - 1));
        return true;
      });
    }
    const atHome = Array.from(
      { length: Math.min(7, terminal.rows) },
      (_, row) => terminal.buffer.active.getLine(row)?.translateToString(true) ?? "",
    ).some((line) => line.includes("Claude Code"));
    if (!atHome) {
      const home = writes;
      send("\x1b[1;5H");
      await waitFor(() => writes > home, 150);
    }
    if (!active() || !claudeTranscriptViewing(terminal)) return false;
    // In fullscreen Home selects the first prompt; each } selects the next.
    // Batch navigation so a long conversation does not need a round trip per turn.
    for (let remaining = target; remaining > 0; remaining -= 256) {
      if (
        !claudeTranscriptViewing(terminal) ||
        !(await input("}".repeat(Math.min(256, remaining))))
      )
        return false;
    }
    const text = targetQuestion.text.normalize("NFKC").replace(/\s/gu, "").slice(0, 180);
    return waitFor(() => {
      const visible = Array.from(
        { length: terminal.rows - 2 },
        (_, row) => terminal.buffer.active.getLine(row)?.translateToString(true) ?? "",
      )
        .join("")
        .normalize("NFKC")
        .replace(/\s/gu, "");
      return claudeTranscriptViewing(terminal) && Boolean(text) && visible.includes(text);
    });
  } finally {
    parsed.dispose();
  }
}
