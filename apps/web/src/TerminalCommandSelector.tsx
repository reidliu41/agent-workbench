import type React from "react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { TerminalSelectionBox } from "./terminalSelection";

export function TerminalCommandSelector({
  enabled,
  box,
  error,
  onStart,
  onMove,
  onFinish,
  onCancel,
}: {
  enabled: boolean;
  box?: TerminalSelectionBox;
  error?: string;
  onStart: (x: number, y: number) => void;
  onMove: (x: number, y: number) => void;
  onFinish: (x: number, y: number) => boolean;
  onCancel: () => void;
}): React.JSX.Element {
  const layer = useRef<HTMLElement>(null);
  const drawing = useRef(false);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  useEffect(() => {
    if (!enabled) return;
    layer.current?.focus({ preventScroll: true });
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      drawing.current = false;
      cancelRef.current();
    };
    document.addEventListener("keydown", handleEscape, true);
    return () => document.removeEventListener("keydown", handleEscape, true);
  }, [enabled]);
  return (
    <>
      {enabled ? (
        <section
          aria-label="Select command area"
          className="terminal-command-selector"
          onLostPointerCapture={() => {
            if (drawing.current) {
              drawing.current = false;
              onCancel();
            }
          }}
          onPointerCancel={() => {
            drawing.current = false;
            onCancel();
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            drawing.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            onStart(event.clientX, event.clientY);
          }}
          onPointerMove={(event) => {
            if (drawing.current) {
              event.preventDefault();
              onMove(event.clientX, event.clientY);
            }
          }}
          onPointerUp={(event) => {
            if (!drawing.current || event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            drawing.current = false;
            onFinish(event.clientX, event.clientY);
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
          }}
          ref={layer}
          tabIndex={-1}
        >
          <div className="terminal-command-selector-hint" role="status">
            {error ?? "Drag a box around commands"}
            <kbd>Esc to cancel</kbd>
          </div>
        </section>
      ) : null}
      {box
        ? createPortal(
            <div aria-hidden="true" className="terminal-command-selection-box" style={box} />,
            document.body,
          )
        : null}
    </>
  );
}
