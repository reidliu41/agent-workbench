import React, { useRef } from "react";

// Keep the split on the grid so dragging never rerenders the PR or the list.
export function Divider() {
  const offset = useRef(0);
  function resize(handle: HTMLDivElement, x?: number) {
    const parent = handle.parentElement!;
    if (x === undefined) parent.style.removeProperty("--pr-list-width");
    else {
      const ratio = (100 * (x - parent.getBoundingClientRect().left)) / parent.clientWidth;
      parent.style.setProperty("--pr-list-width", Math.max(0, Math.min(100, ratio)) + "%");
    }
  }
  return (
    <div
      className="pr-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize PR list"
      tabIndex={0}
      title="Drag to resize · Double-click to reset"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        offset.current = e.clientX - e.currentTarget.getBoundingClientRect().left;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.currentTarget, e.clientX - offset.current);
      }}
      onDoubleClick={(e) => resize(e.currentTarget)}
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Enter"].includes(e.key)) return;
        e.preventDefault();
        resize(
          e.currentTarget,
          e.key === "Enter" ? undefined : e.currentTarget.getBoundingClientRect().left + (e.key === "ArrowLeft" ? -24 : 24)
        );
      }}
    >
      <span />
    </div>
  );
}
