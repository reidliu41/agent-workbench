import { Alert, Button } from "@madronis/react";
import type React from "react";
import { useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function LibraryDeleteDialog({
  kind,
  title,
  children,
  busy,
  ready = true,
  error,
  onCancel,
  onDelete,
}: {
  kind: "prompt" | "skill" | "command";
  title: string;
  children: React.ReactNode;
  busy: boolean;
  ready?: boolean;
  error?: string;
  onCancel: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    cancel.current?.focus();
  }, []);
  return createPortal(
    <dialog
      aria-describedby={`${id}-body`}
      aria-labelledby={`${id}-title`}
      aria-modal="true"
      className="modal library-delete-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      ref={dialog}
      role="alertdialog"
    >
      {/* biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: Dialog-local headings are not page banners. */}
      <header role="presentation">
        <h2 id={`${id}-title`}>Delete {kind}?</h2>
        <p>{title}</p>
      </header>
      <div className="modal-body" id={`${id}-body`}>
        {children}
      </div>
      {error ? <Alert description={error} role="alert" tone="danger" /> : null}
      <footer role="presentation">
        <Button
          className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
          disabled={busy}
          onClick={onCancel}
          ref={cancel}
          size="sm"
          variant="secondary"
        >
          Cancel
        </Button>
        <Button
          className="danger compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
          disabled={busy || !ready}
          onClick={onDelete}
          size="sm"
          variant="danger"
        >
          {busy ? "Deleting…" : `Delete ${kind}`}
        </Button>
      </footer>
    </dialog>,
    document.body,
  );
}
