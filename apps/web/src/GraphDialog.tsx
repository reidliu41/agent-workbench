import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function GraphDialog({ title, busy, onClose, children, className = "" }: { title: string; busy: boolean; onClose: () => void; children: React.ReactNode; className?: string }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    (ref.current?.querySelector<HTMLElement>('input:not([type="checkbox"])') ?? ref.current?.querySelector<HTMLElement>("select, button"))?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  return createPortal(<div className="modal-backdrop graph-modal-backdrop" onMouseDown={() => { if (!busy) onClose(); }}>
    <div aria-label={title} aria-modal="true" className={`modal graph-dialog ${className}`} ref={ref} role="dialog" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
      if (event.key === "Escape" && !busy) { event.preventDefault(); event.stopPropagation(); onClose(); }
      if (event.key !== "Tab") return;
      const controls = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]')];
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
    }}>
      <header><h2>{title}</h2><button aria-label="Close dialog" className="secondary compact-button" disabled={busy} onClick={onClose} type="button">×</button></header>
      {children}
    </div>
  </div>, document.body);
}
