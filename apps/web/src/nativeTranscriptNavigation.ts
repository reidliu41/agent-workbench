import type { SessionQuestion } from "@agent-workbench/protocol";
import { cleanQuestionText } from "@agent-workbench/protocol";
import type { Terminal } from "@xterm/xterm";
import { locateTerminalQuestions } from "./terminalQuestions";

const pageHints = new WeakMap<Terminal, Map<string, number>>();

export function invalidateNativeQuestionNavigation(terminal: Terminal): void {
  pageHints.delete(terminal);
}

export function isPassiveTerminalInput(data: string): boolean {
  if (data === "\x1b[I" || data === "\x1b[O") return true;
  if (!data.startsWith("\x1b[<")) return false;
  const mouse = /^(\d+);\d+;\d+M$/.exec(data.slice(3));
  return Boolean(mouse && (Number(mouse[1]) & 0x63) === 35); // Hover without a pressed button.
}

const line = (terminal: Terminal, row: number) =>
  terminal.buffer.active.getLine(row)?.translateToString(true) ?? "";

function composerRow(terminal: Terminal): number | undefined {
  // In history-reading mode Codex hides the cursor and may leave its last
  // coordinates in the transcript. The bottommost native input block is the
  // actual boundary; its multiline draft must never become a history landmark.
  for (let row = terminal.rows - 1; row >= 0; row--) {
    if (
      /^[›❯>]\s/u.test(line(terminal, row)) &&
      terminal.buffer.active.getLine(row)?.getCell(0)?.isBgDefault() === false
    )
      return row;
  }
  return undefined;
}

export function nativeFindEditing(terminal: Terminal): boolean {
  return (
    terminal.buffer.active.type === "alternate" &&
    /^\s*Find:/.test(line(terminal, terminal.buffer.active.cursorY))
  );
}

export function nativeTranscriptReading(terminal: Terminal): boolean {
  return (
    terminal.buffer.active.type === "alternate" &&
    Array.from({ length: Math.min(4, terminal.rows) }, (_, i) =>
      line(terminal, terminal.rows - 1 - i),
    ).some((text) => /Back to (?:bottom|latest)|esc latest/i.test(text))
  );
}

function queryFor(question: SessionQuestion): string {
  // One literal line, without terminal controls or the decorative prompt glyph.
  return [
    ...(question.text.split(/\r?\n/u).find((text) => text.trim()) ?? "")
      .replace(/\p{Cc}/gu, "")
      .trim(),
  ]
    .slice(0, 240)
    .join("");
}

function visiblePrompt(terminal: Terminal, query: string, requireHighlight = true): boolean {
  const end = composerRow(terminal) ?? terminal.buffer.active.cursorY - 2;
  for (let row = 0; row < end; row++) {
    const bufferLine = terminal.buffer.active.getLine(row);
    const text = line(terminal, row);
    if (
      !text.startsWith("› ") ||
      !cleanQuestionText(text.slice(2)).startsWith([...query].slice(0, 12).join(""))
    )
      continue;
    if (!requireHighlight) return true;
    // Native Find reverses only the active hit. The pinned user heading and
    // unrelated quoted text elsewhere on screen must not count as another hit.
    for (let column = 2; column < terminal.cols; column++) {
      if (bufferLine?.getCell(column)?.isInverse()) return true;
    }
  }
  return false;
}

