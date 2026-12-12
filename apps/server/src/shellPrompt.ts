import type { IMarker, Terminal } from "@xterm/headless";

/** Track a known empty prompt, including when Readline erases a draft without
 * re-enabling bracketed paste (Ctrl+U, Backspace and cursor-only edits). */
export class ShellPromptReadiness {
  private fresh = false;
  private awaitingPrompt = true;
  private baseline?: { marker: IMarker; column: number; lines: string[] };

  constructor(private readonly screen: Terminal) {
    screen.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
      if (params.includes(2004) && this.awaitingPrompt) { this.fresh = true; this.awaitingPrompt = false; }
      return false;
    });
    screen.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
      if (params.includes(2004)) { this.fresh = false; this.awaitingPrompt = true; }
      return false;
    });
    screen.onWriteParsed(() => {
      if (!this.fresh || !this.canPaste()) return;
      this.baseline?.marker.dispose();
      const marker = screen.registerMarker(0);
      this.baseline = marker ? { marker, column: screen.buffer.active.cursorX, lines: this.tail(marker.line) } : undefined;
    });
  }

  input(data: string): boolean {
    // Focus notifications and terminal query replies do not edit the command.
    if (/^(?:\x1b\[[IO])+$/.test(data) || /^\x1b(?:\[[?>=]?[\d;:]*(?:[cnRt]|\$y)|\][^\x07]*(?:\x07|\x1b\\))$/.test(data)) return false;
    if (!data) return false;
    this.fresh = false;
    return true;
  }

  ready(): boolean {
    if (!this.canPaste()) return false;
    if (this.fresh) return true;
    const { baseline, screen } = this, buffer = screen.buffer.active;
    if (!baseline || baseline.marker.isDisposed || buffer.baseY + buffer.cursorY !== baseline.marker.line || buffer.cursorX !== baseline.column) return false;
    const current = this.tail(baseline.marker.line);
    return current.length === baseline.lines.length && current.every((line, index) => line === baseline.lines[index]);
  }

  private canPaste(): boolean {
    return this.screen.modes.bracketedPasteMode && this.screen.buffer.active.type === "normal";
  }

  private tail(start: number): string[] {
    const buffer = this.screen.buffer.active;
    const lines = Array.from({ length: Math.max(0, buffer.length - start) }, (_, index) => buffer.getLine(start + index)?.translateToString(true) ?? "");
    while (lines.at(-1) === "") lines.pop();
    return lines;
  }
}
