import type React from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function ViewMenu<T extends string>({
  label,
  groupLabel,
  views,
  active,
  select,
}: {
  label: string;
  groupLabel: string;
  views: readonly (readonly [id: T, name: string, path: string, title?: string])[];
  active?: T;
  select: (view: T) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLFieldSetElement>(null);
  const timer = useRef<number>(undefined),
    id = useId();
  const [open, setOpen] = useState<"hover" | "click" | "keyboard">();
  const keep = useCallback(() => window.clearTimeout(timer.current), []);
  const close = useCallback(() => {
    keep();
    setOpen(undefined);
  }, [keep]);
  function leave(event: React.PointerEvent) {
    if (event.pointerType !== "mouse" || open === "keyboard") return;
    keep();
    timer.current = window.setTimeout(close, 160);
  }
  useEffect(() => keep, [keep]);
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current,
      popup = menu.current;
    if (!button || !popup) return;
    const place = () => {
      const rect = button.getBoundingClientRect();
      popup.style.left = `${Math.max(8, Math.min(rect.right, innerWidth - 8) - popup.offsetWidth)}px`;
      popup.style.top = `${
        rect.bottom + popup.offsetHeight + 14 <= innerHeight
          ? rect.bottom + 6
          : Math.max(8, rect.top - popup.offsetHeight - 6)
      }px`;
    };
    place();
    if (open === "keyboard") popup.querySelector("button")?.focus();
    const outside = (event: Event) => {
      if (!button.contains(event.target as Node) && !popup.contains(event.target as Node)) close();
    };
    const escapeKey = (event: KeyboardEvent) => {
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
    document.addEventListener("keydown", escapeKey, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escapeKey, true);
    };
  }, [open, close]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="secondary compact-button view-trigger"
        aria-expanded={!!open}
        aria-controls={open ? id : undefined}
        data-active={active}
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse" || event.buttons) return;
          keep();
          if (!open) timer.current = window.setTimeout(() => setOpen("hover"), 130);
        }}
        onPointerLeave={leave}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            keep();
            setOpen("keyboard");
          }
        }}
        onClick={(event) => {
          keep();
          if (open === "click") close();
          else setOpen(event.detail === 0 ? "keyboard" : "click");
        }}
      >
        {label}
        <svg
          aria-hidden="true"
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="m1.5 3.5 3.5 3 3.5-3" />
        </svg>
      </button>
      {open &&
        createPortal(
          <fieldset
            ref={menu}
            id={id}
            className="view-menu"
            aria-label={groupLabel}
            onPointerEnter={keep}
            onPointerLeave={leave}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              const options = event.currentTarget.querySelectorAll("button");
              const index = Array.from(options).indexOf(event.target as HTMLButtonElement);
              options[
                (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length
              ]?.focus();
            }}
          >
            {views.map(([view, name, path, title]) => (
              <button
                key={view}
                type="button"
                title={title}
                aria-label={name}
                aria-pressed={view === active}
                onClick={() => {
                  close();
                  trigger.current?.focus({ preventScroll: true });
                  select(view);
                }}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                >
                  <path d={path} />
                </svg>
                {name}
              </button>
            ))}
          </fieldset>,
          document.body,
        )}
    </>
  );
}
