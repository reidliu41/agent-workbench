import type { Terminal } from "@xterm/xterm";
import type { SessionQuestion } from "@agent-workbench/protocol";
import { normalizeQuestion } from "./terminalQuestions";
import { nativeFindEditing } from "./nativeTranscriptNavigation";

const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n));
let nextTerminalId = 0;

// Codex redraws a fixed screen, so xterm's baseY stays zero. Use the pinned
// question as a landmark and count native wheel rows between landmarks.
// Tool disclosures, markdown and wrapping make this an estimate.
function codexRange(terminal: Terminal, load: (signal: AbortSignal) => Promise<SessionQuestion[]>, refresh: () => void) {
  let landmarks: { prefix: string; start: number; textLength: number; reply?: SessionQuestion["replySize"] }[] = [];
  let total = 0, above = 0, steps = 0, cols = 0;
  let heading = "", current = -1;
  let reading = false;
  let retryAfter = 0;
  let request: AbortController | undefined;

  function index(questions: SessionQuestion[]) {
    request?.abort();
    request = undefined;
    retryAfter = performance.now() + 30_000;
    landmarks = questions.map(q => ({
      prefix: normalizeQuestion(q.text.slice(0, 1024)), start: 0, textLength: q.text.length, reply: q.replySize,
    }));
    cols = 0;
    refresh();
  }

  // Load only on interaction. Opening Questions supplies the same index.
  // No timer, repeated fetches on wheel events, or permanent failure cache.
  function ensureIndex() {
    if (request || performance.now() < retryAfter) return;
    const controller = request = new AbortController();
    retryAfter = performance.now() + 30_000;
    load(controller.signal).then(questions => {
      if (!controller.signal.aborted) index(questions);
    }).catch(() => { if (!controller.signal.aborted) request = undefined; });
  }

  function view() {
    const buffer = terminal.buffer.active;
    if (buffer.type !== "alternate" || !terminal.modes.bracketedPasteMode ||
        ["none", "x10"].includes(terminal.modes.mouseTrackingMode)) return;
    // Look only at the composer and the two possible native follow hints.
    // A modal, Find editor or approval prompt does not own a history scrollbar.
    for (let y = terminal.rows - 2; y >= Math.max(2, terminal.rows - 9); y--) {
      if (buffer.getLine(y)?.getCell(0)?.getChars() !== "›") continue;
      const footer = buffer.getLine(terminal.rows - 1)?.translateToString(true) ?? "";
      if (/esc (?:to )?cancel|esc back/i.test(footer) || nativeFindEditing(terminal)) return;
      const history = /(?:^|·)\s*(?:enter\/)?esc latest\b/i.test(footer) ||
        /↓\s*Back to (bottom|latest)\s*·\s*esc/i.test(buffer.getLine(y - 2)?.translateToString(true) ?? "");
      const first = buffer.getLine(0);
      const pinned = first?.getCell(0)?.getChars() === "›" && !first.getCell(0)?.isBgDefault();
      if (history || pinned) return { history, heading: pinned ? first.translateToString(true, 2).trimEnd() : "", page: y - 2 };
      return;
    }
  }

  function position() {
    const screen = view();
    const delta = steps;
    steps = 0;
    if (!screen) return;
    if (screen.history && delta && (!reading || !retryAfter)) ensureIndex();
    reading = screen.history;
    if (cols !== terminal.cols) {
      cols = terminal.cols;
      current = -1;
      heading = "";
      total = 0;
      // Allow for the prompt, spacing and "Worked for" line in each turn.
      for (const mark of landmarks) {
        mark.start = total;
        total += 6 + Math.ceil(mark.textLength / cols);
        if (mark.reply) total += Math.max(mark.reply.lines, Math.ceil(mark.reply.cells / cols));
      }
      if (!landmarks.some(mark => mark.reply)) total = 0;
    }
    const page = Math.max(1, screen.page);
    const estimate = Math.max(0, total - page);
    above = reading ? Math.max(1, above - delta) : 0;
    if (heading !== screen.heading) {
      heading = screen.heading;
      const prefix = normalizeQuestion(heading.replace(/…\s*$/u, ""));
      current = -1;
      // A truncated or repeated prompt must identify exactly one question.
      if (prefix) for (let i = 0; i < landmarks.length; i++) {
        if (!landmarks[i]!.prefix.startsWith(prefix)) continue;
        if (current >= 0) { current = -1; break; }
        current = i;
      }
      if (reading && current >= 0 && estimate) {
        const min = estimate - (landmarks[current + 1]?.start ?? total);
        const max = estimate - landmarks[current]!.start;
        above = Math.max(1, min, Math.min(above, max));
      }
    }
    const atStart = reading && !heading && /^\s*>_ OpenAI Codex/.test(terminal.buffer.active.getLine(1)?.translateToString(true, 0, 24) ?? "");
    if (atStart) above = estimate || Math.max(page, above);
    // Without an index the extent is only the observed span. Leave a page
    // above it for scrolling further until the native start is visible.
    const range = estimate > 0 && above <= estimate ? estimate : Math.max(page * 3, above + page);
    const label = current >= 0 ? `Question ${current + 1} / ${landmarks.length}` : "";
    const hint = !reading ? "Latest" : atStart ? "Start" : estimate && current >= 0 && above <= estimate ?
      `≈${Math.min(99, Math.round(100 * (1 - above / range)))}%` : "Reading history";
    return { range, page, offset: atStart ? 0 : range - above, label: label ? hint + " · " + label : hint };
  }

  return {
    index, position, ensureIndex, canScroll: () => !!view(),
    get pendingRows() { return steps; },
    moved(rows: number) { steps += rows; },
    reset() {
      request?.abort();
      request = undefined;
      reading = false;
      heading = "";
      current = -1;
      cols = total = steps = above = retryAfter = 0;
      landmarks = [];
    },
  };
}

