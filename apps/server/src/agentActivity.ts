import type { ActivityState } from "@agent-workbench/protocol";
import type { IDisposable, Terminal } from "@xterm/headless";

// Use the native live status line, not terminal traffic: typing, repainting,
// scrolling and an idle CLI process do not mean that an agent is working.
const workingLine = /^\s*[•●·⋅*✶✻✽✢✳✺⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+[^\n]*\besc(?:ape)?\s+to\s+(?:interrupt|cancel)\b/i;
const approvalLine = /^\s*(?:Would you like to (?:run|make|allow)|Do you want to proceed\?|[❯›>]\s*\d+\.\s*(?:Yes|Allow|Approve)\b)/i;

const finishedLine = /^\s*[✻✶✽✢✳✺]\s+.{1,50} for \d[^\n]{0,30}· done(?: \d{1,2}:\d{2}(?: [AP]M)?)?\s*$/i;
const codexFinishedLine = /^\s*[▸•]\s+Worked for (?:\d+[hms]\s*){1,3}(?:[•·]\s*\d{1,2}:\d{2}(?: [AP]M)?)?\s*$/i;
const questionLine = /^\s*(?:Enter to select · (?:Tab|Space) to |Tab to add notes · Enter to submit|Enter to submit · Esc to cancel)/i;

function latestFinish(lines: string[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (finishedLine.test(line) || codexFinishedLine.test(line)) return line.trim();
  }
}

function screenState(lines: string[], nativeWorking?: () => boolean): ActivityState | "idle" {
  if (lines.some(line => approvalLine.test(line))) return "approval";
  if (nativeWorking ? nativeWorking() : lines.some(line => workingLine.test(line))) return "working";
  return "idle";
}

export function nativeAgentWorking(lines: string[]): boolean {
  return screenState(lines) === "working";
}

/** Output-driven and bounded to the existing screen (at most 80 by 240 cells).
 * There is no history scan, repeating timer, process probe or model request. */
export class AgentActivity {
  private timer?: NodeJS.Timeout;
  private state: ActivityState | "idle" = "idle";
  private disposed = false;
  private codexEvents?: IDisposable;
  private hasCodexState = false;
  private previousFinish?: string;

  constructor(
    private readonly screen: Terminal,
    private readonly changed: (working: boolean) => void,
    private readonly nativeWorking?: () => boolean,
    private readonly transition?: (state: ActivityState | "idle") => void,
  ) {}

  // Codex emits OSC 7501 on state transitions, even when a menu or scrollback
  // hides its progress line. The PTY's parser handles split escape sequences.
  watchCodex(): void {
    this.codexEvents = this.screen.parser.registerOscHandler(7501, data => {
      const state = /^state=(working|idle|done|blocked|error):app=codex(?::|$)/.exec(data)?.[1];
      if (!state) return false;
      this.hasCodexState = true;
      if (this.timer) clearTimeout(this.timer);
      this.timer = undefined;
      if (state === "blocked") this.update(/:kind=(permission|approval)(:|$)/.test(data) ? "approval" : "input");
      else if (state === "working" || state === "idle") this.update(state);
      else this.update(state === "error" ? "failed" : "finished");
      return true;
    });
  }

  output(): void {
    if (this.disposed || this.hasCodexState || this.timer) return;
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
      // Reuse the same screen pass. A disappearing spinner, a menu or an
      // idle process alone never confirms that the last turn succeeded.
      const state = screenState(lines, this.nativeWorking);
      if (state !== "idle" || !this.transition) {
        if (this.transition && state === "working" && this.state !== "working") this.previousFinish = latestFinish(lines);
        this.update(state);
        return;
      }
      // Only interpret a new footer following a live turn. Old completion
      // markers remain visible when a later turn is interrupted.
      if (lines.some(line => questionLine.test(line))) {
        this.update("input");
        return;
      }
      const finish = this.state === "working" ? latestFinish(lines) : undefined;
      this.update(finish && finish !== this.previousFinish ? "finished" : "idle");
    }, 250);
    this.timer.unref();
  }

  dispose(failed = false): void {
    this.disposed = true;
    this.codexEvents?.dispose();
    this.codexEvents = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.update(failed ? "failed" : "idle");
  }

  private update(state: ActivityState | "idle"): void {
    if (state === this.state) return;
    const wasWorking = this.state === "working";
    this.state = state;
    if (wasWorking !== (state === "working")) {
      try {
        this.changed(!wasWorking);
      } catch {
        // Do not allow an activity listener error inside a timer to crash the server.
      }
    }
    try {
      this.transition?.(state);
    } catch {
      // Activity Center failures must never affect the terminal lifecycle.
    }
  }
}
