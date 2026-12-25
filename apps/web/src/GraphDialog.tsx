import { X } from "@madronis/icons";
import { IconButton } from "@madronis/react";
import type React from "react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function GraphDialog({
  title,
  busy,
  onClose,
  children,
  className = "",
}: {
  title: string;
  busy: boolean;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    (
      ref.current?.querySelector<HTMLElement>('input:not([type="checkbox"])') ??
      ref.current?.querySelector<HTMLElement>("select, button:not(:disabled)") ??
      ref.current
    )?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: Modal backdrop dismisses on outside mouse click; keyboard users dismiss via Escape or the Close button.
    <div
      className="modal-backdrop graph-modal-backdrop"
      onMouseDown={() => {
        if (!busy) onClose();
      }}
    >
      <div
        aria-label={title}
        aria-modal="true"
        className={`modal graph-dialog ${className}`}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
          if (event.key !== "Tab") return;
          const dialog = ref.current;
          if (!dialog) return;
          const controls = [
            ...dialog.querySelectorAll<HTMLElement>(
              'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]',
            ),
          ];
          if (controls.length === 0) {
            event.preventDefault();
            dialog.focus();
            return;
          }
          if (
            event.shiftKey &&
            (document.activeElement === controls[0] || document.activeElement === dialog)
          ) {
            event.preventDefault();
            controls.at(-1)?.focus();
          } else if (
            !event.shiftKey &&
            (document.activeElement === controls.at(-1) || document.activeElement === dialog)
          ) {
            event.preventDefault();
            controls[0]?.focus();
          }
        }}
        onMouseDown={(event) => event.stopPropagation()}
        ref={ref}
        role="dialog"
        tabIndex={-1}
      >
        <header>
          <h2>{title}</h2>
          <IconButton
            aria-label="Close dialog"
            className="secondary compact-button size-[30px] min-h-[30px] p-0"
            disabled={busy}
            onClick={onClose}
            size="sm"
            variant="secondary"
          >
            <X aria-hidden="true" size={14} />
          </IconButton>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}
