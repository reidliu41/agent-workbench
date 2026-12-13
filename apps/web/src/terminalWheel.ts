import type { Terminal } from "@xterm/xterm";

const maxStepsPerFrame = 24;
const gestureGapMs = 160;

// xterm 6 emits just one mouse report per DOM wheel event, even when the
// event represents many rows. Preserve distance, and send one batch per frame.
export function attachTerminalWheel(
  terminal: Terminal,
  options: {
    enabled: boolean;
    onInput: (data: string) => void;
    onIntent: () => void;
  },
) {
  let disposed = false;
  let frame: number | undefined;
  let pendingRows = 0;
  let direction = 0;
  let lastEventAt = 0;
  let rowHeight: number | undefined;
  let pointer: { x: number; y: number } | undefined;
  let replay: WheelEvent | undefined;
  let repeat = 0;

  function enabled(): boolean {
    return (
      options.enabled &&
      terminal.buffer.active.type === "alternate" &&
      !["none", "x10"].includes(terminal.modes.mouseTrackingMode)
    );
  }

  function reset(): void {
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
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    const count = Math.min(maxStepsPerFrame, Math.trunc(Math.abs(pendingRows)));
    if (!count || !pointer) return;
    const delta = Math.sign(pendingRows);
    pendingRows %= 1;
    const element = terminal.element;
    if (!enabled() || !element?.clientWidth || !element.clientHeight) {
      reset();
      return;
    }
    // Let xterm encode its own mouse protocol and coordinates. This works for
    // both SGR and legacy modes without accessing private terminal internals.
    replay = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: pointer.x,
      clientY: pointer.y,
      deltaY: delta,
      deltaMode: WheelEvent.DOM_DELTA_LINE,
    });
    repeat = count;
    try {
      element.dispatchEvent(replay);
    } finally {
      replay = undefined;
      repeat = 0;
    }
  }

  terminal.attachCustomWheelEventHandler((event) => {
    if (disposed || event === replay) return true;
    if (!enabled()) {
      if (options.enabled && event.deltaY) options.onIntent();
      return true;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      flush();
      return true;
    }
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
      rowHeight = height ? height / terminal.rows : (terminal.options.fontSize ?? 13);
    }
    const rows =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? event.deltaY
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? event.deltaY * terminal.rows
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
    consumeInput(data: string): boolean {
      if (
        !replay ||
        !repeat ||
        !data.startsWith("\x1b[") ||
        !/^(?:<\d+;\d+;\d+M|M[\s\S]{3}|\d+;\d+;\d+M)$/.test(data.slice(2))
      ) {
        return false;
      }
      const count = repeat;
      repeat = 0;
      options.onInput(data.repeat(count));
      return true;
    },
    dispose(): void {
      reset();
      disposed = true;
      terminal.attachCustomWheelEventHandler(() => true);
    },
  };
}
