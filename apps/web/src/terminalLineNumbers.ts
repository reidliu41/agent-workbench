import { INLINE_ANSWER_LINES } from "@agent-workbench/protocol";
import type { Terminal } from "@xterm/xterm";
import {
  answerSamples,
  cachedAnswer,
  indexAnswer,
  matchAnswerRows,
  questionLookup,
  visibleAnswers,
} from "./answerLines";
import { apiFetch } from "./gatewayAuth";
import { readSessionQuestions } from "./terminalQuestions";

type DisplayTerminal = Pick<
  Terminal,
  "buffer" | "rows" | "cols" | "element" | "onRender" | "onResize"
>;

// This layer is a sibling of xterm. It has no access to terminal input,
// resizing, navigation, selection or the connection to the PTY.
export function attachLineNumbers(
  terminal: DisplayTerminal,
  taskId: string,
  token: string,
  notice: (text: string) => void,
) {
  const element = terminal.element;
  const found = element?.querySelector<HTMLElement>(".xterm-screen");
  // Nothing to draw on until xterm has opened its DOM elements.
  if (!element || !found) return { refresh: () => {}, dispose: () => {} };
  const screen = found;
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.className = "terminal-answer-lines";
  element.parentElement?.append(layer);
  const controller = new AbortController();
  const { signal } = controller;
  const answers = new Map<string, ReturnType<typeof indexAnswer>>();
  const large = new Set<string>();
  const unmatched = new Set<string>();
  let lookup: ReturnType<typeof questionLookup> | undefined;
  let requested = "";
  let timer: number | undefined;
  let request: AbortController | undefined;
  let width = 0,
    height = 0,
    digit = 0;
  let hasAnswers = false;
  let lastNotice = "";

  function report(text: string) {
    if (lastNotice !== text) {
      lastNotice = text;
      notice(text);
    }
  }

  function resize() {
    width = screen.clientWidth / terminal.cols;
    height = screen.clientHeight / terminal.rows;
    if (!width || !height) return;
    layer.style.setProperty("--line-height", `${height}px`);
    const size = Math.min(20, Math.round(height * 0.76));
    layer.style.fontSize = `${size}px`;
    // Use the extra gap only for five-digit answers. Keep the same glyph
    // width throughout a reply, even when scrolling across line 10,000.
    const gutter = Math.floor(15 + width * 2 - Math.min(8, width * 0.7));
    const wide = Math.floor(15 + width * 2);
    digit = Math.min(size * 0.62, gutter / 4, wide / 5);
    layer.style.setProperty("--line-width", `${gutter}px`);
    layer.style.setProperty("--wide-line-width", `${Math.ceil(digit * 5)}px`);
    layer.style.setProperty("--digit-aspect", String(digit / (size * 0.62)));
    layer.replaceChildren(
      ...Array.from({ length: terminal.rows }, () => document.createElement("span")),
    );
    paint();
  }

  function load(ids: string[], samples?: string) {
    const key = ids.length || samples ? `${ids.join(",")}|${samples ?? ""}` : "";
    if (requested === key) return;
    requested = key;
    clearTimeout(timer);
    request?.abort();
    if (!key) return;
    // Wait for a new viewport to settle. Scrolling within cached answers
    // never needs a request, a history scan or a React render.
    timer = window.setTimeout(
      async () => {
        const current = new AbortController();
        request = current;
        try {
          const url = new URL(
            `/api/sessions/${encodeURIComponent(taskId)}/answer-lines`,
            location.href,
          );
          if (ids.length) url.searchParams.set("ids", ids.join(","));
          if (samples) url.searchParams.set("match", samples);
          const response = await apiFetch(token, url, {
            signal: current.signal,
            cache: "no-store",
          });
          if (!response.ok) throw new Error();
          const body = await response.json();
          if (current.signal.aborted) return;
          const result = samples ? Object.keys(body) : ids;
          if (!result.length) {
            if (unmatched.size >= 48) unmatched.clear();
            unmatched.add(key);
          }
          for (const id of result) {
            if (!answers.has(id) && answers.size >= 12) {
              const oldest = answers.keys().next().value;
              if (oldest !== undefined) answers.delete(oldest);
            }
            answers.set(id, indexAnswer(body[id] ?? []));
          }
          paint();
        } catch {
          if (!current.signal.aborted)
            report("Could not read answer lines. Check the Workbench gateway and try again.");
        }
      },
      ids.length ? 100 : 180,
    );
  }

  function paint() {
    if (!lookup || signal.aborted || document.hidden || !width || !height) return;
    const buffer = terminal.buffer.active;
    const visible = new Set<string>();
    const numbers = new Map<number, number>();
    let wide = false;
    let search: { ids: string[]; samples: string } | undefined;
    const missing: string[] = [];
    function locate(samples: number[], id = "") {
      if (search || samples.length < (id ? 1 : 2)) return;
      const value = samples.join(",");
      if (!unmatched.has(`${id}|${value}`)) search = { ids: id ? [id] : [], samples: value };
    }
    for (const block of visibleAnswers(buffer, terminal.rows)) {
      if (!block.rows.length || !hasAnswers) continue;
      let id = lookup(block.heading);
      if (id === null) continue;
      if (!id) {
        const samples = answerSamples(block.rows);
        if (samples.length < 2) continue;
        id = cachedAnswer(samples, answers);
        if (!id) {
          locate(samples);
          continue;
        }
      }
      if (visible.size >= 12) break;
      visible.add(id);
      const answer = answers.get(id);
      if (!answer) {
        if (large.has(id)) locate(answerSamples(block.rows, true), id);
        else missing.push(id);
        continue;
      }
      // Only evict offscreen answers, even with many short visible turns.
      answers.delete(id);
      answers.set(id, answer);
      if (answer.total >= 10_000) wide = true;
      const matches = matchAnswerRows(block.rows, answer);
      let nearEdge = !matches.size;
      for (const [row, n] of matches) {
        numbers.set(row, n);
        if (
          (answer.offset && n <= answer.offset + terminal.rows) ||
          (answer.offset + answer.keys.length < answer.total &&
            n >= answer.offset + answer.keys.length - terminal.rows)
        )
          nearEdge = true;
      }
      // Keep enough context on either side for ordinary scrolling. A jump
      // can resolve directly to any page without downloading earlier pages.
      if (nearEdge && answer.total > answer.keys.length)
        locate(answerSamples(block.rows, true), id);
    }
    if (missing.length) load(missing.slice(0, 6));
    else load(search?.ids ?? [], search?.samples);
    layer.classList.toggle("wide", wide);
    let count = 0;
    for (let y = 0; y < layer.children.length; y++) {
      const slot = layer.children[y] as HTMLElement;
      const n = numbers.get(y);
      let label = n ? String(n) : "";
      let inset = "";
      if (n) {
        // A leading bullet or cursor can occupy part of the usual indent.
        // Use the outer margin only if the complete number still fits.
        const line = buffer.getLine(buffer.viewportY + y);
        let col = 0;
        while (col < 2) {
          const cell = line?.getCell(col);
          if (
            !cell ||
            cell.getChars().trim() ||
            !cell.isBgDefault() ||
            cell.isInverse() ||
            cell.isUnderline() ||
            (buffer.baseY + buffer.cursorY === buffer.viewportY + y && col === buffer.cursorX)
          )
            break;
          col++;
        }
        if (col < 2) {
          const space = Math.floor(15 + width * col - 4);
          if (space < label.length * digit) label = "";
          else inset = `${space}px`;
        }
      }
      if (label) count++;
      if (slot.dataset.line !== label) slot.dataset.line = label;
      if (slot.style.width !== inset) slot.style.width = inset;
    }
    report(
      count
        ? ""
        : missing.length || search
          ? "Loading answer lines…"
          : "Shown where a saved answer and its line positions are clear.",
    );
  }

  const observer = new ResizeObserver(resize);
  observer.observe(screen);
  const rendered = terminal.onRender(paint);
  const resized = terminal.onResize(resize);
  document.addEventListener("visibilitychange", paint);
  let revision = 0;
  function refresh() {
    const version = ++revision;
    void readSessionQuestions(taskId, token, signal)
      .then((questions) => {
        if (signal.aborted || version !== revision) return;
        hasAnswers = questions.some((q) => q.replySize);
        large.clear();
        for (const q of questions)
          if (q.replySize && q.replySize.lines > INLINE_ANSWER_LINES) large.add(q.id);
        unmatched.clear();
        load([]);
        const current = new Set(questions.filter((q) => q.replySize).map((q) => q.id));
        for (const [id, answer] of answers) {
          if (!current.has(id) || !answer.keys.length) answers.delete(id);
        }
        lookup = questionLookup(questions);
        paint();
      })
      .catch(() => {
        if (!signal.aborted && version === revision) report("Could not read session questions.");
      });
  }
  report("Loading answer lines…");
  refresh();
  function dispose() {
    controller.abort();
    request?.abort();
    clearTimeout(timer);
    observer.disconnect();
    rendered.dispose();
    resized.dispose();
    document.removeEventListener("visibilitychange", paint);
    layer.remove();
  }
  return { refresh, dispose };
}
