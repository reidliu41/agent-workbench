import { useEffect, useRef, type PointerEvent as ReactPointer } from "react";

// Only the grip captures touch input. Elsewhere the list scrolls normally.
export function useNoteDrag(move: (source: string, target: string) => void) {
  const cancel = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  return (start: ReactPointer<HTMLElement>, tapGrip?: () => void) => {
    const handle: HTMLElement = start.currentTarget;
    if (!start.isPrimary || start.button !== 0 || (start.pointerType !== "mouse" && !handle.classList.contains("notes-grip"))) return;
    const row = handle.closest<HTMLElement>("[data-note-id]")!;
    const list = row.parentElement!;
    cancel.current?.();
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let dragging = false, frame = 0, y = start.clientY;
    let target: HTMLElement | undefined;

    function place() {
      frame = 0;
      target?.removeAttribute("data-drop");
      target = undefined;
      const box = list.getBoundingClientRect();
      const previous = list.scrollTop;
      if (y < box.top + 28) list.scrollTop -= 10;
      else if (y > box.bottom - 28) list.scrollTop += 10;
      if (previous !== list.scrollTop) frame = requestAnimationFrame(place);

      const above = y < row.getBoundingClientRect().top;
      let sibling = above ? row.previousElementSibling : row.nextElementSibling;
      while (sibling instanceof HTMLElement && sibling.dataset.pinned === row.dataset.pinned) {
        const bounds = sibling.getBoundingClientRect();
        if (above ? y > bounds.bottom : y < bounds.top) break;
        target = sibling;
        sibling = above ? sibling.previousElementSibling : sibling.nextElementSibling;
      }
      if (target) target.dataset.drop = above ? "above" : "below";
    }
    function finish() {
      listeners.abort();
      cancelAnimationFrame(frame);
      row.classList.remove("notes-moving");
      target?.removeAttribute("data-drop");
      cancel.current = undefined;
    }
    cancel.current = finish;
    window.addEventListener("pointermove", event => {
      if (event.pointerId !== start.pointerId) return;
      y = event.clientY;
      if (!dragging) {
        if (Math.abs(y - start.clientY) < 6) return;
        dragging = true;
        handle.setPointerCapture(event.pointerId);
        row.classList.add("notes-moving");
      }
      if (!frame) frame = requestAnimationFrame(place);
    }, options);
    window.addEventListener("pointerup", event => {
      if (event.pointerId !== start.pointerId) return;
      const tap = start.pointerType === "touch" ? tapGrip : undefined;
      if (dragging) {
        y = event.clientY;
        cancelAnimationFrame(frame);
        place();
      }
      finish();
      // Touch browsers can omit the click immediately after a drag, or
      // dispatch it later. Handle this tap once, leaving the next press alone.
      if (dragging || tap) {
        const guard = new AbortController();
        handle.addEventListener("click", click => {
          if (click.detail) { click.preventDefault(); click.stopPropagation(); }
          guard.abort();
        }, { capture: true, signal: guard.signal });
        handle.addEventListener("pointerdown", () => guard.abort(), { signal: guard.signal });
        setTimeout(() => guard.abort(), 500);
      }
      if (!dragging && tap && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 6) tap();
      if (target && event.clientX >= list.getBoundingClientRect().left && event.clientX <= list.getBoundingClientRect().right) {
        move(row.dataset.noteId!, target.dataset.noteId!);
      }
    }, options);
    window.addEventListener("pointercancel", finish, options);
    window.addEventListener("blur", finish, options);
    window.addEventListener("keydown", e => { if (e.key === "Escape") finish(); }, options);
  };
}
