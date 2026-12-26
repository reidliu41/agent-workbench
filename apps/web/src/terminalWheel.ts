import type { Terminal } from "@xterm/xterm";
import { startTouchMotion, TouchHistory } from "./terminalTouchMotion";

const maxStepsPerFrame = 24;
const gestureGapMs = 160;

// Coalesce touch samples in CSS pixels. Slow drags track the finger, while a
// flick can coast for at most one more screen, independent of refresh rate.
function attachTerminalTouch(terminal: Terminal, codex: boolean, mirrorViewport: () => HTMLElement | undefined,
  scroll: (rows: number, x: number, y: number) => void) {
  const element = terminal.element!;
  const history = new TouchHistory();
  const output = codex ? history.watchOutput(terminal) : undefined;
  let coastMs = 420;
  let frame: number | undefined;
  let dragging = false;
  let vertical = false, sent = false;
  let x = 0, y = 0, lastTime = 0, cellHeight = 0;
  let viewport: HTMLElement | undefined;
  let top = 0, maxTop = 0, visibleRows = 0, gridTop = 0;
  const deferred: Element[] = [];
  let speed = 0, pending = 0;
  let released = 0, distance = 0, travelled = 0;
  let waitingUntil = 0;
  let usingPointer = false;
  let motion: ReturnType<typeof startTouchMotion> | null;

  function clearMotion() {
    motion?.dispose();
    motion = undefined;
  }
  function finish() {
    revealRows();
    motion?.finish();
  }

  // During history scrolling a mirrored grid stays against one edge. xterm
  // updates every row, but the browser need only lay out the visible ones.
  function revealRows() {
    if (!deferred.length) return;
    viewport?.removeEventListener("scroll", checkPan);
    for (const row of deferred) row.classList.remove("aw-offscreen");
    deferred.length = 0;
  }
  function checkPan() {
    if (viewport && Math.abs(viewport.scrollTop - top) > 1) reset();
  }
  function deferRows() {
    if (!viewport || deferred.length || visibleRows >= terminal.rows) return;
    const rows = element.querySelector(".xterm-rows")?.children;
    if (!rows || rows.length !== terminal.rows) return;
    const first = top === 0 ? visibleRows : 0;
    const end = first + terminal.rows - visibleRows;
    for (let i = first; i < end; i++) {
      const row = rows[i]!;
      row.classList.add("aw-offscreen");
      deferred.push(row);
    }
    viewport.addEventListener("scroll", checkPan, { passive: true });
  }

  function reset(event?: Event) {
    if (event?.type !== "touchstart" || !element.contains(event.target as Node)) history.clear();
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    clearMotion();
    revealRows();
    viewport = undefined;
    dragging = vertical = sent = usingPointer = false;
    waitingUntil = 0;
    speed = pending = distance = travelled = 0;
  }

  function paint(now: number) {
    frame = undefined;
    // The pane's ResizeObserver already cancels on hide or resize. Avoid
    // forcing a synchronous layout of newly written rows on every frame.
    if (document.hidden || !element.isConnected) return reset();
    if (distance) {
      const t = Math.max(0, (now - released) / coastMs);
      const target = distance * (1 - Math.max(0, 1 - t) ** 3);
      pending += target - travelled;
      travelled = target;
      if (t < 1) frame = window.requestAnimationFrame(paint);
    }
    // Pan the desktop-sized grid first. Only the distance beyond its edge
    // should scroll history, even if we reach the edge mid-swipe.
    // A rounded wheel step leaves a fraction pointing back into the grid.
    // Only pan back when the finger actually reverses direction.
    const rounding = motion && Math.abs(pending) < 1 && pending * speed < 0;
    if (viewport && maxTop > 0 && !rounding) {
      const next = Math.max(0, Math.min(maxTop, top + pending * cellHeight));
      if (next !== top) {
        clearMotion();
        revealRows();
        viewport.scrollTop = next;
        pending -= (next - top) / cellHeight;
        top = next;
        sent = true;
      }
    }
    const last = !dragging && frame === undefined;
    const buffer = terminal.buffer.active;
    const blocked = buffer.type === "normal" && (pending < 0 ? !buffer.viewportY : buffer.viewportY >= buffer.baseY);
    if (pending && !blocked && motion === undefined && !last) {
      motion = startTouchMotion(terminal, codex, cellHeight, pending, history) ?? null;
    }
    const rows = viewport && maxTop > 0 && !motion ? Math.trunc(pending) : Math.round(pending);
    if (!rows) {
      motion?.update(pending, 0);
      if (last) finish();
      return;
    }
    // With pixel tracking, xterm can paint pairs of local rows together.
    // In fullscreen UIs, only batch while waiting for a CLI reply.
    // Never delay the first step or wait indefinitely at a transcript edge.
    if (motion || buffer.type === "alternate") {
      const batchLimit = buffer.type === "normal" ? 2 : maxStepsPerFrame;
      if (now < waitingUntil && Math.abs(rows) < batchLimit) {
        motion?.update(pending, 0);
        frame ??= window.requestAnimationFrame(paint);
        return;
      }
      waitingUntil = now + 32;
    }
    pending -= rows;
    if (blocked) {
      clearMotion();
      if (!dragging) reset();
      return;
    }
    sent = true;
    if (viewport && (dragging || frame !== undefined)) deferRows();
    const steps = Math.max(-maxStepsPerFrame, Math.min(maxStepsPerFrame, rows));
    motion?.update(pending, steps);
    // Codex ignores wheel reports over its heading, composer and footer.
    // Only a recognized transcript has a safe row for the entire gesture.
    scroll(steps, x, motion?.transcriptY === undefined ? y : gridTop - top + motion.transcriptY);
    if (last) finish();
  }

  function start(event: TouchEvent) {
    if (event.touches.length !== 1 || Math.abs((window.visualViewport?.scale ?? 1) - 1) > 0.01) return;
    const bounds = element.querySelector(".xterm-screen")?.getBoundingClientRect();
    if (!bounds?.height) return;
    cellHeight = bounds.height / terminal.rows;
    viewport = mirrorViewport();
    top = viewport?.scrollTop ?? 0;
    gridTop = bounds.top + top;
    if (viewport) {
      maxTop = viewport.scrollHeight - viewport.clientHeight;
      // Include rows that the fractional translation can bring into view.
      visibleRows = Math.ceil(viewport.clientHeight / cellHeight) + 4;
    }
    dragging = true;
    x = event.touches[0]!.clientX;
    y = event.touches[0]!.clientY;
    lastTime = event.timeStamp;
  }

  function track(clientX: number, clientY: number, time: number) {
    const dy = y - clientY;
    if (!vertical) {
      if (Math.max(Math.abs(dy), Math.abs(x - clientX)) < 4) return;
      if (Math.abs(dy) < Math.abs(x - clientX)) return reset();
      vertical = true;
    }
    const dt = Math.max(8, time - lastTime);
    if (dy * speed < 0 || dt > gestureGapMs) {
      speed = waitingUntil = 0;
      pending %= 1;
      if (motion === null) motion = undefined;
    }
    const instantaneous = dy / dt;
    speed = speed ? speed + (instantaneous - speed) * Math.min(1, dt / 45) : instantaneous;
    // Preserve fractional rows and add a little distance only for fast swipes.
    pending += dy / cellHeight * swipeGain();
    x = clientX;
    y = clientY;
    lastTime = time;
    // Send the first row immediately so a remote CLI can start drawing before
    // the next frame. Merge later samples, including direction changes.
    if (!sent) paint(performance.now());
    else if (frame === undefined) frame = window.requestAnimationFrame(paint);
  }

  function swipeGain() {
    return 1 + Math.min(0.4, Math.max(0, Math.abs(speed) - 0.4) * 0.4);
  }

  // Touchmove can be held until the browser's pan threshold. Pointer events
  // deliver the smaller movements too. Use only one source per contact.
  function pointerMove(event: PointerEvent) {
    if (!dragging || !event.isPrimary || event.pointerType !== "touch") return;
    usingPointer = true;
    track(event.clientX, event.clientY, event.timeStamp);
  }
  function pointerCancel() { usingPointer = false; }
  function move(event: TouchEvent) {
    if (!dragging) return;
    if (event.touches.length !== 1) return reset();
    const point = event.touches[0]!;
    if (!usingPointer) track(point.clientX, point.clientY, event.timeStamp);
    if (vertical && event.cancelable) event.preventDefault();
  }

  function end(event: TouchEvent) {
    if (!dragging) return;
    dragging = false;
    if (!sent || event.touches.length || event.timeStamp - lastTime > 70 || Math.abs(speed) < 0.28 ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (frame === undefined) finish();
      return;
    }
    released = performance.now();
    // Continue at the release speed only for scrollback and known transcripts.
    // Keep the old travel for other fullscreen programs and pane panning.
    coastMs = motion ? 480 : 420;
    const velocity = motion ? speed * swipeGain() : speed;
    const limit = Math.min(terminal.rows, 48, viewport ? viewport.clientHeight / cellHeight : Infinity);
    distance = Math.max(-limit, Math.min(limit, velocity * coastMs / (3 * cellHeight)));
    // Land on an actual row, so removing the temporary translation at the
    // end of momentum doesn't move the text back under the reader's finger.
    if (motion) distance = Math.round(pending + distance) - pending;
    if (frame === undefined) frame = window.requestAnimationFrame(paint);
  }

  // A new contact anywhere, including a toolbar tap or a second finger, brakes the fling.
  document.addEventListener("touchstart", reset, { capture: true, passive: true });
  document.addEventListener("visibilitychange", reset);
  element.addEventListener("touchstart", start, { passive: true });
  element.addEventListener("pointermove", pointerMove, { passive: true });
  element.addEventListener("pointercancel", pointerCancel);
  element.addEventListener("touchmove", move, { passive: false });
  element.addEventListener("touchend", end, { passive: true });
  element.addEventListener("touchcancel", reset);
  return {
    reset,
    parsed() { waitingUntil = 0; },
    dispose() {
      output?.dispose();
      reset();
      document.removeEventListener("touchstart", reset, true);
      document.removeEventListener("visibilitychange", reset);
      element.removeEventListener("touchstart", start);
      element.removeEventListener("pointermove", pointerMove);
      element.removeEventListener("pointercancel", pointerCancel);
      element.removeEventListener("touchmove", move);
      element.removeEventListener("touchend", end);
      element.removeEventListener("touchcancel", reset);
    },
  };
}

