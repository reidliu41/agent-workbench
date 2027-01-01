import { useEffect, useRef, type PointerEvent as ReactPointer } from "react";
import type { NoteBoardAction, NoteColumn, NoteSummary } from "@agent-workbench/protocol";

// Touch starts on a grip, leaving the rest of each card available for scrolling.
// Keep pointer movement out of React and persist just the final placement.
export function useBoardDrag(save: (action: NoteBoardAction) => unknown) {
  const cancel = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  return (start: ReactPointer<HTMLElement>, item: NoteSummary | NoteColumn) => {
    const source = start.currentTarget;
    const target = start.target as HTMLElement;
    const note = "columnId" in item;
    if (start.button !== 0 || !start.isPrimary || target.closest("button:not(.nb-toggle)") ||
        (start.pointerType !== "mouse" && !target.closest(".nb-grip"))) return;
    cancel.current?.();
    const track = source.closest<HTMLElement>(".nb-track")!;
    const stacked = track.dataset.layout === "stacked";
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let x = start.clientX, y = start.clientY, frame = 0;
    let ghost: HTMLElement | undefined, marker: HTMLElement | undefined;
    let drop: NoteBoardAction | undefined;

    function place() {
      frame = 0;
      if (!ghost) return;
      ghost.style.transform = "translate(" + (x + 10) + "px," + (y + 8) + "px)";
      const column = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-column]");
      marker?.removeAttribute("data-drop");
      drop = undefined;
      if (!column || !track.contains(column)) return;
      const list = column.querySelector<HTMLElement>(".nb-list")!;
      const edge = (node: HTMLElement, vertical: boolean) => {
        const box = node.getBoundingClientRect();
        const delta = vertical ? y - box.top : x - box.left;
        const previous = vertical ? node.scrollTop : node.scrollLeft;
        const distance = (vertical ? box.height : box.width) - delta;
        const step = delta < 30 ? -9 : distance < 30 ? 9 : 0;
        if (!step) return false;
        if (vertical) node.scrollTop += step;
        else node.scrollLeft += step;
        return previous !== (vertical ? node.scrollTop : node.scrollLeft);
      };
      if (edge(track, stacked) || (note && edge(list, true))) frame = requestAnimationFrame(place);
      const items = (note ? list : track).querySelectorAll<HTMLElement>(note ? "[data-card]" : "[data-column]");
      const before = Array.from(items).find(child => {
        if (child.contains(source) || (note && child.dataset.pinned !== String(!!item.pinned))) return false;
        const box = child.getBoundingClientRect();
        return note || stacked ? y < box.top + box.height / 2 : x < box.left + box.width / 2;
      });
      const row = source.parentElement!;
      // The last pinned card belongs just above the first unpinned card.
      const end = note ? list.querySelector<HTMLElement>(item.pinned ? '[data-pinned="false"], .nb-add' : ".nb-add") : null;
      if (row.parentElement === (note ? list : track) && (before ?? end) === row.nextElementSibling) return;
      marker = before ?? end ?? track.lastElementChild as HTMLElement;
      marker.dataset.drop = note || stacked ? (before || end ? "above" : "below") : before ? "left" : "right";
      drop = note ? { type: "note.move", id: item.id, revision: item.revision, columnId: Number(column.dataset.column),
        beforeId: before ? Number(before.dataset.card) : undefined }
        : { type: "column.move", id: item.id, beforeId: before ? Number(before.dataset.column) : undefined };
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== start.pointerId) return;
      x = e.clientX;
      y = e.clientY;
      if (!ghost) {
        if (Math.hypot(x - start.clientX, y - start.clientY) < 6) return;
        ghost = document.createElement("div");
        ghost.className = "nb-ghost";
        ghost.textContent = note ? item.title : item.name;
        document.body.append(ghost);
        track.classList.add("nb-dragging");
        source.classList.add("nb-moving");
        source.setPointerCapture(e.pointerId);
      }
      if (!frame) frame = requestAnimationFrame(place);
    }
    function finish() {
      listeners.abort();
      cancelAnimationFrame(frame);
      track.classList.remove("nb-dragging");
      source.classList.remove("nb-moving");
      marker?.removeAttribute("data-drop");
      ghost?.remove();
      cancel.current = undefined;
    }
    cancel.current = finish;
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", e => {
      if (e.pointerId !== start.pointerId) return;
      if (ghost) {
        cancelAnimationFrame(frame);
        x = e.clientX;
        y = e.clientY;
        place();
        const block = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
        window.addEventListener("click", block, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", block, true), 0);
      }
      finish();
      if (drop) save(drop);
    }, options);
    window.addEventListener("pointercancel", finish, options);
    window.addEventListener("blur", finish, options);
    window.addEventListener("keydown", e => { if (e.key === "Escape") finish(); }, options);
  };
}
