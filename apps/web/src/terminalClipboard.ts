import type { Terminal } from "@xterm/xterm";
import { copyText } from "./clipboard";

export interface TerminalClipboardState {
  text: string;
  status: "pending" | "copying" | "copied" | "blocked";
}

const maxClipboardBytes = 1024 * 1024;

function decodeClipboardWrite(data: string): string | undefined {
  const separator = data.indexOf(";");
  if (separator < 0 || !/^[cpsq0-7]*$/.test(data.slice(0, separator))) return undefined;
  const encoded = data.slice(separator + 1);
  // OSC 52 reads ('?') must never expose the browser clipboard to a process.
  if (
    encoded.length > Math.ceil(maxClipboardBytes / 3) * 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)
  )
    return undefined;
  try {
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    if (bytes.length > maxClipboardBytes) return undefined;
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function attachTerminalClipboard(
  terminal: Terminal,
  onChange: (state?: TerminalClipboardState) => void,
) {
  let current: TerminalClipboardState | undefined;
  let disposed = false;
  let copying = false;
  let timer: number | undefined;

  function clearTimer(): void {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  }

  function dismiss(): void {
    clearTimer();
    current = undefined;
    if (!disposed) onChange(undefined);
  }

  async function copy(): Promise<void> {
    if (disposed || copying || !current) return;
    clearTimer();
    const request = current;
    copying = true;
    onChange({ ...request, status: "copying" });
    try {
      await copyText(request.text);
      if (!disposed && current === request) {
        onChange({ ...request, status: "copied" });
        timer = window.setTimeout(dismiss, 4000);
      }
    } catch {
      if (!disposed && current === request) onChange({ ...request, status: "blocked" });
    } finally {
      copying = false;
      // Serialize writes so a delayed older copy cannot replace a newer one.
      if (!disposed && current && current !== request && document.hasFocus() && !document.hidden)
        void copy();
    }
  }

  function requestCopy(text: string): void {
    clearTimer();
    current = { text, status: "pending" };
    onChange(current);
    // Mirrored terminals in background tabs must not overwrite the clipboard.
    if (document.hasFocus() && !document.hidden) void copy();
  }

  const handler = terminal.parser.registerOscHandler(52, (data) => {
    const text = decodeClipboardWrite(data);
    if (!disposed && text !== undefined) requestCopy(text);
    return true;
  });

  return {
    copySelection: requestCopy,
    copy: () => {
      void copy();
    },
    dismiss,
    handleKey: (event: KeyboardEvent): boolean => {
      if (
        event.key.toLowerCase() !== "c" ||
        event.altKey ||
        event.isComposing ||
        !(event.ctrlKey || event.metaKey) ||
        !terminal.hasSelection()
      )
        return true;
      event.preventDefault();
      if (event.type === "keydown") requestCopy(terminal.getSelection());
      return false;
    },
    dispose: () => {
      disposed = true;
      clearTimer();
      current = undefined;
      handler.dispose();
    },
  };
}
