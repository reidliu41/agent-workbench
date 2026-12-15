import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Task } from "@agent-workbench/protocol";
import { mobile } from "./mobile";

const CapturePanel = React.lazy(() => import("./CapturePanel"));

export function CaptureButton({ task, token, version, insert }: {
  task: Task; token: string; version: number; insert: (value: string) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false), [seen, setSeen] = useState(0);
  const [style, setStyle] = useState<React.CSSProperties>({});
  const held = useRef(false), timer = useRef<number | undefined>(undefined);
  const keep = () => window.clearTimeout(timer.current);
  function close() { keep(); held.current = false; setOpen(false); }
  function leave() {
    keep();
    if (!held.current) timer.current = window.setTimeout(close, 200);
  }
  useEffect(() => () => keep(), []);
  useEffect(() => { if (open) setSeen(version); }, [open, version]);
  useEffect(() => {
    if (!open) return;
    function place() {
      const bounds = trigger.current!.getBoundingClientRect();
      const top = mobile ? 12 : Math.max(12, Math.min(bounds.bottom + 8, innerHeight - 300));
      setStyle({ top, left: Math.max(12, Math.min(bounds.right - 500, innerWidth - 512)), maxHeight: 'calc(100dvh - ' + (top + 12) + 'px)' });
    }
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
        event.preventDefault(); event.stopPropagation(); close();
      }
    };
    place();
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  return <>
    <button ref={trigger} className="secondary compact-button" type="button" aria-label="Capture" aria-expanded={open}
      onPointerEnter={event => {
        keep();
        if (!mobile && !open && event.pointerType === "mouse" && !event.buttons) timer.current = window.setTimeout(() => setOpen(true), 180);
      }} onPointerLeave={leave}
      onClick={() => { keep(); if (open && held.current) close(); else { held.current = true; setOpen(true); } }}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <path d="M3 6.5h4L9 4h6l2 2.5h4a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7.5a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="4"/>
      </svg>
      Capture{version > seen && <span className="capture-badge">{version - seen}</span>}
    </button>
    {open && createPortal(<div ref={panel} className="capture-popover" role="region" aria-label="Session captures" style={style}
      onPointerEnter={keep} onPointerLeave={leave} onPointerDown={() => { held.current = true; keep(); }}>
      <React.Suspense fallback={<p>Loading captures…</p>}>
        <CapturePanel token={token} task={task} version={version} close={close} insert={text => { insert(text); close(); }} />
      </React.Suspense>
    </div>, document.body)}
  </>;
}