// xterm 6 emits just one mouse report per DOM wheel event, even when the
// event represents many rows. Preserve distance, and send one batch per frame.
export function attachTerminalWheel(terminal: Terminal, options: {
  enabled: boolean;
  codex?: boolean;
  mirrorViewport?: () => HTMLElement | undefined;
  onInput: (data: string) => void;
  onIntent: () => void;
  onSteps?: (rows: number) => void;
}) {
  let disposed = false;
  let frame: number | undefined;
  let pendingRows = 0;
  let direction = 0;
  let lastEventAt = 0;
  let rowHeight: number | undefined;
  let pointer: { x: number; y: number } | undefined;
  let replay: WheelEvent | undefined;
  let repeat = 0;

  const touch = options.mirrorViewport && attachTerminalTouch(terminal, !!options.codex, options.mirrorViewport, (rows, x, y) => {
    if (terminal.buffer.active.type === "normal") {
      options.onIntent();
      terminal.scrollLines(rows);
    } else if (!["none", "x10"].includes(terminal.modes.mouseTrackingMode)) {
      options.onIntent();
      sendSteps(rows, x, y);
    }
  });

  function enabled(): boolean {
    return options.enabled && terminal.buffer.active.type === "alternate" &&
      !["none", "x10"].includes(terminal.modes.mouseTrackingMode);
  }

  function reset(): void {
    touch?.reset();
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    pendingRows = 0;
    direction = 0;
    lastEventAt = 0;
    rowHeight = undefined;
    pointer = undefined;
  }

  function flush(): void {
    if (disposed || replay) return;
    touch?.reset();
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    const count = Math.min(maxStepsPerFrame, Math.trunc(Math.abs(pendingRows)));
    if (!count || !pointer) return;
    const delta = Math.sign(pendingRows);
    pendingRows %= 1;
    const element = terminal.element;
    if (!enabled() || !element?.clientWidth || !element.clientHeight) { reset(); return; }
    sendSteps(delta * count, pointer.x, pointer.y);
  }

  function sendSteps(rows: number, clientX: number, clientY: number) {
    // Let xterm encode its own mouse protocol and coordinates. This works for
    // both SGR and legacy modes without accessing private terminal internals.
    replay = new WheelEvent("wheel", { bubbles: true, cancelable: true,
      clientX, clientY, deltaY: Math.sign(rows), deltaMode: WheelEvent.DOM_DELTA_LINE });
    repeat = Math.abs(rows);
    try { terminal.element!.dispatchEvent(replay); }
    finally { replay = undefined; repeat = 0; }
  }

  terminal.attachCustomWheelEventHandler((event) => {
    if (disposed || event === replay) return true;
    touch?.reset();
    if (!enabled()) {
      if (options.enabled && event.deltaY) options.onIntent();
      return true;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) { flush(); return true; }
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return false;
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return true;
    const nextDirection = Math.sign(event.deltaY);
    const now = performance.now();
    if (now - lastEventAt > gestureGapMs || nextDirection !== direction) pendingRows = 0;
    direction = nextDirection;
    lastEventAt = now;
    if (!rowHeight) {
      const screen = terminal.element?.querySelector(".xterm-screen");
      const height = screen?.getBoundingClientRect().height;
      rowHeight = height ? height / terminal.rows : terminal.options.fontSize ?? 13;
    }
    const rows = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? event.deltaY * terminal.rows
        : event.deltaY / rowHeight;
    // Bound work to the current frame. No long queue keeps scrolling after the
    // hand stops, and reversing direction replaces any unsent older motion.
    pendingRows = Math.max(-maxStepsPerFrame, Math.min(maxStepsPerFrame, pendingRows + rows));
    pointer = { x: event.clientX, y: event.clientY };
    options.onIntent();
    if (frame === undefined) frame = window.requestAnimationFrame(flush);
    event.preventDefault();
    return false;
  });

  return {
    flush,
    reset,
    parsed: touch?.parsed,
    // A fullscreen app owns its viewport. Use only its current mouse protocol,
    // never arrow keys, Find, Escape or pasted text to move the scrollbar.
    scrollRows(rows: number): void {
      if (disposed || !enabled() || !rows) return;
      const bounds = terminal.element?.querySelector(".xterm-screen")?.getBoundingClientRect();
      if (!bounds?.width || !bounds.height) return;
      reset();
      sendSteps(Math.max(-maxStepsPerFrame, Math.min(maxStepsPerFrame, rows)),
        bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
    },
    consumeInput(data: string): boolean {
      if (!replay || !repeat || !/^\x1b(?:\[<\d+;\d+;\d+M|\[M[\s\S]{3}|\[\d+;\d+;\d+M)$/.test(data)) return false;
      const count = repeat;
      repeat = 0;
      options.onSteps?.(count * Math.sign(replay.deltaY));
      options.onInput(data.repeat(count));
      return true;
    },
    dispose(): void { reset(); touch?.dispose(); disposed = true; terminal.attachCustomWheelEventHandler(() => true); },
  };
}
