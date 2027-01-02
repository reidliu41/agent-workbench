import React, { useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function LibraryDeleteDialog({ kind, title, children, busy, ready = true, error, onCancel, onDelete }: {
  kind: "prompt" | "skill" | "command" | "note" | "document" | "images"; title: string; children: React.ReactNode;
  busy: boolean; ready?: boolean; error?: string;
  onCancel: () => void; onDelete: () => void;
}): React.JSX.Element {
  const id = useId(), dialog = useRef<HTMLDialogElement>(null), cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    cancel.current?.focus();
    // The native dialog traps focus, makes the background inert and restores focus on close.
  }, []);
  return createPortal(<dialog aria-describedby={`${id}-body`} aria-labelledby={`${id}-title`} aria-modal="true"
    className="modal library-delete-dialog" ref={dialog} role="alertdialog"
    onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}
    onKeyDown={(event) => { event.stopPropagation(); }}>
    <header><h2 id={`${id}-title`}>Delete {kind}?</h2><p>{title}</p></header>
    <div className="modal-body" id={`${id}-body`}>{children}</div>
    {error ? <p className="prompt-library-error" role="alert">{error}</p> : null}
    <footer><button className="secondary compact-button" disabled={busy} onClick={onCancel} ref={cancel} type="button">Cancel</button>
      <button className="danger compact-button" disabled={busy || !ready} onClick={onDelete} type="button">{busy ? "Deleting…" : `Delete ${kind}`}</button></footer>
  </dialog>, document.body);
}
