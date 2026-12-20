import type { Terminal } from "@xterm/xterm";

const maxStepsPerFrame = 24;
const gestureGapMs = 160;

// Coalesce touch samples in CSS pixels. Slow drags track the finger, while a
// flick can coast for at most one more screen, independent of refresh rate.
function attachTerminalTouch(terminal: Terminal, mirroring: () => boolean,
  scroll: (rows: number, x: number, y: number) => void) {
  const element = terminal.element!;
  const coastMs = 420;
  let frame: number | undefined;
  let dragging = false;
  let vertical = false, sent = false;
  let x = 0, y = 0, lastTime = 0, cellHeight = 0;
  let speed = 0, pending = 0;
  let released = 0, distance = 0, travelled = 0;

  function reset() {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    dragging = vertical = sent = false;
    speed = pending = distance = travelled = 0;
  }

  function paint(now: number) {
    frame = undefined;
    if (mirroring() || document.hidden || !element.clientHeight) return reset();
    if (distance) {
      const t = Math.max(0, (now - released) / coastMs);
      const target = distance * (1 - Math.max(0, 1 - t) ** 3);
      pending += target - travelled;
      travelled = target;
      if (t < 1) frame = window.requestAnimationFrame(paint);
    }
    const rows = Math.round(pending);
    if (!rows) return;
    pending -= rows;
    const buffer = terminal.buffer.active;
    if (buffer.type === "normal" && (rows < 0 ? !buffer.viewportY : buffer.viewportY >= buffer.baseY)) {
      if (!dragging) reset();
      return;
    }
    sent = true;
    scroll(Math.max(-maxStepsPerFrame, Math.min(maxStepsPerFrame, rows)), x, y);
  }

  function start(event: TouchEvent) {
    if (event.touches.length !== 1 || mirroring() || (window.visualViewport?.scale ?? 1) !== 1) return;
    cellHeight = (element.querySelector(".xterm-screen")?.clientHeight ?? 0) / terminal.rows;
    if (!cellHeight) return;
    dragging = true;
    x = event.touches[0]!.clientX;
    y = event.touches[0]!.clientY;
    lastTime = event.timeStamp;
  }

  function move(event: TouchEvent) {
    if (!dragging) return;
    if (event.touches.length !== 1 || mirroring()) return reset();
    const { clientX, clientY } = event.touches[0]!;
    const dy = y - clientY;
    if (!vertical) {
      if (Math.max(Math.abs(dy), Math.abs(x - clientX)) < 4) return;
      if (Math.abs(dy) < Math.abs(x - clientX)) return reset();
      vertical = true;
    }
    if (event.cancelable) event.preventDefault();
    const dt = Math.max(8, event.timeStamp - lastTime);
    if (dy * speed < 0 || dt > gestureGapMs) speed = pending = 0;
    const instantaneous = dy / dt;
    speed = speed ? speed + (instantaneous - speed) * Math.min(1, dt / 45) : instantaneous;
    // Preserve fractional rows and add a little distance only for fast swipes.
    pending += dy / cellHeight * (1 + Math.min(0.4, Math.max(0, Math.abs(speed) - 0.4) * 0.4));
    x = clientX;
    y = clientY;
    lastTime = event.timeStamp;
    // Send the first row immediately so a remote CLI can start drawing before
    // the next frame. Merge later samples, including direction changes.
    if (!sent) paint(performance.now());
    else if (frame === undefined) frame = window.requestAnimationFrame(paint);
  }

  function end(event: TouchEvent) {
    if (!dragging) return;
    dragging = false;
    if (!sent || event.touches.length || event.timeStamp - lastTime > 70 || Math.abs(speed) < 0.28 ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    released = performance.now();
    const limit = Math.min(terminal.rows, 48);
    distance = Math.max(-limit, Math.min(limit, speed * coastMs / (3 * cellHeight)));
    if (frame === undefined) frame = window.requestAnimationFrame(paint);
  }

  // A new contact anywhere, including a toolbar tap or a second finger, brakes the fling.
  document.addEventListener("touchstart", reset, { capture: true, passive: true });
  document.addEventListener("visibilitychange", reset);
  element.addEventListener("touchstart", start, { passive: true });
  element.addEventListener("touchmove", move, { passive: false });
  element.addEventListener("touchend", end, { passive: true });
  element.addEventListener("touchcancel", reset);
  return {
    reset,
    dispose() {
      reset();
      document.removeEventListener("touchstart", reset, true);
      document.removeEventListener("visibilitychange", reset);
      element.removeEventListener("touchstart", start);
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
  mirroring?: () => boolean;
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

  const touch = options.mirroring && attachTerminalTouch(terminal, options.mirroring, (rows, x, y) => {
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
