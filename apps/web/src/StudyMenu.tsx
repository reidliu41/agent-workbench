import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const views = ["Learn", "Notes"] as const;
export type StudyView = typeof views[number];

export function StudyMenu({ active, select }: { active?: StudyView; select: (view: StudyView) => void }) {
  const trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(undefined), id = useId();
  const [open, setOpen] = useState<"hover" | "click" | "keyboard">();
  const keep = () => window.clearTimeout(timer.current);
  function close() { keep(); setOpen(undefined); }
  function leave(event: React.PointerEvent) {
    if (event.pointerType !== "mouse" || open === "keyboard") return;
    keep();
    timer.current = window.setTimeout(close, 160);
  }
  useEffect(() => keep, []);
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current!, popup = menu.current!;
    const place = () => {
      const rect = button.getBoundingClientRect();
      popup.style.left = Math.max(8, Math.min(rect.right, innerWidth - 8) - popup.offsetWidth) + "px";
      popup.style.top = (rect.bottom + popup.offsetHeight + 14 <= innerHeight
        ? rect.bottom + 6 : Math.max(8, rect.top - popup.offsetHeight - 6)) + "px";
    };
    place();
    if (open === "keyboard") popup.querySelector("button")?.focus();
    const outside = (event: Event) => {
      if (!button.contains(event.target as Node) && !popup.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (popup.contains(document.activeElement)) button.focus();
      close();
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  return <>
    <button ref={trigger} type="button" className="secondary compact-button study-trigger" aria-expanded={!!open}
      aria-controls={open ? id : undefined} data-active={!!active}
      onPointerEnter={event => {
        if (event.pointerType !== "mouse" || event.buttons) return;
        keep();
        if (!open) timer.current = window.setTimeout(() => setOpen("hover"), 130);
      }} onPointerLeave={leave}
      onKeyDown={event => {
        if (event.key === "ArrowDown") { event.preventDefault(); keep(); setOpen("keyboard"); }
      }}
      onClick={event => {
        keep();
        if (open === "click") close();
        else setOpen(event.detail === 0 ? "keyboard" : "click");
      }}>
      Study
      <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="m1.5 3.5 3.5 3 3.5-3"/></svg>
    </button>
    {open && createPortal(<div ref={menu} id={id} className="study-menu" role="group" aria-label="Study tools"
      onPointerEnter={keep} onPointerLeave={leave} onKeyDown={event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const options = event.currentTarget.querySelectorAll("button");
        const index = Array.from(options).findIndex(item => item === event.target);
        options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]?.focus();
      }}>
      {views.map(view => <button key={view} type="button" aria-pressed={view === active} onClick={() => {
        close();
        trigger.current?.focus({ preventScroll: true });
        select(view);
      }}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
          {view === "Learn" ? <path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14"/> :
            <path d="M6 3h13a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6zM3.5 7H8m-4.5 5H8m-4.5 5H8m3-9h5m-5 4h5m-5 4h3"/>}
        </svg>
        {view}
      </button>)}
    </div>, document.body)}
  </>;
}
