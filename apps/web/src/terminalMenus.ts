import type { Terminal } from "@xterm/xterm";
import { agentCommands, codexHistoryVisible, matchesComposer, type AgentCommand } from "./terminalShortcuts";
import { claudeTranscriptViewing } from "./nativeClaudeNavigation";

export interface ModelOption {
  name: string;
  detail?: string;
  current: boolean;
  shortcut?: string;
}

export interface ModelMenu {
  kind: "model" | "effort" | "advanced" | "variant";
  title: string;
  options: ModelOption[];
  selected: number;
  sessionKey?: "s" | "\r";
  above: boolean;
  below: boolean;
  inlineEffort?: string;
}

export const supportsModelPreview = (backend: string) => backend === "codex" || backend === "claude";

export type AgentMenu = ModelMenu | { kind: "status" };
export type MenuAction = AgentCommand | "preview-models" | "dismiss-models" |
  { menu: ModelMenu; index: number; chooseVariant?: boolean } |
  { menu: ModelMenu; adjust: 1 | -1 } |
  { menu: ModelMenu; page: 1 | -1 };

const status = { kind: "status" } as const;

// Only inspect a live dialog at the bottom of the terminal. A transcript
// quoting a menu title alone must never be enough to drive the terminal.
export function readAgentMenu(terminal: Terminal, backend: string): AgentMenu | undefined {
  const b = terminal.buffer.active;
  if (b.viewportY !== b.baseY || !terminal.modes.bracketedPasteMode) return;
  // Codex brackets a redraw with CSI ?2026 h/l. Its heading, highlight and
  // key bindings can arrive in separate PTY writes within the same frame.
  if (backend === "codex" && terminal.modes.synchronizedOutputMode) return;
  const line = (row: number) => b.getLine(b.baseY + row);
  const text = (row: number) => line(row)?.translateToString(true).trimEnd() ?? "";
  const rows = Array.from({ length: terminal.rows }, (_, i) => text(i));
  if (backend === "opencode") {
    // A centered OpenCode dialog leaves the conversation visible on both sides.
    for (const [i, row] of rows.entries()) {
      const title = /(?:^| {2})(Status|Search models|Select model|Free models|Select variant) +esc(?:  |$)/i.exec(row);
      if (!title) continue;
      const name = title[1]!;
      // Convert the string offset into a terminal column. Text to the left of
      // the dialog can contain double-width glyphs or surrogate pairs.
      const header = line(i)!;
      const offset = row.indexOf(name, title.index);
      let start = 0;
      for (let units = 0; start < terminal.cols && units < offset; start++) {
        const cell = header.getCell(start);
        if (cell?.getWidth()) units += cell.getChars().length || 1;
      }
      const left = start - (name === "Status" ? 3 : 4);
      const right = start + row.indexOf("esc", offset) - offset + 7;
      const bg = header.getCell(start)?.getBgColor();
      if (left < 0 || right > terminal.cols || bg == null || bg === -1 || header.getCell(left)?.getBgColor() !== bg) continue;
      if (name === "Status") return status;
      const variant = name === "Select variant";
      const options: ModelOption[] = [];
      let selected = -1, group = "";
      for (let j = i + 2; j < rows.length; j++) {
        const block = line(j);
        if (!block || block.getCell(left)?.getBgColor() !== bg) break;
        const label = block.translateToString(true, start, right).trim();
        if (!label) continue;
        if (block.getCell(start)?.isBold()) { group = label; continue; }
        if (block.getCell(left)?.getChars() === "┃") selected = options.length;
        options.push({ name: label, detail: group, current: block.getCell(left + 2)?.getChars() === "▪" });
      }
      // Keep provider setup and empty results native, with a working Esc toggle.
      if (selected < 0 && name !== "Free models") return;
      return { kind: variant ? "variant" : "model", title: name, selected, options,
        above: !variant, below: !variant };
    }
    return;
  }

  const codex = backend === "codex";
  if (!codex && backend !== "claude") return;
  let cursor = b.cursorY;
  if (!codex) {
    // Claude's scrolling renderer leaves blank space below short dialogs.
    while (rows.length && !rows[rows.length - 1]) rows.pop();
  }
  const footer = rows.slice(-4).join(" ").replace(/\s+/g, " ");
  // A quoted status heading plus "esc latest" or "esc to interrupt"
  // must never turn a Status click into an Escape sent to a running task.
  if (codex && rows.some(row => /^\s*>_ Session status\b/.test(row)) &&
    /\besc(?: (?:to )?(?:close|back)\b|$)/i.test(footer.trim())) return status;
  const claudeRule = /^(?:─{3,}|▔{3,})$/;
  if (!codex) {
    // A small terminal may scroll a dialog's title just out of view.
    // Look back only with a live focus marker or the status close hint.
    const statusAt = (i: number) => /^\s*Settings\s+Status\b/.test(text(i)) && claudeRule.test(text(i - 1));
    if (statusAt(cursor)) return status;
    if (b.type === "normal" && cursor === 0 && /←\/→ to switch · Esc to close/i.test(footer)) {
      for (let i = 1; i <= Math.min(80, b.baseY); i++) if (statusAt(-i)) return status;
    }
    if (b.type === "normal" && /^  ❯ \d+\. /.test(rows[cursor] ?? "") && rows.indexOf("  Select model", 1) < 0) {
      const extra = Math.min(8, b.baseY);
      rows.unshift(...Array.from({ length: extra }, (_, i) => text(i - extra)));
      cursor += extra;
    }
  }
  if (codex && !/enter (?:select|default|session)\b.*esc back/i.test(footer)) return;
  const heading = codex ? /^  (Select Model and Effort|Select Reasoning Level for.*|Advanced Reasoning)$/ : /^  Select model$/;
  let top = rows.length - 1;
  while (top >= 0 && !heading.test(rows[top]!)) top--;
  if (top < 0 || (!codex && !claudeRule.test(rows[top - 1] ?? ""))) return;
  const title = rows[top]!.trim();
  const kind = title.startsWith("Advanced") ? "advanced" : title.startsWith("Select Reasoning") ? "effort" : "model";
  const options: ModelOption[] = [];
  let selected = -1;
  const body = rows.slice(top + 1);
  for (const [index, row] of body.entries()) {
    // Codex only prints numeric shortcuts for the first nine models.
    const match = (codex ? /^([› ]) (?:(\d+)\. | {4})(\S.*)$/ : /^  ([❯ ]) (\d+)\. +(\S.*)$/).exec(row);
    if (!match) continue;
    const [name, ...description] = match[3]!.split(/\s{2,}/);
    if (!codex) {
      // On phones Claude wraps descriptions below the model's first line.
      for (let i = index + 1; i < body.length && /^ {8,}\S/.test(body[i]!); i++) description.push(body[i]!.trim());
    }
    if (match[1] !== " ") {
      // On short Claude terminals the footer may be clipped. Verify the
      // focused menu row and the picker-specific hint before accepting it.
      if (!codex) {
        const focused = cursor === top + 1 + index;
        if (rows[top - 1]?.startsWith("─") && !focused) return;
        if (!/Enter to save.*Esc to cancel/i.test(footer) &&
          (!focused || !body[0]?.includes("Your pick is the default"))) return;
      }
      selected = options.length;
    }
    options.push({ name: name!.replace(/ *(?:\(current\)|✔)$/, ""), detail: description.join(" "),
      shortcut: codex ? undefined : match[2],
      current: /(?:\(current\)|✔)$/.test(name!) });
  }
  if (selected < 0) return;
  // Codex can repaint the heading and options before replacing the old
  // footer. Never use a model menu's Enter binding on a reasoning level.
  // In an existing conversation Codex can offer "enter session" instead
  // of "enter default · s session". Follow the live binding in both cases.
  let sessionKey: ModelMenu["sessionKey"];
  if (/\bs (?:session\b|to use this session only)/i.test(footer) ||
    (!codex && !/Enter to save.*Esc to cancel/i.test(footer))) sessionKey = "s";
  else if (codex && /\benter session\b/i.test(footer)) sessionKey = "\r";
  if (codex) {
    const opensSubmenu = kind === "model" || options[selected]!.name.startsWith("More reasoning");
    if (opensSubmenu ? !/enter select/i.test(footer) : !sessionKey) return;
  }
  // Claude exposes only the highlighted model's current effort. A narrow
  // terminal can wrap the adjustment hint or clip the dialog footer.
  const inlineEffort = codex ? undefined : /\b(\w+) effort(?: \(default\))? ←\/→/.exec(body.join(" ").replace(/\s+/g, " "))?.[1];
  return { kind, title: title.endsWith(" for") ? title + " " + rows[top + 1]?.trim() : title,
    inlineEffort,
    options, selected, sessionKey,
    above: body.some(row => /^\s*↑(?: \d+ more)?$/.test(row)),
    below: body.some(row => /^\s*↓(?: \d+ more)?$/.test(row)) };
}

