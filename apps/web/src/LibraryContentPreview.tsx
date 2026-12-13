import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function LibraryContentPreview({
  anchor,
  id,
  layout,
  panelRef,
  label,
  heading,
  content,
  onEnter,
  onLeave,
  onDismiss,
}: {
  anchor: HTMLElement;
  id: string;
  panelRef: React.RefObject<HTMLDivElement | null>;
  label: string;
  heading: string;
  content: string;
  layout: { left: number; top: number; maxHeight: number };
  onEnter: () => void;
  onLeave: () => void;
  onDismiss: () => void;
}): React.JSX.Element {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const [position, setPosition] = useState({
    left: 12,
    top: 12,
    width: 460,
    maxHeight: 360,
    ready: false,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Recalculate the floating preview when its library layout or content changes.
  useLayoutEffect(() => {
    const panel = anchor.closest(".prompt-library-panel")?.getBoundingClientRect();
    const row = anchor.getBoundingClientRect();
    const element = panelRef.current;
    if (!anchor.isConnected || !panel || !element) {
      dismissRef.current();
      return;
    }
    const leftSpace = panel.left - 24;
    const rightSpace = window.innerWidth - panel.right - 24;
    let width: number;
    let left: number;
    let top: number;
    let maxHeight = Math.min(360, window.innerHeight - 24);
    if (leftSpace >= 200 || rightSpace >= 200) {
      const useLeft = leftSpace >= 200;
      width = Math.min(460, useLeft ? leftSpace : rightSpace);
      left = useLeft ? panel.left - width - 12 : panel.right + 12;
      element.style.width = `${width}px`;
      element.style.maxHeight = `${maxHeight}px`;
      top = Math.max(
        12,
        Math.min(row.top, window.innerHeight - element.getBoundingClientRect().height - 12),
      );
    } else {
      const above = panel.top - 24;
      const below = window.innerHeight - panel.bottom - 24;
      maxHeight = Math.min(360, Math.max(above, below));
      if (maxHeight < 72) {
        dismissRef.current();
        return;
      }
      width = Math.min(460, window.innerWidth - 24);
      left = Math.max(12, Math.min(panel.left, window.innerWidth - width - 12));
      element.style.width = `${width}px`;
      element.style.maxHeight = `${maxHeight}px`;
      top =
        above >= below
          ? panel.top - element.getBoundingClientRect().height - 12
          : panel.bottom + 12;
    }
    setPosition({ left, top, width, maxHeight, ready: true });
  }, [anchor, layout, panelRef, content]);
  return createPortal(
    <div
      aria-label={label}
      className="terminal-question-tooltip prompt-library-preview"
      id={id}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      ref={panelRef}
      role="tooltip"
      style={{
        left: position.left,
        top: position.top,
        width: position.width,
        maxHeight: position.maxHeight,
        visibility: position.ready ? "visible" : "hidden",
      }}
    >
      <strong>{heading}</strong>
      <div>{content}</div>
    </div>,
    document.body,
  );
}
