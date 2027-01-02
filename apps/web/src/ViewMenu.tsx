import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function ViewMenu<T extends string>({ label, groupLabel, views, active, select }: {
  label: string;
  groupLabel: string;
  views: readonly (readonly [id: T, name: string, path: string, title?: string])[];
  active?: T;
  select: (view: T) => void;
}) {
  return <ToolbarMenu label={label} groupLabel={groupLabel} active={active}>
    {done => views.map(([view, name, path, title]) => <button key={view} type="button" title={title} aria-label={name} aria-pressed={view === active} onClick={() => {
      done();
      select(view);
    }}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
        <path d={path} />
      </svg>
      {name}
    </button>)}
  </ToolbarMenu>;
}

export function ToolbarMenu({ label, groupLabel, active, align = "end", className, icon, children }: {
  label: string; groupLabel: string; active?: string; align?: "start" | "end"; className?: string; icon?: React.ReactNode;
  children: (done: () => void) => React.ReactNode;
}) {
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
      const left = align === "start" ? rect.left : rect.right - popup.offsetWidth;
      popup.style.left = Math.max(8, Math.min(left, innerWidth - 8 - popup.offsetWidth)) + "px";
      if (align === "start") {
        // Leave room to expand a section without moving the menu under the pointer.
        const below = innerHeight - rect.bottom - 14;
        const above = rect.top - 14;
        const up = below < 180 && above > below;
        popup.style.maxHeight = Math.max(0, up ? above : below) + "px";
        popup.style.top = up ? "auto" : rect.bottom + 6 + "px";
        popup.style.bottom = up ? innerHeight - rect.top + 6 + "px" : "auto";
        return;
      }
      popup.style.top = (rect.bottom + popup.offsetHeight + 14 <= innerHeight
        ? rect.bottom + 6 : Math.max(8, rect.top - popup.offsetHeight - 6)) + "px";
    };
    place();
    if (open === "keyboard") popup.querySelector<HTMLButtonElement>("button:enabled")?.focus();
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
  }, [open, align]);

  return <>
    <button ref={trigger} type="button" className="secondary compact-button view-trigger" aria-label={icon ? label : undefined} title={icon ? label : undefined} aria-expanded={!!open}
      aria-controls={open ? id : undefined} data-active={active}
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
      {icon ?? <>{label}
      <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="m1.5 3.5 3.5 3 3.5-3"/></svg></>}
    </button>
    {/* Let the click finish before focusing a different split pane. React
        forwards portal pointer events to the pane even outside its DOM. */}
    {open && createPortal(<div ref={menu} id={id} data-session-action className={className ? "view-menu " + className : "view-menu"} role="group" aria-label={groupLabel}
      onPointerEnter={keep} onPointerLeave={leave} onKeyDown={event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const options = event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled");
        const index = Array.from(options).findIndex(item => item === event.target);
        options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]?.focus();
      }}>
      {children(() => {
        close();
        trigger.current?.focus({ preventScroll: true });
      })}
    </div>, document.body)}
  </>;
}
