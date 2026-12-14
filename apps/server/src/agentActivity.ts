import type { Terminal } from "@xterm/headless";

// Use the native live status line, not terminal traffic: typing, repainting,
// scrolling and an idle CLI process do not mean that an agent is working.
const workingLine = /^\s*[•●·⋅*✶✻✽✢✳✺⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+[^\n]*\besc(?:ape)?\s+to\s+(?:interrupt|cancel)\b/i;
const approvalLine = /^\s*(?:Would you like to (?:run|make|allow)|Do you want to proceed\?|[❯›>]\s*\d+\.\s*(?:Yes|Allow|Approve)\b)/i;

export function nativeAgentWorking(lines: string[]): boolean {
  return !lines.some((line) => approvalLine.test(line)) && lines.some((line) => workingLine.test(line));
}

/** Output-driven and bounded to the existing screen (at most 80 × 240 cells).
 * There is no history scan, repeating timer, process probe or model request. */
export class AgentActivity {
  private timer?: NodeJS.Timeout;
  private working = false;
  private disposed = false;

  constructor(private readonly screen: Terminal, private readonly changed: (working: boolean) => void, private readonly nativeWorking?: () => boolean) {}

  output(): void {
    if (this.disposed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.disposed) return;
      const buffer = this.screen.buffer.active;
      const lines: string[] = [];
      for (let row = 0; row < this.screen.rows; row++) {
        const line = buffer.getLine(buffer.baseY + row);
        if (!line) continue;
        const text = line.translateToString(false);
        if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
        else lines.push(text);
      }
      this.update(this.nativeWorking ? !lines.some((line) => approvalLine.test(line)) && this.nativeWorking() : nativeAgentWorking(lines));
    }, 250);
    this.timer.unref();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.update(false);
  }

  private update(working: boolean): void {
    if (working === this.working) return;
    this.working = working;
    try {
      this.changed(working);
    } catch {
      // Do not allow an activity listener error inside a timer to crash the server.
    }
  }
}
