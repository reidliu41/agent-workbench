import type { Terminal } from "@xterm/xterm";

export type AgentCommand = "/status" | "/model" | "/models";

export function agentCommands(backend: string): readonly AgentCommand[] {
  if (backend === "opencode") return ["/status", "/models"];
  if (backend === "codex" || backend === "claude") return ["/status", "/model"];
  return [];
}

// Inspect the live composer only on a shortcut request. A prompt-looking
// line in the transcript, a selection dialog or a multiline draft isn't idle.
export function matchesComposer(terminal: Terminal, backend: string, command = ""): boolean {
  const buffer = terminal.buffer.active;
  if (!terminal.modes.bracketedPasteMode || buffer.viewportY !== buffer.baseY) return false;
  const y = buffer.cursorY;
  const line = (row: number) => buffer.getLine(buffer.baseY + row);
  const text = (row: number) => line(row)?.translateToString(true) ?? "";
  const current = line(y);
  if (!current || y < 1 || y + 1 >= terminal.rows) return false;
  const start = buffer.cursorX - command.length;
  if (start < 1) return false;
  const prefix = current.translateToString(false, 0, start);
  const before = text(y - 1), after = text(y + 1);
  let end = terminal.cols;
  if (backend === "codex") {
    // Some models animate Braille dots across the empty prompt. Ignore
    // decoration only when the cursor is on a dim placeholder, never in a draft.
    const placeholder = !command && current.getCell(start)?.isDim();
    if (placeholder) {
      if (!/^›[ \u2800-\u28ff]$/u.test(prefix) || /[^ \u2800-\u28ff]/u.test(before + after)) return false;
    } else if (prefix !== "› " || before.trim() || after.trim()) return false;
    // A blank line above a multiline draft still has the prompt background below it.
    const bg = current.getCell(start)?.getBgColor();
    if (bg !== -1 && line(y + 2)?.getCell(start)?.getBgColor() === bg) return false;
  } else if (backend === "claude") {
    if (!/^❯\s$/u.test(prefix) || !/^─{3}/.test(before) || !/^─{3}/.test(after)) return false;
  } else if (backend === "opencode") {
    if (!/^\s*┃ {1,2}$/.test(prefix)) return false;
    // The OpenCode sidebar can share the same rows as the input box.
    const bg = current.getCell(start)?.getBgColor();
    end = start;
    while (end < terminal.cols && current.getCell(end)?.getBgColor() === bg) end++;
    const edge = prefix.indexOf("┃");
    if (text(y + 3)[edge] !== "╹" || (!command && text(y - 2)[edge] === "┃")) return false;
    // OpenCode's ! mode uses the same empty editor but runs shell commands.
    const mode = line(y + 2)?.translateToString(true, edge + 1, end).trim();
    if (!mode || /^Shell\b/i.test(mode)) return false;
    for (const row of [y - 1, y + 1]) {
      if (line(row)?.translateToString(true, edge, end).trimEnd() !== "┃") return false;
    }
  } else return false;

  const content = current.translateToString(true, start, end).trimEnd();
  if (command) {
    if (content !== command) return false;
  } else if (content) {
    const hint = backend === "codex" && current.getCell(start)?.isDim()
      || backend === "opencode" && /^Ask anything…/.test(content) && current.getCell(start)?.getFgColor() !== current.getCell(start - 1)?.getFgColor();
    if (!hint) return false;
  }

  let suggested = false;
  for (let row = Math.max(0, y - 12); row < terminal.rows; row++) {
    const value = text(row);
    if (/esc(?:ape)? (?:to )?(?:interrupt|cancel)|tab to queue|Would you like to run|Do you want to proceed\?/i.test(value)) return false;
    // Fullscreen Codex keeps its live composer while reading older turns.
    // Its footer stays on screen even after the slash command is echoed.
    if (/esc(?:ape)? (?:to )?latest|Back to (?:bottom|latest)/i.test(value)) {
      const historyHint = backend === "codex" && buffer.type === "alternate" &&
        (row === y - 2 && /^\s*↓ Back to (?:bottom|latest) · esc\s*$/i.test(value) ||
          row > y && /^\s*(?:enter\/)?esc latest\b/i.test(value));
      if (!historyHint) return false;
    }
    if (command && backend === "claude") {
      // Claude puts suggestions above the editor in fullscreen and just
      // below its bottom rule in the scrolling renderer. Ignore past prompts.
      if ((row < y || row === y + 2) && /^  ❯\s+(\S+)\s{2,}\S/.exec(value)?.[1] === command) suggested = true;
    } else if (command && row < y) {
      const item = value.trimStart();
      // Plain output mentioning the same command isn't a menu match.
      if (item.startsWith(prefix.trim()) && item.slice(1).trimStart().split(/\s+/, 1)[0] === command) suggested = true;
    }
  }
  // Wait for the CLI's command menu as well as the exact input echo.
  return !command || suggested;
}
