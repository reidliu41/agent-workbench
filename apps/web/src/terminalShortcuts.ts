import type { Terminal } from "@xterm/xterm";

export type AgentCommand = "/status" | "/model" | "/models";

export function agentCommands(backend: string): readonly AgentCommand[] {
  if (backend === "opencode") return ["/status", "/models"];
  if (backend === "codex" || backend === "claude") return ["/status", "/model"];
  return [];
}

const historyBanner = /^\s*(?:New(?: activity)? · )?↓ (?:Back to (?:bottom|latest)|Bottom)(?: · esc)?\s*$/i;
// The compact footer can prefix the navigation key with a sentence instead of a middle dot.
const historyFooter = /(?:^|·)\s*(?:Earlier messages available\.\s+)?(?:enter\/)?esc latest\b/i;
const dialogWarning = /esc(?:ape)? (?:to )?cancel|Would you like to run|Do you want to proceed\?/i;
const rule = /^─{3,}\s*$/;

// A native history view can hide the cursor or overlay its follow hint on
// transcript text. Only leave that view on an explicit shortcut or Learn click.
export function codexHistoryVisible(terminal: Terminal): boolean {
  const b = terminal.buffer.active;
  if (!terminal.modes.bracketedPasteMode || b.viewportY !== b.baseY) return false;
  const text = (row: number) => b.getLine(b.baseY + row)?.translateToString(true) ?? "";
  const footer = historyFooter.test(text(terminal.rows - 1));
  if (b.type !== "alternate" && !footer) return false;
  if (/^\s*Find:/.test(text(b.cursorY))) return false;
  for (let y = terminal.rows - 2; y >= Math.max(2, terminal.rows - 8); y--) {
    if (!/^›(?:[ \u2800-\u28ff]|$)/u.test(text(y))) continue;
    const prompt = b.getLine(b.baseY + y);
    // Don't move the caret in a visible draft, even when the cursor is hidden.
    if (text(y).slice(2).trim() && !prompt?.getCell(2)?.isDim()) return false;
    for (let row = Math.max(0, y - 12); row < terminal.rows; row++) {
      if (dialogWarning.test(text(row))) return false;
    }
    return /↓\s*Back to (bottom|latest)\s*·\s*esc\b/i.test(text(y - 2)) &&
      (footer || rule.test(text(y - 1)) || prompt?.getCell(0)?.isBgDefault() === false);
  }
  return false;
}

// The initial check expects an empty prompt. Before Enter, the same
// checks must confirm the exact command echo and a live suggestion.
export function matchesComposer(terminal: Terminal, backend: string, command = "", requested = command): boolean {
  const buffer = terminal.buffer.active;
  if (!terminal.modes.bracketedPasteMode || buffer.viewportY !== buffer.baseY) return false;
  const codexShortcut = backend === "codex" && (requested === "/status" || requested === "/model");
  const liveStatus = codexShortcut && requested === "/status";
  const line = (row: number) => buffer.getLine(buffer.baseY + row);
  const text = (row: number) => line(row)?.translateToString(true) ?? "";
  const nativeHistory = backend === "codex" && (buffer.type === "alternate" ||
    (codexShortcut && historyFooter.test(text(terminal.rows - 1))));
  let y = buffer.cursorY, start = buffer.cursorX - command.length;
  // A hidden cursor may still point into the transcript after a scroll.
  // Only recover a styled, empty composer directly under the follow banner.
  if (codexShortcut && !command && nativeHistory && (start !== 2 || !text(y).startsWith("›") || y < terminal.rows - 8)) {
    if (/^\s*Find:/.test(text(y))) return false;
    for (let row = terminal.rows - 2; row >= Math.max(2, terminal.rows - 8); row--) {
      if (!text(row).startsWith("›")) continue;
      const hint = line(row)?.getCell(2);
      if (!hint?.isDim() || !historyBanner.test(text(row - 2))) return false;
      // A redraw may leave the placeholder with a default background.
      // In that case require the matching navigation footer as well.
      if (hint.isBgDefault() && !rule.test(text(row - 1)) && !historyFooter.test(text(terminal.rows - 1))) return false;
      y = row;
      start = 2;
      break;
    }
  }
  const current = line(y);
  if (!current || y < 1 || y + 1 >= terminal.rows) return false;
  if (start < 1) return false;
  const prefix = current.translateToString(false, 0, start);
  const before = text(y - 1), after = text(y + 1);
  let end = terminal.cols;
  if (backend === "codex") {
    // Some models animate Braille dots across the empty prompt. Ignore
    // decoration only when the cursor is on a dim placeholder, never in a draft.
    const placeholder = !command && current.getCell(start)?.isDim();
    // When the terminal does not report its background, Codex draws rules
    // around the same composer instead of using a shaded band.
    const ruled = rule.test(before) && rule.test(after);
    if (placeholder) {
      if (!/^›[ \u2800-\u28ff]$/u.test(prefix) || (!ruled && /[^ \u2800-\u28ff]/u.test(before + after))) return false;
    } else if (prefix !== "› " || (!ruled && (before.trim() || after.trim()))) return false;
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
    if (dialogWarning.test(value)) return false;
    if (!liveStatus && /esc(?:ape)? (?:to )?interrupt|tab to queue/i.test(value)) return false;
    // Fullscreen Codex keeps its live composer while reading older turns.
    // Its footer stays on screen even after the slash command is echoed.
    if (/esc(?:ape)? (?:to )?latest|Back to (?:bottom|latest)/i.test(value)) {
      // A transcript can itself discuss "Back to bottom". Only the native
      // banner and footer around the verified prompt describe its state.
      const historyHint = (codexShortcut && row < y - 2) || nativeHistory &&
        (row === y - 2 && historyBanner.test(value) ||
          row > y && historyFooter.test(value));
      if (!historyHint) return false;
    }
    if (command && backend === "claude") {
      // Claude puts suggestions above the editor in fullscreen and just
      // below its bottom rule in the scrolling renderer. Ignore past prompts.
      if ((row < y || row === y + 2) && /^  ❯\s+(\S+)\s{2,}\S/.exec(value)?.[1] === command) suggested = true;
    } else if (codexShortcut && command && row < y) {
      // A previous user turn can also contain just the slash command.
      if (/^› +(\/\S+) {2,}\S/.exec(value)?.[1] === command) suggested = true;
    } else if (command && row < y) {
      const item = value.trimStart();
      // Plain output mentioning the same command isn't a menu match.
      if (item.startsWith(prefix.trim()) && item.slice(1).trimStart().split(/\s+/, 1)[0] === command) suggested = true;
    }
  }
  // Wait for the CLI's command menu as well as the exact input echo.
  return !command || suggested;
}
