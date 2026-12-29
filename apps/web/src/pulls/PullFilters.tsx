import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const labels = {
  state: "state filter",
  sort: "sort filter",
  labels: "GitHub labels",
  tags: "Own Tags",
};
type Filter = keyof typeof labels;
const defaults = Object.keys(labels) as Filter[];
const storageKey = "agent-workbench.pr-filter-order";

// The list clips its children. Mount just the active hint above both panes.
function Hint({
  anchor,
  hide,
  children,
}: {
  anchor: HTMLElement;
  hide: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tip = ref.current;
    if (!tip) return;
    const box = anchor.getBoundingClientRect();
    tip.style.setProperty("--pr-scale", getComputedStyle(anchor).getPropertyValue("--pr-scale"));
    const x = box.left + Math.max(0, (box.width - tip.offsetWidth) / 2);
    const y =
      box.bottom + tip.offsetHeight + 16 < window.innerHeight
        ? box.bottom + 6
        : box.top - tip.offsetHeight - 6;
    tip.style.left = `${Math.max(10, Math.min(x, window.innerWidth - tip.offsetWidth - 10))}px`;
    tip.style.top = `${Math.max(10, y)}px`;
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [anchor, hide]);
  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      className="terminal-question-tooltip pr-title-preview is-state pr-filter-hint"
    >
      {children}
    </div>,
    document.body,
  );
}

export function FilterButton({
  hint,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { hint: React.ReactNode }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement>();
  const hide = () => setAnchor(undefined);
  return (
    <>
      <button
        type="button"
        {...props}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse" && !e.buttons) setAnchor(e.currentTarget);
        }}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) setAnchor(e.currentTarget);
        }}
        onPointerLeave={hide}
        onPointerDownCapture={hide}
        onBlur={hide}
        onKeyDownCapture={hide}
      />
      {anchor && (
        <Hint anchor={anchor} hide={hide}>
          {hint}
        </Hint>
      )}
    </>
  );
}

function readOrder(): Filter[] {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (Array.isArray(saved)) {
      const valid = saved.filter((key) => typeof key === "string" && Object.hasOwn(labels, key));
      return [...new Set<Filter>([...valid, ...defaults])];
    }
  } catch {
    /* Storage can be disabled. */
  }
  return defaults;
}

type Drag = {
  id: number;
  x: number;
  y: number;
  source: HTMLElement;
  handle: HTMLButtonElement;
  slots: { el: HTMLElement; box: DOMRect }[];
  target?: HTMLElement;
};

// A quick drag can otherwise start a browser fling that consumes the next tap.
function preventFling(e: TouchEvent) {
  if (e.cancelable) e.preventDefault();
}

// Keep drag feedback local to the filter bar. Moving controls never reloads PRs.
export function PullFilters(controls: Record<Filter, React.ReactNode>) {
  const [order, setOrder] = useState(readOrder);
  const drag = useRef<Drag | null>(null);
  const visible = order.filter((key) => controls[key]);
  function move(from: Filter, to: Filter | undefined) {
    if (!to || from === to || !visible.includes(to)) return;
    const shifted = visible.filter((key) => key !== from);
    shifted.splice(visible.indexOf(to), 0, from);
    // A local search hides sort and GitHub labels. Preserve their slots.
    const next = order.map((key) => (controls[key] ? (shifted.shift() ?? key) : key));
    setOrder(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* Keep this order in memory. */
    }
  }
  function start(e: React.PointerEvent<HTMLButtonElement>) {
    if (drag.current || !e.isPrimary || e.button !== 0) return;
    const source = e.currentTarget.parentElement;
    const filters = source?.parentElement;
    if (!source || !filters) return;
    const slots = Array.from(filters.querySelectorAll<HTMLElement>(".pr-filter"), (el) => ({
      el,
      box: el.getBoundingClientRect(),
    }));
    drag.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      source,
      slots,
      handle: e.currentTarget,
    };
    if (e.pointerType === "touch")
      e.currentTarget.addEventListener("touchmove", preventFling, { passive: false });
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function preview(e: React.PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.id !== e.pointerId) return;
    const dx = e.clientX - active.x,
      dy = e.clientY - active.y;
    if (!active.source.style.transform && Math.hypot(dx, dy) < 4) return;
    active.source.classList.add("is-moving");
    active.source.style.transform = `translate(${dx}px,${dy}px)`;
    const target = active.slots.find(
      ({ box }) =>
        e.clientX >= box.left &&
        e.clientX <= box.right &&
        e.clientY >= box.top &&
        e.clientY <= box.bottom,
    )?.el;
    if (target === active.target) return;
    active.target?.classList.remove("is-target");
    active.target = target;
    if (target !== active.source) target?.classList.add("is-target");
  }
  function finish(commit = false) {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    active.handle.removeEventListener("touchmove", preventFling);
    active.source.style.removeProperty("transform");
    active.source.classList.remove("is-moving");
    active.target?.classList.remove("is-target");
    if (commit)
      move(
        active.source.dataset.filter as Filter,
        active.target?.dataset.filter as Filter | undefined,
      );
  }
  return (
    <div className="pr-filters">
      {visible.map((key, index) => (
        <div key={key} className="pr-filter" data-filter={key}>
          <FilterButton
            hint="Drag to reorder"
            className="pr-filter-grip"
            aria-label={`Move ${labels[key]}`}
            aria-description="Drag to reorder or use the left and right arrow keys."
            onPointerDown={start}
            onPointerMove={preview}
            onPointerUp={(e) => {
              if (drag.current?.id === e.pointerId) finish(true);
            }}
            onLostPointerCapture={(e) => {
              if (drag.current?.id === e.pointerId) finish();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") finish();
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              move(key, visible[index + (e.key === "ArrowLeft" ? -1 : 1)]);
            }}
          >
            <svg viewBox="0 0 10 16" aria-hidden="true">
              <path d="M3 3h.1M7 3h.1M3 8h.1M7 8h.1M3 13h.1M7 13h.1" />
            </svg>
          </FilterButton>
          {controls[key]}
        </div>
      ))}
    </div>
  );
}
