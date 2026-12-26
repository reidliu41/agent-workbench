import type { Terminal } from "@xterm/xterm";

// Fullscreen programs have no xterm scrollback. Keep only the immediately
// adjacent rows that actually left this terminal, nearest first. This is
// gesture state, never session storage or extra input to the CLI.
const edgeLimit = 16; // maximum number of rows painted ahead of a reply
const historyLimit = 64; // retained per direction, independent of session length

export class TouchHistory {
  above: HTMLElement[] = [];
  below: HTMLElement[] = [];
  frame: string[] = [];
  private top: HTMLElement[] = [];

  clear() {
    this.above.length = this.below.length = this.frame.length = this.top.length = 0;
  }

  // A live answer can scroll older text away before the first swipe. Only
  // inspect the leading strip when Codex actually repaints it. No timer,
  // layout reads, additional PTY traffic or work on cursor/footer updates.
  watchOutput(terminal: Terminal) {
    const layer = terminal.element?.querySelector<HTMLElement>(".xterm-rows");
    if (!layer) return;
    const size = 8;
    return terminal.onRender(({ start, end }) => {
      if (start > 1 || end < size || terminal.rows < size + 10 || document.hidden ||
          terminal.buffer.active.type !== "alternate" || layer.parentElement?.classList.contains("aw-touch-scrolling")) return;
      const rows = layer.children;
      if (rows.length !== terminal.rows || !rows[0]!.textContent?.startsWith("›")) return;
      if (this.frame[0] === rows[1]!.textContent && this.frame[size - 1] === rows[size]!.textContent) return;
      const next = Array.from({ length: size }, (_, i) => rows[1 + i]!.textContent ?? "");
      const moved = this.top.length ? displacement(this.frame, next, 0, size - 4) : undefined;
      if (moved && next.slice(0, size - moved).some(s => s.trim())) {
        this.above.unshift(...this.top.splice(0, moved).reverse());
        if (this.above.length > historyLimit) this.above.length = historyLimit;
        this.below.length = 0;
      } else this.clear();
      this.frame = next;
      while (this.top.length < size) this.top.push(rows[this.top.length + 1]!.cloneNode(true) as HTMLElement);
    });
  }

  begin(initial: string[]) {
    const prefixOnly = this.top.length > 0;
    if ((!prefixOnly && initial.length !== this.frame.length) || this.frame.some((s, i) => s !== initial[i])) this.clear();
    this.top.length = 0;
    this.frame = initial;
  }
}

// Accept a scroll only when the overlapping text agrees. A cursor blink,
// a streaming reply, or a different CLI screen must not advance the cache.
function displacement(before: string[], after: string[], older: number, newer: number) {
  if (before.every((line, i) => line === after[i])) return 0;
  const limit = Math.min(edgeLimit, before.length - 3, Math.max(older, newer));
  for (let n = 1; n <= limit; n++) {
    let up = n <= older, down = n <= newer;
    for (let i = n; i < before.length && (up || down); i++) {
      if (before[i - n] !== after[i]) up = false;
      if (before[i] !== after[i - n]) down = false;
    }
    if (up !== down) return up ? -n : n;
  }
}