export function attachTerminalScrollbar(terminal: Terminal, options: {
  load?: (signal: AbortSignal) => Promise<SessionQuestion[]>;
  scrollRows: (rows: number) => void;
  blocked: () => boolean;
}) {
  const host = terminal.element!;
  const track = document.createElement("div");
  const thumb = document.createElement("div");
  track.className = "terminal-history-track";
  track.hidden = true;
  track.tabIndex = 0;
  track.setAttribute("role", "scrollbar");
  track.setAttribute("aria-label", "Session history");
  track.setAttribute("aria-orientation", "vertical");
  host.id ||= "terminal-" + ++nextTerminalId;
  track.setAttribute("aria-controls", host.id);
  track.append(thumb);
  host.after(track);

  const native = options.load && codexRange(terminal, options.load, paint);
  let range = 0, offset = 0, page = 0, label = "";
  let drag: { id: number; start: number; travel: number; range: number } | undefined;
  let seek: { fromBottom: number; until: number } | undefined;
  let frame = 0;

  function cancel() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    seek = undefined;
    if (drag && track.hasPointerCapture(drag.id)) track.releasePointerCapture(drag.id);
    drag = undefined;
  }

  function paint() {
    const b = terminal.buffer.active;
    const local = b.type === "normal";
    if (local && range === b.baseY && offset === b.viewportY && page === terminal.rows && !track.hidden) return;
    const pos = local ? { range: b.baseY, offset: b.viewportY, page: terminal.rows, label: "" } : native?.position();
    if (!pos?.range) {
      if (!track.hidden) { track.hidden = true; cancel(); }
      return;
    }
    if (!track.hidden && range === pos.range && offset === pos.offset && page === pos.page && label === pos.label) return;
    ({ range, offset, page, label } = pos);
    const percent = 100 * offset / range;
    const rounded = offset === range ? 100 : Math.min(99, Math.round(percent));
    track.hidden = false;
    thumb.style.height = (100 * page / (page + range)) + "%";
    track.style.setProperty("--history-position", percent + "%");
    thumb.style.transform = `translateY(-${percent}%)`;
    track.setAttribute("aria-valuenow", String(rounded));
    track.setAttribute("aria-valuetext", label || `${rounded}% · ${range - offset} rows to latest`);
    // Continue a large native drag only as the CLI paints new positions.
    // No timer or outstanding scroll queue after the gesture settles.
    if (seek && !frame && !local && (drag || performance.now() < seek.until)) {
      if (Math.abs(range - offset - seek.fromBottom) < 1) seek = undefined;
      else frame = requestAnimationFrame(move);
    }
  }

  function scrollTo(target: number) {
    if (track.hidden) return;
    const line = clamp(Math.round(target), range);
    if (terminal.buffer.active.type === "normal") terminal.scrollToLine(line);
    else if (!options.blocked() && native?.canScroll()) {
      // At the end of a drag, let the native follow hint confirm arrival.
      // A few extra wrapped rows can outlast the estimate. The wheel adapter
      // caps each batch and Codex itself clamps it at the latest message.
      // A pointer can move again before the previous batch has painted.
      const rows = line - clamp(offset + native.pendingRows, range);
      const toLatest = seek?.fromBottom === 0 && rows > 0;
      options.scrollRows(toLatest ? Math.max(page, rows) : rows);
    } else cancel();
  }

  function move() {
    frame = 0;
    if (seek) scrollTo(range - seek.fromBottom);
  }

  track.onpointerenter = () => { if (terminal.buffer.active.type === "alternate") native?.ensureIndex(); };
  track.onwheel = event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !event.deltaY) return;
    event.preventDefault();
    cancel();
    const scale = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? page :
      event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 1 : terminal.rows / track.clientHeight;
    scrollTo(offset + event.deltaY * scale);
  };
  track.onpointerdown = event => {
    if (event.button || !event.isPrimary || drag) return;
    event.preventDefault();
    cancel();
    const rect = thumb.getBoundingClientRect();
    const travel = track.clientHeight - rect.height;
    if (travel <= 0) return;
    if (event.clientY < rect.top || event.clientY > rect.bottom) {
      scrollTo(offset + (event.clientY < rect.top ? -page : page));
      return;
    }
    track.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, start: event.clientY - travel * offset / range, travel, range };
  };
  track.onpointermove = event => {
    if (!drag || drag.id !== event.pointerId) return;
    const ratio = clamp((event.clientY - drag.start) / drag.travel, 1);
    seek = { fromBottom: (1 - ratio) * drag.range, until: performance.now() + 160 };
    if (!frame) frame = requestAnimationFrame(move);
  };
  track.onpointerup = event => { if (drag?.id === event.pointerId) drag = undefined; };
  track.onpointercancel = cancel;
  track.onkeydown = event => {
    const dest: Record<string, number> = { ArrowUp: offset - 1, ArrowDown: offset + 1,
      PageUp: offset - page, PageDown: offset + page, Home: 0, End: range };
    if (dest[event.key] === undefined) return;
    event.preventDefault();
    cancel();
    scrollTo(dest[event.key]!);
  };
  const rendered = terminal.onRender(({ start, end }) => {
    if (terminal.buffer.active.type === "normal" || !start || end >= terminal.rows - 9) paint();
  });
  const resize = terminal.onResize(cancel);
  const changed = terminal.buffer.onBufferChange(() => { cancel(); track.hidden = true; native?.reset(); });
  return {
    native, cancel,
    dispose() {
      cancel();
      rendered.dispose();
      resize.dispose();
      changed.dispose();
      native?.reset();
      track.remove();
    },
  };
}