// All actions use the current PTY. Only observe redraws during a shortcut or
// while its menu is open. No catalog polling or separate CLI process.
export function createMenuController(terminal: Terminal, backend: string, options: {
  input: (data: string) => void;
  blocked: (allowWorking: boolean) => boolean;
  onChange: (menu: AgentMenu | undefined) => void;
}) {
  let shown: AgentMenu | undefined;
  const canPreview = supportsModelPreview(backend);
  // Claude keeps the model list open during effort changes. Project that
  // same menu as a second step without submitting the model prematurely.
  function effort(menu: ModelMenu): ModelMenu {
    return { ...menu, kind: "effort", title: "Select effort for " + menu.options[menu.selected]!.name };
  }
  function read() {
    const menu = readAgentMenu(terminal, backend);
    if (menu?.kind === "model" && menu.inlineEffort && shown?.kind === "effort" && shown.inlineEffort) {
      const active = menu.options[menu.selected]!, previous = shown.options[shown.selected]!;
      if (active.shortcut === previous.shortcut && active.name === previous.name) return effort(menu);
    }
    return menu;
  }
  let activeAction: MenuAction | "learn" | undefined;
  const liveStatus = () => backend === "codex" && activeAction === "/status";
  const blocked = () => options.blocked(liveStatus());
  const unavailable = () => liveStatus()
    ? "Status needs an empty Codex prompt. Finish editing or close the current dialog first."
    : "Wait for an idle CLI with an empty prompt, then try again.";
  let redraw: ReturnType<typeof setTimeout> | undefined;
  let recoverUntil = 0;
  function expectCodexPicker() { recoverUntil = performance.now() + 10_000; }
  let pending: { check: (menu: AgentMenu | undefined) => void; cancel: () => void } | undefined;
  function show(menu?: AgentMenu) {
    if (redraw !== undefined) {
      clearTimeout(redraw);
      redraw = undefined;
    }
    if (menu) recoverUntil = 0;
    if (JSON.stringify(menu) === JSON.stringify(shown)) return;
    // A late frame can outlive both the redraw grace period and the input
    // timeout. Allow passive reattachment only for a picker AW was driving.
    if (!menu && backend === "codex" && shown && shown.kind !== "status" && !matchesComposer(terminal, backend)) {
      expectCodexPicker();
    }
    shown = menu;
    options.onChange(menu);
  }
  function parsed() {
    if (!pending && !shown && !recoverUntil) return;
    if (backend === "codex" && terminal.modes.synchronizedOutputMode) return;
    if (!pending && !shown) {
      if (performance.now() >= recoverUntil || matchesComposer(terminal, backend)) {
        recoverUntil = 0;
        return;
      }
      const next = read();
      if (next && next.kind !== "status") show(next);
      return;
    }
    const menu = read();
    // A keyboard transition can repaint the title before the footer. Keep
    // listening through that partial frame, but yield to an unknown dialog.
    if (!menu && !pending && shown && shown.kind !== "status" && canPreview && !matchesComposer(terminal, backend)) {
      redraw ??= setTimeout(() => show(read()), 250);
      return;
    }
    if (!pending || menu) show(menu);
    pending?.check(menu);
  }
  function cancel() { pending?.cancel(); }
  function reset() { cancel(); show(); recoverUntil = 0; }

  // Wait for actual native state transitions, not a sleep followed by Enter.
  function step(data: string, confirmed: (menu?: AgentMenu) => boolean) {
    return new Promise<AgentMenu | undefined>((resolve, reject) => {
      const timeout = setTimeout(() => finish("No confirmation from the CLI. Check the terminal."), 2500);
      function finish(message?: string, menu?: AgentMenu) {
        clearTimeout(timeout);
        pending = undefined;
        if (message !== undefined) reject(new Error(message));
        else resolve(menu);
      }
      pending = {
        cancel: () => finish(""),
        check(menu) {
          if (blocked()) return finish("Command interrupted. Check the CLI input.");
          if (confirmed(menu)) finish(undefined, menu);
        },
      };
      options.input(data);
    });
  }

  async function toggle(command: AgentCommand, menu?: AgentMenu) {
    if (!agentCommands(backend).includes(command)) return;
    const status = command === "/status";
    if (shown && !menu) { show(); return; }
    if (menu) {
      // A reconnect can restore a PTY that already has the model chooser open.
      if (!shown && !status && menu.kind !== "status") { show(menu); return; }
      const closeOnly = status === (menu.kind === "status");
      if (closeOnly && menu.kind === "effort" && menu.inlineEffort) {
        show(readAgentMenu(terminal, backend));
        return;
      }
      // Esc can back up one level (reasoning -> models). Never dismiss
      // another dialog, such as a permission request.
      const kind = menu.kind;
      const back = kind === "effort" || kind === "advanced";
      const next = await step("\x1b", m => m ? m.kind !== kind : (closeOnly && !back) || matchesComposer(terminal, backend, "", command));
      if (closeOnly || next) return;
    }
    if (!matchesComposer(terminal, backend, "", command)) return unavailable();
    await step(command, () => matchesComposer(terminal, backend, command));
    if (blocked() || !matchesComposer(terminal, backend, command)) return "Check the CLI input.";
    if (backend === "codex" && !status) expectCodexPicker();
    await step("\r", m => status ? m?.kind === "status" : m?.kind === "model");
  }

  // Only back out of the live picker we opened. Recheck every parent
  // before sending another Escape, even when leaving Advanced Reasoning.
  async function dismissPreview(menu?: AgentMenu) {
    while (menu && menu.kind !== "status" && menu.kind !== "variant") {
      if (blocked() || JSON.stringify(shown) !== JSON.stringify(menu)) return;
      const kind = menu.kind;
      const parent = kind === "advanced" ? "effort" : "model";
      const root = kind === "model" || !!menu.inlineEffort;
      menu = await step("\x1b", m => m ? m.kind !== kind : root || matchesComposer(terminal, backend));
      if (root || menu?.kind !== parent) return;
    }
  }

  async function choose(action: Exclude<MenuAction, string>, menu?: AgentMenu) {
    if (!menu || menu.kind === "status" || menu.selected < 0 || JSON.stringify(action.menu) !== JSON.stringify(menu)) {
      show(menu);
      return "The list changed. Check the current choices.";
    }
    const arrow = terminal.modes.applicationCursorKeysMode ? "\x1bO" : "\x1b[";
    if ("adjust" in action) {
      if (menu.kind === "effort" && menu.inlineEffort) options.input(arrow + (action.adjust > 0 ? "C" : "D"));
      return;
    }
    if ("page" in action) {
      const down = action.page > 0;
      const data = backend === "codex" ? (down ? "\x1b[6~" : "\x1b[5~")
        : (arrow + (down ? "B" : "A")).repeat(down ? menu.options.length - menu.selected : menu.selected + 1);
      await step(data, m => m?.kind === menu.kind && JSON.stringify(m) !== JSON.stringify(menu));
      return;
    }

    const target = menu.options[action.index];
    if (!target) return;
    const delta = action.index - menu.selected;
    const matches = (m?: AgentMenu): m is ModelMenu => !!m && m.kind === menu.kind &&
      m.options[m.selected]?.name === target.name &&
      (target.shortcut !== undefined ? m.options[m.selected]?.shortcut === target.shortcut :
        m.selected === action.index || !m.options.some((item, i) => i !== m.selected && item.name === target.name));
    if (delta) {
      await step((arrow + (delta > 0 ? "B" : "A")).repeat(Math.abs(delta)), matches);
    }
    const selected = read();
    if (!matches(selected) || blocked()) return "The highlighted option changed. Please choose again.";
    if (selected.kind === "model" && selected.inlineEffort) {
      show(effort(selected));
      return;
    }
    const next = await step(selected.sessionKey ?? "\r", m => m ? m.kind !== selected.kind : matchesComposer(terminal, backend));
    // Codex always waits for an explicit effort choice. Only OpenCode can
    // apply its preselected variant after the model click.
    if (backend !== "opencode" || action.chooseVariant || selected.kind !== "model" || next?.kind !== "variant") return;
    if (JSON.stringify(read()) !== JSON.stringify(next) || blocked()) return;
    await step("\r", m => m?.kind !== next.kind);
  }

  return {
    parsed, cancel, reset,
    // An explicit Learn request can leave a known history view, but never
    // paste into a hidden draft or send Enter based on the old screen.
    async prepareLesson() {
      if (activeAction || shown || blocked()) throw new Error("Finish the current CLI action before asking Learn.");
      activeAction = "learn";
      try {
        const buffer = terminal.buffer.active;
        if (buffer.viewportY < buffer.baseY) terminal.scrollToBottom();
        if (read()) throw new Error("Close the CLI dialog before asking Learn.");
        const reading = () => backend === "codex" ? codexHistoryVisible(terminal)
          : backend === "claude" && claudeTranscriptViewing(terminal);
        if (reading()) {
          // The follow banner can disappear a frame before the editor returns.
          await step(backend === "codex" ? "\x1b[1;5F" : "\x0f",
            menu => !!menu || (!reading() && matchesComposer(terminal, backend)));
        }
        if (blocked() || read() || !matchesComposer(terminal, backend)) {
          throw new Error("Learn could not verify an empty CLI prompt. Finish any draft or close the dialog, then try again.");
        }
      } finally {
        activeAction = undefined;
      }
    },
    // In the Workbench picker, Enter and a click have the same scope.
    // Leave a manually opened native /model menu's bindings untouched.
    enterKey() {
      if (!canPreview || !shown || shown.kind === "status") return "\r";
      if (activeAction || blocked() || JSON.stringify(read()) !== JSON.stringify(shown)) return;
      if (shown.kind === "model" && shown.inlineEffort) {
        show(effort(shown));
        return;
      }
      return shown.sessionKey ?? "\r";
    },
    navigationKey(data: string) {
      if (shown?.kind !== "effort" || !shown.inlineEffort) return data;
      if (data === "\x1b" || data === "\x1b[27u") {
        show(readAgentMenu(terminal, backend));
        return;
      }
      // On the second step ↑/↓ adjust effort instead of changing models.
      if (/^\x1b[\[O][AB]$/.test(data)) return data.slice(0, 2) + (data.endsWith("A") ? "D" : "C");
      return data;
    },
    async run(action: MenuAction) {
      if (activeAction) return "Wait for the current shortcut to finish.";
      activeAction = action;
      try {
        if (blocked()) return unavailable();
        // Local scrollback hides the live prompt. Reveal it on an explicit
        // shortcut only. Hover and native transcript scrolling stay in place.
        if (action === "/status" || action === "/model" || action === "/models") {
          const buffer = terminal.buffer.active;
          if (buffer.viewportY < buffer.baseY) terminal.scrollToBottom();
          // Accepted Find results suppress slash-command suggestions. End
          // only that view, then recheck the live composer before typing.
          const findResult = () => /^\s*Find · .*esc latest\b/i.test(buffer.getLine(terminal.rows - 1)?.translateToString(true) ?? "");
          if (backend === "codex" && buffer.type === "alternate" && terminal.modes.bracketedPasteMode && findResult()) {
            await step("\x1b[1;5F", () => !findResult());
          } else if (backend === "codex" && !matchesComposer(terminal, backend, "", action) && codexHistoryVisible(terminal)) {
            // Ctrl+End restores the real prompt without sending an interrupt.
            // toggle() must still verify an empty composer and the live echo.
            await step("\x1b[1;5F", () => !codexHistoryVisible(terminal));
          }
        }
        const menu = read();
        if (action === "preview-models") {
          if (canPreview && !shown && !menu) return await toggle("/model");
          return;
        }
        if (action === "dismiss-models") {
          if (canPreview) await dismissPreview(menu);
          return;
        }
        return await (typeof action === "string" ? toggle(action, menu) : choose(action, menu));
      } catch (error) {
        return error instanceof Error ? error.message || undefined : "Check the CLI input.";
      } finally {
        activeAction = undefined;
        if (shown) show(read());
      }
    },
  };
}
