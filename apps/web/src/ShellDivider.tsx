import type React from "react";
import { useRef } from "react";
import type { Divider } from "./shellGeometry";

export function ShellDivider({ item, resize }: { item: Divider; resize: (ratio: number) => void }) {
  const { split, box, length, min, max, offset } = item;
  const down = split.axis === "down";
  const drag = useRef<number | undefined>(undefined);
  const clamp = (value: number) => Math.max(min, Math.min(max, value));
  const point = (e: React.PointerEvent) => (down ? e.clientY : e.clientX);
  function end(e: React.PointerEvent<HTMLDivElement>) {
    drag.current = undefined;
    e.currentTarget.style.transform = "";
    e.currentTarget.removeAttribute("data-moving");
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: interactive resizable window splitter uses div[role=separator] per WAI-ARIA APG
    <div
      className="shell-divider"
      role="separator"
      tabIndex={0}
      style={box}
      aria-label={down ? "Resize stacked Shells" : "Resize side-by-side Shells"}
      aria-orientation={down ? "horizontal" : "vertical"}
      aria-valuenow={Math.round((offset / length) * 100)}
      aria-valuemin={Math.round((min / length) * 100)}
      aria-valuemax={Math.round((max / length) * 100)}
      title="Drag to resize · Double-click to split equally"
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          resize(0.5);
          e.preventDefault();
          return;
        }
        const arrow = down ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
        if (!arrow.includes(e.key)) return;
        e.preventDefault();
        resize(clamp(offset + (e.key === arrow[0] ? -24 : 24)) / length);
      }}
      onDoubleClick={() => resize(0.5)}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        drag.current = point(e) - offset;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.moving = "true";
      }}
      onPointerMove={(e) => {
        if (drag.current === undefined || !e.isPrimary) return;
        // Move only the guide during a drag. Resize each PTY once on release.
        e.currentTarget.style.transform = `translate${down ? "Y" : "X"}(${clamp(point(e) - drag.current) - offset}px)`;
      }}
      onPointerUp={(e) => {
        if (drag.current === undefined || !e.isPrimary) return;
        const next = clamp(point(e) - drag.current);
        end(e);
        if (Math.abs(next - offset) >= 2) resize(next / length);
      }}
      onLostPointerCapture={end}
      onPointerCancel={end}
    />
  );
}
