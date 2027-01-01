import React, { useRef } from "react";
import "./divider.css";

// Resize the grid without rerendering either panel.
export function Divider({ session = false }: { session?: boolean | "notes" }) {
  const offset = useRef(0);
  const property = session === "notes" ? "--note-session-width" : session ? "--pr-session-width" : "--pr-list-width";
  function resize(handle: HTMLDivElement, x?: number) {
    const parent = handle.parentElement!;
    if (x === undefined) parent.style.removeProperty(property);
    else {
      const rect = parent.getBoundingClientRect();
      const padding = session ? parseFloat(getComputedStyle(parent).paddingRight) : 0;
      const width = session ? rect.right - padding - x - handle.offsetWidth : x - rect.left;
      const ratio = 100 * width / (parent.clientWidth - 2 * padding);
      parent.style.setProperty(property, Math.max(0, Math.min(100, ratio)) + "%");
    }
  }
  return (
    <div
      className="pr-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={session === "notes" ? "Resize note session" : session ? "Resize PR session" : "Resize PR list"}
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
