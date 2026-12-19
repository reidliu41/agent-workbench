import type { IBufferLine, IDisposable, Terminal } from "@xterm/xterm";

export interface TerminalTextSelection { text: string; x: number; y: number }
export interface TerminalSelectionBox { left: number; top: number; width: number; height: number }
interface RowSnapshot { cells: string[]; widths: number[]; wrapped: boolean }
interface Region { left: number; right: number; top: number; bottom: number }

function snapshot(line: IBufferLine | undefined, cols: number): RowSnapshot {
  const cells: string[] = [], widths: number[] = [];
  for (let column = 0; column < cols; column++) {
    const cell = line?.getCell(column), width = cell?.getWidth() ?? 1;
    widths.push(width); cells.push(cell?.getChars() || (width ? " " : ""));
  }
  return { cells, widths, wrapped: Boolean(line?.isWrapped) };
}

function regionText(rows: RowSnapshot[], region: Region, cols: number): string {
  const lines: string[] = [];
  for (let row = region.top; row <= region.bottom; row++) {
    const line = rows[row];
    if (!line) continue;
    const left = line.widths[region.left] === 0 ? Math.max(0, region.left - 1) : region.left;
    const text = line.cells.slice(left, region.right).join("").replace(/ +$/u, "");
    if (line.wrapped && region.left === 0 && region.right === cols && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.join("\n");
}

/** Explicit area selection is separate from the CLI's native text/copy gesture. */
export function attachTerminalSelection(terminal: Terminal, onChange: (selection?: TerminalTextSelection) => void,
  onBox: (box?: TerminalSelectionBox) => void, onError: (error?: string) => void, onCopy: (text: string) => void,
  onQuote?: (selection?: TerminalTextSelection) => void) {
  const element = terminal.element!, screen = element.querySelector<HTMLElement>(".xterm-screen")!;
  let gesture: { x: number; y: number; endX: number; endY: number; bounds: DOMRect; cols: number; rows: number; viewport: number; type: string; source: RowSnapshot[] } | undefined;
  let frame: number | undefined, selectingText = false;
  let down: { x: number; y: number } | undefined;
  let nativeRelease: { x: number; y: number; at: number } | undefined;

  function region(): Region | undefined {
    if (!gesture) return;
    const { x, y, endX, endY, bounds, cols, rows } = gesture;
    return {
      left: Math.max(0, Math.min(cols - 1, Math.floor((Math.min(x, endX) - bounds.left) * cols / bounds.width))),
      right: Math.max(1, Math.min(cols, Math.ceil((Math.max(x, endX) - bounds.left) * cols / bounds.width))),
      top: Math.max(0, Math.min(rows - 1, Math.floor((Math.min(y, endY) - bounds.top) * rows / bounds.height))),
      bottom: Math.max(0, Math.min(rows - 1, Math.ceil((Math.max(y, endY) - bounds.top) * rows / bounds.height) - 1)),
    };
  }

  function draw(): void {
    frame = undefined;
    const selected = region();
    if (!gesture || !selected) return;
    const { bounds, cols, rows } = gesture;
    onBox({ left: bounds.left + selected.left * bounds.width / cols, top: bounds.top + selected.top * bounds.height / rows,
      width: (selected.right - selected.left) * bounds.width / cols, height: (selected.bottom - selected.top + 1) * bounds.height / rows });
  }

  function cancel(): void {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined; gesture = undefined;
    onChange(undefined); onBox(undefined); onError(undefined);
  }

  // xterm keeps highlighting the selected cells even after the CLI erases them.
  // Only watch completed selections, never a drag passing through empty space.
  let selectionRender: IDisposable | undefined;
  function stopWatchingSelection(): void {
    selectionRender?.dispose();
    selectionRender = undefined;
  }
  const selectionChange = terminal.onSelectionChange(() => {
    if (!terminal.hasSelection()) stopWatchingSelection();
  });

  // Do not intercept native mouse protocols. Browser-owned selections copy on
  // release, within the trusted mouseup gesture used by HTTP clipboard fallback.
  const textDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    if (onQuote) {
      nativeRelease = undefined;
      down = { x: event.clientX, y: event.clientY };
      onQuote();
    }
    const mac = /Mac/.test(navigator.platform);
    selectingText = terminal.modes.mouseTrackingMode === "none" || !mac && event.shiftKey || Boolean(mac && event.altKey && terminal.options.macOptionClickForcesSelection);
    if (selectingText) stopWatchingSelection();
  };
  const textUp = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const x = event.clientX, y = event.clientY;
    if (down && !selectingText && Math.hypot(x - down.x, y - down.y) > 4) {
      nativeRelease = { x, y, at: performance.now() };
    }
    down = undefined;
    if (!selectingText) return;
    selectingText = false;
    if (!terminal.hasSelection()) return;
    const text = terminal.getSelection();
    if (!text.trim()) {
      terminal.clearSelection();
      return;
    }
    onCopy(text);
    onQuote?.({ text, x, y });
    selectionRender = terminal.onRender(({ start, end }) => {
      const range = terminal.getSelectionPosition();
      if (!range) return stopWatchingSelection();
      const top = terminal.buffer.active.viewportY;
      if (range.end.y < top + start || range.start.y > top + end) return;
      // Avoid re-reading long scrollback selections on every frame of live output.
      if (range.start.y < top || range.end.y >= top + terminal.rows) return;
      if (!terminal.getSelection().trim()) terminal.clearSelection();
    });
  };
  element.addEventListener("mousedown", textDown, true);
  document.addEventListener("mouseup", textUp);

  return {
    // Some CLIs own mouse selection and emit the selected text via OSC 52.
    // Associate it only with a recent drag in this terminal, never a clipboard read.
    nativeCopy(text: string) {
      const end = nativeRelease;
      nativeRelease = undefined;
      if (end && performance.now() - end.at < 1500 && text.trim()) onQuote?.({ text, x: end.x, y: end.y });
    },
    start(x: number, y: number): void {
      cancel(); terminal.clearSelection();
      const bounds = screen.getBoundingClientRect(), buffer = terminal.buffer.active;
      if (!bounds.width || !bounds.height) return;
      gesture = { x, y, endX: x, endY: y, bounds, cols: terminal.cols, rows: terminal.rows, viewport: buffer.viewportY, type: buffer.type,
        source: Array.from({ length: terminal.rows }, (_, row) => snapshot(buffer.getLine(buffer.viewportY + row), terminal.cols)) };
    },
    move(x: number, y: number): void {
      if (!gesture) return;
      gesture.endX = x; gesture.endY = y;
      if (frame === undefined) frame = requestAnimationFrame(draw);
    },
    finish(x: number, y: number): boolean {
      if (!gesture) return false;
      gesture.endX = x; gesture.endY = y;
      if (frame !== undefined) cancelAnimationFrame(frame);
      draw();
      const current = gesture, selected = region()!, buffer = terminal.buffer.active;
      gesture = undefined;
      const fail = (message: string) => { onBox(undefined); onError(message); return false; };
      if (Math.abs(x - current.x) < 4 || Math.abs(y - current.y) < 4) return fail("Drag a box around the commands you want to run.");
      const text = regionText(current.source, selected, current.cols);
      if (!text.trim()) return fail("The box contains no text. Draw around the commands.");
      if (terminal.cols !== current.cols || terminal.rows !== current.rows || buffer.type !== current.type || buffer.viewportY !== current.viewport) return fail("The terminal moved while selecting. Draw the box again.");
      const latest = Array.from({ length: terminal.rows }, (_, row) => snapshot(buffer.getLine(buffer.viewportY + row), terminal.cols));
      if (regionText(latest, selected, current.cols) !== text) return fail("The selected output changed. Draw the box again.");
      onError(undefined); onChange({ text, x, y });
      return true;
    },
    cancel,
    dispose(): void {
      if (frame !== undefined) cancelAnimationFrame(frame);
      gesture = undefined;
      stopWatchingSelection();
      selectionChange.dispose();
      element.removeEventListener("mousedown", textDown, true);
      document.removeEventListener("mouseup", textUp);
    },
  };
}