// Use Codex's own paged transcript search instead of xterm scrollback markers.
// Acknowledge the Find editor before sending text; never send a composer prompt.
export async function jumpToNativeQuestion(
  terminal: Terminal,
  questions: SessionQuestion[],
  id: string,
  send: (data: string) => void,
  current: () => boolean,
  signal?: AbortSignal,
  restart = false,
): Promise<boolean> {
  const index = questions.findIndex((question) => question.id === id);
  const targetQuestion = index >= 0 ? questions[index] : undefined;
  if (!targetQuestion) return false;
  const query = queryFor(targetQuestion);
  if (!query) return false;
  const deadline = Date.now() + 45_000;
  const active = () =>
    !signal?.aborted &&
    current() &&
    terminal.buffer.active.type === "alternate" &&
    Date.now() < deadline;
  const footer = () => line(terminal, terminal.rows - 1);
  const settled = () =>
    nativeFindEditing(terminal) &&
    /enter accept|No matches/i.test(footer()) &&
    !/Searching/i.test(footer());
  let frames = 0;
  const waiting = new Set<() => void>();
  const parsed = terminal.onWriteParsed(() => {
    frames++;
    for (const check of [...waiting]) check();
  });
  function wait(check: () => boolean, timeout = 12_000): Promise<boolean> {
    if (!active()) return Promise.resolve(false);
    if (check()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const finish = (value: boolean) => {
        clearTimeout(timer);
        clearInterval(cancellation);
        waiting.delete(update);
        signal?.removeEventListener("abort", abort);
        resolve(value);
      };
      const update = () => {
        if (!active()) finish(false);
        else if (check()) finish(true);
      };
      const abort = () => finish(false);
      const timer = setTimeout(abort, Math.min(timeout, Math.max(0, deadline - Date.now())));
      // Callers without AbortSignal still get prompt cancellation; screen checks
      // are driven by parsed output instead of a fixed polling delay.
      const cancellation = signal
        ? undefined
        : setInterval(() => {
            if (!active()) finish(false);
          }, 50);
      waiting.add(update);
      signal?.addEventListener("abort", abort, { once: true });
      update();
    });
  }
  let previousFrame = frames;
  const input = (data: string) => {
    previousFrame = frames;
    send(data);
  };

  async function browseToQuestion(): Promise<boolean> {
    // Repeated prompts need occurrence-aware Find. Only use unambiguous shaded
    // native prompt blocks as landmarks, never quoted text or the composer.
    if (nativeFindEditing(terminal)) return false;
    const prefixes = questions.map((question) =>
      queryFor(question).normalize("NFKC").replace(/\s+/gu, "").slice(0, 80),
    );
    const ordered = [...prefixes].sort();
    const distinct = new Set(
      ordered.filter(
        (prefix, at) =>
          prefix && ordered[at - 1] !== prefix && !ordered[at + 1]?.startsWith(prefix),
      ),
    );
    const unique = questions.filter((_, at) => {
      const prefix = prefixes[at];
      return prefix !== undefined && distinct.has(prefix);
    });
    if (
      !unique.some((question) => question.id === id) ||
      terminal.modes.mouseTrackingMode === "none"
    )
      return false;
    const indices = new Map(questions.map((question, at) => [question.id, at]));
    const normalized = questions.map((question) =>
      cleanQuestionText(question.text).normalize("NFKC").replace(/\s+/gu, ""),
    );
    const visible = () => {
      const end = composerRow(terminal);
      if (end === undefined) return new Map<string, number>();
      const locations = new Map(
        [
          ...locateTerminalQuestions(terminal.buffer.active, unique, {
            endLine: end,
            cursorLine: end,
          }),
        ].filter(
          ([, row]) => terminal.buffer.active.getLine(row)?.getCell(0)?.isBgDefault() === false,
        ),
      );
      // Pinned headings are clipped with an ellipsis, unlike stored prompts.
      // Match their visible prefix only when it identifies exactly one message.
      const top = line(terminal, 0);
      if (
        top.startsWith("› ") &&
        terminal.buffer.active.getLine(0)?.getCell(0)?.isBgDefault() === false
      ) {
        const prefix = cleanQuestionText(top.slice(2))
          .replace(/…\s*$/u, "")
          .normalize("NFKC")
          .replace(/\s+/gu, "");
        const candidates = normalized
          .map((text, at) => (prefix && text.startsWith(prefix) ? at : -1))
          .filter((at) => at >= 0);
        const singleCandidate = candidates.length === 1 ? candidates[0] : undefined;
        const matchedQuestion =
          singleCandidate !== undefined ? questions[singleCandidate] : undefined;
        if (matchedQuestion) locations.set(matchedQuestion.id, 0);
      }
      // A wrapped row can end before two otherwise unique questions diverge.
      // Keep such ambiguous prefixes on the occurrence-aware search path.
      for (const [key, row] of locations) {
        const prefix = cleanQuestionText(line(terminal, row).replace(/^\s*[›❯>]\s?/u, ""))
          .replace(/…\s*$/u, "")
          .normalize("NFKC")
          .replace(/\s+/gu, "");
        if (!prefix || normalized.filter((text) => text.startsWith(prefix)).length !== 1)
          locations.delete(key);
      }
      return locations;
    };
    const signature = () =>
      Array.from({ length: Math.min(6, terminal.rows) }, (_, row) => line(terminal, row)).join(
        "\n",
      );
    const advance = async (data: string, fence = false) => {
      const before = signature();
      // Native input can render halfway through a batch of page keys. F3 is a
      // read-only completion fence: its empty Find editor appears only after
      // every preceding page key has been consumed. Explicit CSI-u Escape
      // closes that empty editor without ambiguous Escape/Alt timing.
      input(fence ? `\x1b[27u${data}\x1bOR` : data);
      return wait(
        () =>
          frames > previousFrame &&
          signature() !== before &&
          (!fence || nativeFindEditing(terminal)),
        400,
      );
    };
    const land = async (locations: Map<string, number>): Promise<boolean> => {
      let row = locations.get(id);
      if (row === undefined) return false;
      if (nativeFindEditing(terminal)) {
        input("\x1b[27u");
        if (!(await wait(() => frames > previousFrame && !nativeFindEditing(terminal), 400)))
          return false;
        row = visible().get(id);
      }
      // The one-line pinned prompt is a native link to its original history
      // entry. Clicking it also leaves Find without editing the input draft.
      if (row === 0) {
        input("\x1b[<0;1;1M\x1b[<0;1;1m");
        await wait(() => frames > previousFrame, 240);
        if (!active()) return false;
        row = visible().get(id);
      }
      // Leave enough of the answer visible when a page ends at the question.
      if (row !== undefined && row > terminal.rows / 2) {
        await advance("\x1b[<65;2;5M".repeat(Math.min(12, Math.max(1, row - 8))));
        if (!active()) return false;
        row = visible().get(id);
        if (row === 0) {
          input("\x1b[<0;1;1M\x1b[<0;1;1m");
          await wait(() => frames > previousFrame, 240);
          row = visible().get(id);
        }
      }
      return active() && row !== undefined;
    };
    if (await land(visible())) return true;
    const firstQuestion = questions[0];
    if (
      !active() ||
      visible().size === 0 ||
      !firstQuestion ||
      !unique.some((question) => question.id === firstQuestion.id)
    )
      return false;
    input("\x1b[1;5F\x1b[1;5H\x1bOR");
    if (
      !(await wait(
        () =>
          frames > previousFrame && nativeFindEditing(terminal) && visible().has(firstQuestion.id),
        400,
      ))
    )
      return false;
    let hints = pageHints.get(terminal);
    if (!hints) {
      hints = new Map();
      pageHints.set(terminal, hints);
    }
    let page = 0,
      lower = 0,
      upper: number | undefined;
    let next = hints.get(id) ?? Math.max(1, Math.ceil(index / 2));
    for (let attempt = 0; attempt < 8 && active(); attempt++) {
      const requested = Math.max(0, Math.min(128, next));
      if (requested === page) break;
      // Absolute probes remain monotone even when an earlier probe reached the
      // bottom and Codex clamped its position before all page keys were used.
      if (!(await advance(`\x1b[1;5H${"\x1b[6~".repeat(requested)}`, true))) break;
      page = requested;
      const locations = visible();
      if (locations.has(id)) {
        hints.set(id, page);
        return land(locations);
      }
      const positions = [...locations.keys()].flatMap((key) => {
        const position = indices.get(key);
        return position === undefined ? [] : [position];
      });
      if (!positions.length) break;
      if (index < Math.min(...positions)) upper = page;
      else if (index > Math.max(...positions)) lower = page;
      else break;
      if (upper !== undefined && upper - lower <= 1) break;
      next = upper === undefined ? page + Math.max(1, page) : Math.floor((lower + upper) / 2);
    }
    return false;
  }
  try {
    if (!active()) return false;
    if (index === 0) {
      input("\x1b[1;5F\x1b[1;5H"); // Clear any pending Find, then go to the beginning.
      return await wait(() => frames > previousFrame && visiblePrompt(terminal, query, false));
    }
    if (!restart && (await browseToQuestion())) return true;
    if (!active()) return false;
    // Also send F3 when replacing a cancelled jump: its queued Enter/Escape
    // must be consumed before a new query can safely own the Find editor.
    input("\x1bOR");
    if (!(await wait(() => frames > previousFrame && nativeFindEditing(terminal), 2500)))
      return false;
    // Clear and replace atomically once Find owns input; avoid a separate
    // round trip and render for an empty intermediate query.
    input(`\x05\x15\x1b[200~${query}\x1b[201~`);
    // Count submitted prompts from newest to oldest, including repeated questions.
    let remaining = questions
      .slice(index)
      .filter((question) => queryFor(question).startsWith(query)).length;
    for (let attempt = 0; attempt < 150 && active(); attempt++) {
      if (!(await wait(() => frames > previousFrame && settled()))) break;
      if (/No matches/i.test(footer())) break;
      if (visiblePrompt(terminal, query) && --remaining === 0) {
        // Recheck immediately before Enter: it is safe only inside native Find.
        if (!active() || !nativeFindEditing(terminal) || !/enter accept/i.test(footer()))
          return false;
        input("\r");
        // A nonempty composer can replace the native reading footer with its
        // own hint. Leaving the acknowledged Find editor confirms acceptance.
        return await wait(() => frames > previousFrame && !nativeFindEditing(terminal), 2500);
      }
      if (/No more matches/i.test(footer())) break;
      input("\x10"); // Ctrl+P: next older match, loading earlier pages as needed.
    }
    if (active() && nativeFindEditing(terminal)) send("\x1b");
    return false;
  } finally {
    parsed.dispose();
  }
}