// Move only transcript rows. Never translate an unknown fullscreen UI
// (a menu, approval dialog, etc.) or edit xterm's own row collection.
export function startTouchMotion(terminal: Terminal, codex: boolean, height: number, direction: number, history: TouchHistory) {
  const element = terminal.element!;
  const layer = element.querySelector<HTMLElement>(".xterm-rows");
  const screen = layer?.parentElement;
  if (!layer || !screen || layer.childElementCount !== terminal.rows ||
      terminal.hasSelection() || element.querySelector(".composition-view.active")) return;

  const remote = terminal.buffer.active.type === "alternate";
  const row = (index: number) => layer.children[index] as HTMLElement;
  const text = (index: number) => row(index).textContent ?? "";
  const fixed: HTMLElement[] = [];
  let first = 0, end = terminal.rows;
  if (remote) {
    if (!codex || !terminal.modes.bracketedPasteMode || ["none", "x10"].includes(terminal.modes.mouseTrackingMode)) return;
    let prompt = end - 2;
    while (prompt >= Math.max(6, end - 9) && !/^›(?:\s|[\u2800-\u28ff]|$)/u.test(text(prompt))) prompt--;
    if (prompt < Math.max(6, end - 9)) return;
    const footer = text(end - 1);
    if (/esc (?:to )?(cancel|back)|enter (?:to )?(select|confirm)/i.test(footer)) return;
    const reading = /↓\s*Back to (bottom|latest)/i.test(text(prompt - 2)) || /esc latest/i.test(footer);
    const composer = terminal.buffer.active.getLine(prompt);
    if (!reading && (direction > 0 || (composer?.getCell(0)?.isBgDefault() !== false && !composer?.getCell(2)?.isDim()))) return;
    if (/^›/.test(text(0))) fixed.push(row(first++));
    end = prompt - 2;
    for (let i = end; i < terminal.rows; i++) fixed.push(row(i));
  }

  const readFrame = () => Array.from({ length: end - first }, (_, i) => text(first + i));
  history.begin(remote ? readFrame() : []);
  const { above, below } = history;
  const leavingTop: HTMLElement[] = [], leavingBottom: HTMLElement[] = [];
  let fraction = 0, older = 0, newer = 0, offset = 0;
  let timer: number | undefined, animation: number | undefined;
  let live = true;
  let localTop = terminal.buffer.active.viewportY;
  const capacity = Math.min(edgeLimit, Math.floor((end - first) / 2));
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Only copy the rows a pending wheel batch could push off the screen.
  function capture(target: HTMLElement[], count: number, start: number, step: number) {
    while (target.length < Math.min(count, capacity)) {
      const copy = row(start + step * target.length).cloneNode(true) as HTMLElement;
      copy.classList.remove("aw-offscreen");
      target.push(copy);
    }
  }
  function captureEdges() {
    capture(leavingTop, newer, first, 1);
    capture(leavingBottom, older, end - 1, -1);
  }

  screen.classList.add("aw-touch-scrolling");
  for (const line of fixed) line.classList.add("aw-touch-fixed");
  // A clipped sibling inherits xterm's font and ANSI styles. Its rows
  // never participate in selection, hit testing, or terminal buffer reads.
  const edge = document.createElement("div");
  edge.className = "xterm-rows aw-touch-edge";
  edge.setAttribute("aria-hidden", "true");
  edge.style.letterSpacing = layer.style.letterSpacing;
  edge.style.top = `${first * height}px`;
  edge.style.height = `${(end - first) * height}px`;
  const strip = document.createElement("div");
  edge.append(strip);
  screen.append(edge);

  function draw(pixels: number) {
    offset = Math.round(pixels);
    layer!.style.transform = `translate3d(0,${offset}px,0)`;
    for (const line of fixed) line.style.transform = `translate3d(0,${-offset}px,0)`;
    const source = offset > 0 ? above : below;
    const count = Math.min(source.length, Math.ceil(Math.abs(offset) / height));
    if (strip.childElementCount !== count || (count && strip.firstChild !== source[offset > 0 ? count - 1 : 0])) {
      const rows = source.slice(0, count);
      strip.replaceChildren(...(offset > 0 ? rows.reverse() : rows));
    }
    const y = offset > 0 ? offset - count * height : (end - first) * height + offset;
    strip.style.transform = `translate3d(0,${y}px,0)`;
  }

  function target() {
    const requested = older - newer - fraction;
    const source = requested > 0 ? above : below;
    // Local scrollback is already available, even between xterm paints.
    if (!remote) {
      const buffer = terminal.buffer.active;
      while (source.length < Math.min(Math.ceil(Math.abs(requested)), capacity)) {
        const index = localTop + (requested > 0 ? -1 - source.length : end + source.length);
        const line = buffer.getLine(index);
        if (!line) break;
        const copy = row(0).cloneNode(false) as HTMLElement;
        copy.className = "";
        copy.textContent = line.translateToString(true);
        source.push(copy);
      }
    }
    // On the first visit there's no way to know an unseen line. Allow a
    // sub-row drag, never expose a band of missing rows during the round trip.
    return Math.sign(requested) * Math.min(Math.abs(requested), capacity, source.length + (remote ? 0.5 : 0)) * height;
  }

  // When a previously unseen block finally arrives, use the rows that just
  // left the other edge to spread its movement over successive paints.
  // Cached drags and the local buffer track the finger directly.
  function follow() {
    animation = undefined;
    const goal = target();
    const remaining = goal - offset;
    if (Math.abs(remaining) < 2) return draw(goal);
    draw(offset + remaining * 0.55);
    animation = window.requestAnimationFrame(follow);
  }

  function stopAnimation() {
    if (animation !== undefined) window.cancelAnimationFrame(animation);
    animation = undefined;
  }
  function dispose() {
    if (!live) return;
    live = false;
    render.dispose();
    window.clearTimeout(timer);
    stopAnimation();
    // Cached rows must not keep a detached strip and its siblings alive.
    strip.replaceChildren();
    leavingTop.length = leavingBottom.length = 0;
    edge.remove();
    screen!.classList.remove("aw-touch-scrolling");
    layer!.style.transform = "";
    for (const line of fixed) {
      line.style.transform = "";
      line.classList.remove("aw-touch-fixed");
    }
  }
  function settle() {
    if (!offset || reducedMotion) return dispose();
    render.dispose();
    stopAnimation();
    const start = performance.now(), from = offset;
    const align = (now: number) => {
      const t = Math.max(0, (now - start) / 65);
      if (t >= 1) return dispose();
      draw(from * (1 - t) ** 2);
      animation = window.requestAnimationFrame(align);
    };
    animation = window.requestAnimationFrame(align);
  }

  const render = terminal.onRender(() => {
    if (!older && !newer) return;
    if (terminal.rows !== layer.childElementCount || remote !== (terminal.buffer.active.type === "alternate")) {
      history.clear();
      return dispose();
    }
    let correction = 0;
    if (!remote) {
      localTop = terminal.buffer.active.viewportY;
      older = newer = above.length = below.length = 0;
    } else {
      const current = readFrame();
      const moved = displacement(history.frame, current, older, newer);
      if (moved === 0) return;
      if (moved === undefined || Math.abs(moved) > capacity) {
        history.clear();
        leavingTop.length = leavingBottom.length = 0;
        older = newer = 0;
      } else {
        const count = Math.abs(moved);
        const outgoing = moved < 0 ? below : above;
        (moved < 0 ? above : below).splice(0, count);
        // Reuse the verified overlap if more batches are in flight in the
        // same direction. Only the leading edge changed.
        outgoing.unshift(...(moved < 0 ? leavingBottom : leavingTop).splice(0, count).reverse());
        (moved < 0 ? leavingTop : leavingBottom).length = 0;
        if (outgoing.length > historyLimit) outgoing.length = historyLimit;
        correction = moved * height;
        if (moved < 0) older -= count;
        else newer -= count;
      }
      history.frame = current;
      captureEdges();
    }
    const next = target();
    const current = offset + correction;
    if (timer !== undefined && !older && !newer) {
      draw(next);
      settle();
    } else if (!reducedMotion && correction && Math.abs(current - next) >= height * 0.75) {
      stopAnimation();
      offset = current;
      follow();
    } else draw(next);
  });

  return {
    transcriptY: remote ? (first + end) * height / 2 : undefined,
    update(pending: number, sent: number) {
      if (!live) return;
      fraction = pending;
      if (sent < 0) older -= sent;
      else newer += sent;
      if (sent && remote) captureEdges();
      const next = target();
      if (animation === undefined && Math.round(next) !== offset) draw(next);
    },
    finish() {
      if (!live) return;
      if (!older && !newer) return settle();
      // A boundary may legitimately never redraw.
      timer = window.setTimeout(settle, 240);
    },
    dispose,
  };
}
