import type { Terminal } from "@xterm/xterm";
import { mobile } from "./mobile";

const mobileWord = /^[a-zA-Z]{1,32}$/;
const wordIdleMs = 8000;
const replacementBurstMs = 100;

interface Composition {
  prefix: string;
  suffix: string;
  sentWord?: string;
}
interface PendingComposition extends Composition {
  value: string;
  data: string;
  finalInput: boolean;
}

/** Reconcile browser edits once, through xterm's public input path. Physical
 * terminal shortcuts remain with xterm; it must not also finalize these edits. */
export function createTerminalImeGuard(terminal: Terminal, trace?: (decision: string) => void) {
  const element = terminal.element, textarea = terminal.textarea;
  const view = element?.querySelector<HTMLElement>(".composition-view");
  let composition: Composition | undefined, pending: PendingComposition | undefined;
  let compositionTimer: number | undefined, diffTimer: number | undefined, cleanupTimer: number | undefined;
  let imeDiff: { value: string } | undefined;
  let committedValue: string | undefined;
  let deleting: { word: string; at: number } | undefined;
  let keyEvent: KeyboardEvent | undefined, keyText: string | undefined;
  let ownedFocus = Boolean(textarea && document.activeElement === textarea), nativeFocusStale = false, disposed = false;
  const mac = /Mac/.test(navigator.platform);
  const modifier = (event: KeyboardEvent) => ["Meta", "Alt", "AltGraph", "Control", "Shift", "Fn", "FnLock", "CapsLock"].includes(event.key);
  function browserTextKey(event: KeyboardEvent): boolean {
    const altGraph = event.getModifierState("AltGraph");
    if (event.metaKey || event.ctrlKey && !altGraph || event.altKey && !altGraph && (!mac || terminal.options.macOptionIsMeta)) return false;
    // Accessibility-based dictation can put a whole word/sentence in key while
    // keyCode describes only its first letter. That is text, not a terminal key.
    const textPayload = event.key.length > 1 && (event.keyCode >= 48 && event.keyCode <= 90 || event.keyCode === 32 || /[\s\u0080-\uffff]/u.test(event.key));
    return event.key === "Dead" || [...event.key].length === 1 || textPayload || event.type === "keypress" && event.charCode >= 32;
  }

  // Some cursor cells are zero-width. Desktop IMEs still need an input target
  // with nonzero bounds, including after placeholder drawing or font changes.
  if (textarea) { textarea.style.minWidth = "1px"; textarea.style.minHeight = "1px"; }
  function syncInputPosition(): void {
    const screen = element?.querySelector<HTMLElement>(".xterm-screen"), buffer = terminal.buffer.active;
    if (!textarea || !screen?.clientWidth || !screen.clientHeight) return;
    const row = buffer.baseY + buffer.cursorY - buffer.viewportY;
    if (row < 0 || row >= terminal.rows) return;
    const width = screen.clientWidth / terminal.cols, height = screen.clientHeight / terminal.rows;
    const left = `${Math.min(buffer.cursorX, terminal.cols - 1) * width}px`, top = `${row * height}px`;
    if (composition && view) Object.assign(view.style, {
      left, top, height: `${height}px`, lineHeight: `${height}px`,
      fontFamily: terminal.options.fontFamily, fontSize: `${terminal.options.fontSize}px`,
    });
    Object.assign(textarea.style, { left, top, width: `${Math.max(1, width)}px`, height: `${Math.max(1, height)}px`, lineHeight: `${height}px` });
  }
  function hideComposition(): void { view?.classList.remove("active"); if (view) view.textContent = ""; }
  function clearDiff(): void {
    if (diffTimer !== undefined) window.clearTimeout(diffTimer);
    diffTimer = undefined; imeDiff = undefined;
  }
  function cleanupCommittedValue(): void {
    if (disposed) return;
    if (cleanupTimer !== undefined) {
      if (!mobile) return;
      window.clearTimeout(cleanupTimer);
    }
    // Mixed-language keyboards can select and complete a Latin word on a later
    // keystroke. Keep just that short edit available to the keyboard, never
    // delay sending it to the terminal or keep the rest of the prompt.
    const keepWord = mobile && committedValue && mobileWord.test(committedValue);
    // Wait for the browser's DOM edit; never clear a newer or unfinished edit.
    cleanupTimer = window.setTimeout(() => {
      cleanupTimer = undefined;
      if (!textarea || composition || pending || imeDiff || terminal.options.screenReaderMode) return;
      if (committedValue !== undefined && textarea.value === committedValue) {
        textarea.value = ""; committedValue = ""; deleting = undefined;
      }
    }, keepWord ? wordIdleMs : 0);
  }
  function forgetWord(): void {
    if (!mobile || !textarea || composition || pending || !committedValue || terminal.options.screenReaderMode) return;
    if (textarea.value === committedValue) textarea.value = "";
    committedValue = undefined; deleting = undefined;
  }
  function mobileBackspace(count: number): boolean {
    if (!textarea || !committedValue || composition || pending || terminal.options.screenReaderMode ||
        !mobileWord.test(committedValue) || count > committedValue.length) return false;
    const remaining = committedValue.slice(0, -count);
    // Physical Backspace is handled by xterm before the DOM edit. A software
    // keyboard can instead send only a deleteContentBackward after the edit.
    if (textarea.value !== committedValue && textarea.value !== remaining) return false;
    const at = performance.now();
    const word = deleting && at - deleting.at < replacementBurstMs ? deleting.word : committedValue;
    deleting = remaining ? { word, at } : undefined;
    if (textarea.value !== remaining) textarea.value = remaining;
    committedValue = remaining;
    cleanupCommittedValue();
    return true;
  }
  function insertedText(text: string, value: string, previous?: string, replaced = false): string {
    if (!mobile) return text;
    const erased = deleting;
    deleting = undefined;
    if (!previous || !text || !mobileWord.test(previous)) return text;
    // Some keyboards erase the suffix and immediately insert the full
    // candidate: hig -> h -> hhigh. Others replace that range in one edit.
    // Require the full original word, not just a repeated initial.
    const kept = value.length - text.length;
    const erasedSuffix = erased && performance.now() - erased.at < replacementBurstMs &&
      erased.word.startsWith(previous) && text.startsWith(erased.word) && value === previous + text;
    const replacedSuffix = kept > 0 && kept < previous.length && text.startsWith(previous) &&
      value === previous.slice(0, kept) + text;
    if ((erasedSuffix || replacedSuffix) && textarea?.value === value) {
      textarea.value = text;
      trace?.("mobile-replace-suffix");
      return text.slice(previous.length);
    }
    // A whole-word completion 'hig' -> 'high' only adds 'h'. An ordinary
    // append ('h' + 'high') has no overlap, so keep every letter.
    if (kept < previous.length && value.startsWith(previous) && value.endsWith(text)) {
      trace?.("mobile-word-completion");
      return value.slice(previous.length);
    }
    // A selected Latin preedit can also be replaced with a Chinese candidate.
    // Only mirror an explicit full replacement of the confirmed word.
    if (replaced && text === value && !value.startsWith(previous)) {
      return "\x7f".repeat(previous.length) + text;
    }
    return text;
  }
  const sent = terminal.onData((data) => {
    if (!textarea || !data) return;
    if (mobile && data[0] === "\x7f" && /^\x7f+$/.test(data) && mobileBackspace(data.length)) return;
    if (data.startsWith("\x1b") || (data.length === 1 && /[\x00-\x1f\x7f]/.test(data))) {
      forgetWord();
      return;
    }
    // Uppercase letters/spaces can have both a physical key send and an input
    // event. Only synchronous keyboard sends own the latter notification.
    if (keyEvent?.eventPhase) keyText = (keyText ?? "") + data;
    committedValue = textarea.value;
    cleanupCommittedValue();
  });

  function compositionText(edit: PendingComposition, value: string): string {
    // An empty compositionend cancels preedit; never send its Roman letters.
    if (!edit.data && !edit.finalInput) return "";
    const keptContext = value.startsWith(edit.prefix) && value.endsWith(edit.suffix) && value.length >= edit.prefix.length + edit.suffix.length;
    return (keptContext ? value.slice(edit.prefix.length, value.length - edit.suffix.length) : value) || edit.data;
  }
  function finishComposition(readCurrent = true): void {
    if (!pending) return;
    const edit = pending;
    pending = undefined;
    if (compositionTimer !== undefined) window.clearTimeout(compositionTimer);
    compositionTimer = undefined;
    // When another composition has already started, use this commit's own
    // snapshot rather than accidentally consuming the next preedit.
    const value = readCurrent && textarea ? textarea.value : edit.value;
    const committed = !readCurrent && !edit.finalInput ? edit.data : compositionText(edit, value);
    const text = insertedText(committed, value, edit.sentWord, !edit.prefix && !edit.suffix);
    if (text) { trace?.("commit-composition"); terminal.input(text, true); }
    cleanupCommittedValue();
  }
  function queueComposition(data: string, finalInput = false): void {
    if (!composition || !textarea) return;
    pending = { ...composition, value: textarea.value, data, finalInput };
    composition = undefined; hideComposition();
    compositionTimer = window.setTimeout(() => finishComposition(), 0);
  }
  function flushDiff(): void {
    const edit = imeDiff;
    clearDiff();
    if (!edit || !textarea || composition || pending || edit.value === textarea.value) return;
    const value = textarea.value;
    const text = value.length < edit.value.length ? "\x7f" : value.startsWith(edit.value) ? value.slice(edit.value.length) : value;
    if (text) { trace?.("commit-ime-dom-diff"); terminal.input(text, true); }
  }

  const start = (event: Event) => {
    if (event.target !== textarea || !textarea || terminal.options.screenReaderMode) return;
    event.stopImmediatePropagation();
    finishComposition(false); clearDiff();
    syncInputPosition();
    composition = {
      prefix: textarea.value.slice(0, textarea.selectionStart), suffix: textarea.value.slice(textarea.selectionEnd),
      sentWord: mobile && textarea.value === committedValue ? committedValue : undefined,
    };
    committedValue = undefined; keyText = undefined;
    view?.classList.add("active"); if (view) view.textContent = "";
  };
  const update = (event: Event) => {
    if (event.target !== textarea || terminal.options.screenReaderMode) return;
    event.stopImmediatePropagation();
    if (composition) { if (view) view.textContent = (event as CompositionEvent).data; syncInputPosition(); }
  };
  const end = (event: Event) => {
    if (event.target !== textarea || terminal.options.screenReaderMode) return;
    event.stopImmediatePropagation();
    if (!composition) { trace?.("ignore-orphan-compositionend"); return; }
    // The final input event may follow compositionend. Defer the DOM read,
    // but flush before blur can clear it or another composition can replace it.
    queueComposition((event as CompositionEvent).data);
  };
  const input = (event: Event) => {
    const edit = event as InputEvent;
    if (event.target !== textarea || !textarea || terminal.options.screenReaderMode) return;
    const commit = ["insertText", "insertFromComposition", "insertReplacementText"].includes(edit.inputType);
    if (composition || pending) {
      event.stopImmediatePropagation();
      if (composition && commit && !edit.isComposing && edit.data) queueComposition(edit.data, true);
      if (pending) { pending.value = textarea.value; pending.finalInput = true; }
      return;
    }
    if (mobile && !edit.isComposing && edit.inputType === "deleteContentBackward" && committedValue &&
        mobileWord.test(committedValue) && committedValue.startsWith(textarea.value) && textarea.value.length < committedValue.length) {
      event.stopImmediatePropagation();
      clearDiff();
      terminal.input("\x7f".repeat(committedValue.length - textarea.value.length), true);
      return;
    }
    if (!commit || edit.isComposing || !edit.data) return;
    event.stopImmediatePropagation();
    clearDiff();
    if (committedValue !== undefined && textarea.value === committedValue) {
      trace?.("ignore-unchanged-input");
    } else if (keyText === edit.data) {
      trace?.("input-already-sent-by-key");
      keyText = undefined; committedValue = textarea.value; cleanupCommittedValue();
    } else {
      // OS input-source shortcuts can consume keyup outside Chrome. A committed
      // DOM edit remains valid even if xterm's legacy keydown flag is still set.
      const text = insertedText(edit.data, textarea.value, committedValue, edit.inputType === "insertReplacementText");
      if (text) { trace?.("committed-browser-input"); terminal.input(text, true); }
    }
  };
  const blurred = (event: Event) => {
    if (event.target !== textarea || terminal.options.screenReaderMode) return;
    // Capture blur BEFORE xterm clears its textarea, preserving confirmed voice
    // text. Unconfirmed/cancelled preedit is discarded rather than submitted.
    finishComposition(false); flushDiff();
    composition = undefined; hideComposition();
    keyEvent = undefined; keyText = undefined; committedValue = undefined; deleting = undefined;
  };
  const rememberFocus = (event: FocusEvent) => {
    if (event.target === textarea) { ownedFocus = true; nativeFocusStale = false; syncInputPosition(); }
    else if (event.target !== document.body) { ownedFocus = false; nativeFocusStale = false; }
  };
  function refreshNativeFocus(): void {
    if (!textarea || composition || pending || imeDiff) return;
    nativeFocusStale = false;
    trace?.("refresh-native-input-focus");
    // focus() alone is a no-op when Chrome still reports this node as active,
    // even after a native IME window lost its input context. Rebind the same
    // node; the CLI's draft lives in its PTY and is not touched by this cycle.
    textarea.blur(); textarea.focus({ preventScroll: true });
    committedValue = textarea.value;
  }
  const nativeBlur = () => { if (ownedFocus) nativeFocusStale = true; };
  const restoreFocus = () => {
    if (!ownedFocus || !textarea || !element || !element.clientWidth || !element.clientHeight || document.hidden ||
        document.querySelector('[aria-modal="true"], dialog[open]')) return;
    if (document.activeElement === document.body || !document.activeElement) {
      trace?.("restore-terminal-focus"); textarea.focus({ preventScroll: true });
    } else if (document.activeElement === textarea && nativeFocusStale) {
      refreshNativeFocus();
    }
  };
  const visibility = () => { if (document.hidden) nativeBlur(); else restoreFocus(); };
  const pointerFocus = (event: MouseEvent) => {
    if (event.button === 0 && document.activeElement === textarea && event.target instanceof Element && event.target.closest(".xterm-screen")) refreshNativeFocus();
  };
  const restoreOptionFocus = (event: KeyboardEvent) => { if (event.key === "Alt") restoreFocus(); };
  const render = terminal.onRender(() => { if (composition) syncInputPosition(); });
  element?.addEventListener("compositionstart", start, true);
  element?.addEventListener("compositionupdate", update, true);
  element?.addEventListener("compositionend", end, true);
  element?.addEventListener("input", input, true);
  element?.addEventListener("blur", blurred, true);
  element?.addEventListener("mousedown", pointerFocus, true);
  document.addEventListener("focusin", rememberFocus, true);
  window.addEventListener("keydown", restoreOptionFocus, true);
  window.addEventListener("keyup", restoreOptionFocus, true);
  window.addEventListener("focus", restoreFocus);
  window.addEventListener("blur", nativeBlur);
  document.addEventListener("visibilitychange", visibility);

  return {
    syncInputPosition,
    forgetWord,
    hasPendingInput: () => Boolean(composition || pending || imeDiff),
    handleKey(event: KeyboardEvent): boolean {
      if (disposed) return false;
      if (terminal.options.screenReaderMode) return true;
      if (event.type === "keyup") { flushDiff(); keyEvent = undefined; keyText = undefined; return true; }
      if (nativeFocusStale && composition && event.type === "keydown" && !event.isComposing && event.keyCode !== 229 && !modifier(event)) {
        // A native window can end preedit without compositionend or DOM blur.
        // A later non-IME key proves that stale preedit must no longer own it.
        composition = undefined; hideComposition();
        if (textarea) textarea.value = "";
        trace?.("discard-interrupted-preedit"); refreshNativeFocus();
      }
      if (event.isComposing || composition || (event.type === "keypress" && imeDiff)) {
        trace?.("key-owned-by-composition"); return false;
      }
      if (event.type === "keydown") {
        if (modifier(event)) return false;
        finishComposition();
        if (event.keyCode === 229) {
          if (!imeDiff) {
            imeDiff = { value: textarea?.value ?? "" };
            diffTimer = window.setTimeout(flushDiff, 0);
          }
          // Own the DOM diff; do not also enqueue xterm's older diff timer.
          return false;
        }
        flushDiff(); keyEvent = event; keyText = undefined;
      } else if (event.type === "keypress") keyEvent = event;
      // Printable keydown is not yet committed text. Cancelling it here can
      // prevent a third-party IME from starting composition after that key.
      // Let the browser edit the textarea; input is the single text source.
      if (browserTextKey(event)) return false;
      return true;
    },
    dispose(): void {
      disposed = true;
      if (compositionTimer !== undefined) window.clearTimeout(compositionTimer);
      if (cleanupTimer !== undefined) window.clearTimeout(cleanupTimer);
      clearDiff(); composition = undefined; pending = undefined; committedValue = undefined; deleting = undefined; keyEvent = undefined; keyText = undefined;
      hideComposition(); sent.dispose(); render.dispose();
      element?.removeEventListener("compositionstart", start, true);
      element?.removeEventListener("compositionupdate", update, true);
      element?.removeEventListener("compositionend", end, true);
      element?.removeEventListener("input", input, true);
      element?.removeEventListener("blur", blurred, true);
      element?.removeEventListener("mousedown", pointerFocus, true);
      document.removeEventListener("focusin", rememberFocus, true);
      window.removeEventListener("keydown", restoreOptionFocus, true);
      window.removeEventListener("keyup", restoreOptionFocus, true);
      window.removeEventListener("focus", restoreFocus);
      window.removeEventListener("blur", nativeBlur);
      document.removeEventListener("visibilitychange", visibility);
    },
  };
}
