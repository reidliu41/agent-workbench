import type { Terminal } from "@xterm/xterm";

function isAsciiControlOnly(value: string): boolean {
  if (!value) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code > 0x1f && code !== 0x7f) return false;
  }
  return true;
}

export function terminalInputTraceEnabled(): boolean {
  return new URLSearchParams(window.location.search).get("inputDebug") === "1";
}

/** Opt-in, bounded metadata only. Never store text, key characters, URLs or session IDs. */
export function attachTerminalInputTrace(terminal: Terminal, channel: "terminal" | "shell") {
  if (!terminalInputTraceEnabled()) return undefined;
  const element = terminal.element,
    textarea = terminal.textarea;
  const started = performance.now(),
    events: Record<string, unknown>[] = [];
  const keys = new Set([
    "Alt",
    "Meta",
    "Control",
    "Shift",
    "Fn",
    "FnLock",
    "Process",
    "Unidentified",
    "Dead",
    "Enter",
    "Backspace",
    "Escape",
    "Tab",
  ]);
  let lastSent: string | undefined,
    disposed = false;
  function targetKind(target: EventTarget | null): string {
    if (target === textarea) return "terminal-input";
    if (target === window) return "window";
    if (target === document) return "document";
    if (target === document.body) return "body";
    if (target instanceof HTMLElement) {
      if (target.matches("input, textarea, select, [contenteditable=true]")) return "other-input";
      if (target.closest("button, [role=button]")) return "button";
      if (element?.contains(target)) return "terminal-surface";
    }
    return "other";
  }
  function record(type: string, details: Record<string, unknown> = {}): void {
    if (disposed) return;
    if (events.length === 320) events.shift();
    events.push({
      ms: Math.round(performance.now() - started),
      type,
      focus: targetKind(document.activeElement),
      pageFocused: document.hasFocus(),
      visible: !document.hidden,
      valueLength: textarea?.value.length ?? 0,
      selectionLength: textarea ? Math.abs(textarea.selectionEnd - textarea.selectionStart) : 0,
      ...details,
    });
  }
  const observe = (event: Event) => {
    const details: Record<string, unknown> = {
      target: targetKind(event.target),
      trusted: event.isTrusted,
    };
    if (event instanceof KeyboardEvent) {
      // Even physical key codes can disclose typed text. Retain only OS/IME controls.
      if (event.target !== textarea && !["Alt", "Meta", "Fn", "FnLock"].includes(event.key)) return;
      details.key = keys.has(event.key) ? event.key : "text-key";
      details.side = event.location;
      details.imeKey = event.keyCode === 229;
      details.isComposing = event.isComposing;
      details.alt = event.altKey;
      details.meta = event.metaKey;
      details.ctrl = event.ctrlKey;
    } else if (event instanceof InputEvent || event instanceof CompositionEvent) {
      if (event.target !== textarea) return;
      details.dataLength = event.data?.length ?? 0;
      details.matchesLastSend = lastSent !== undefined && event.data === lastSent;
      if (event instanceof InputEvent) {
        details.inputType = event.inputType;
        details.isComposing = event.isComposing;
        details.composed = event.composed;
      }
    } else if (event.type.startsWith("pointer") && !element?.contains(event.target as Node)) return;
    record(event.type, details);
  };
  const types = [
    "keydown",
    "keyup",
    "keypress",
    "beforeinput",
    "input",
    "compositionstart",
    "compositionupdate",
    "compositionend",
    "focusin",
    "focusout",
    "pointerdown",
    "pointerup",
  ];
  for (const type of types) document.addEventListener(type, observe, true);
  window.addEventListener("focus", observe);
  window.addEventListener("blur", observe);
  document.addEventListener("visibilitychange", observe);
  const data = terminal.onData((text) => {
    record("send", {
      dataLength: text.length,
      matchesLastSend: lastSent !== undefined && text === lastSent,
      kind: text.startsWith("\x1b")
        ? "escape-sequence"
        : isAsciiControlOnly(text)
          ? "control"
          : "text",
    });
    // Only transiently compare adjacent observations; the report contains no text or hashes.
    lastSent = text.length <= 65536 ? text : undefined;
  });
  record("start");
  return {
    record: (decision: string) => record(`guard:${decision}`),
    read: () =>
      JSON.stringify({ format: "terminal-input-v3", channel, events: [...events] }, null, 2),
    dispose() {
      disposed = true;
      lastSent = undefined;
      events.length = 0;
      data.dispose();
      for (const type of types) document.removeEventListener(type, observe, true);
      window.removeEventListener("focus", observe);
      window.removeEventListener("blur", observe);
      document.removeEventListener("visibilitychange", observe);
    },
  };
}
