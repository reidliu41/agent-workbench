import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export type Choice = { id: string; name: string };

export function OptionList({
  anchor,
  id,
  label,
  choices,
  value,
  active,
  choose,
  close,
}: {
  anchor: HTMLElement;
  id: string;
  label: string;
  choices: Choice[];
  value: string;
  active: number;
  choose: (index: number) => void;
  close: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  // Stay in the native dialog's top layer, outside the scrolling panel.
  useLayoutEffect(() => {
    if (!menu.current) return;
    const list = menu.current;
    function place() {
      const box = anchor.getBoundingClientRect();
      const viewport = window.visualViewport;
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      const below = bottom - box.bottom - 16;
      const above = box.top - (viewport?.offsetTop ?? 0) - 16;
      const width = Math.min(Math.max(box.width, 185), window.innerWidth - 20);
      list.style.width = `${width}px`;
      const height = Math.min(308, list.scrollHeight + 2);
      const down = below >= height || below >= above;
      list.style.maxHeight = `${Math.max(0, Math.min(308, down ? below : above))}px`;
      list.style.top = `${down ? box.bottom + 5 : box.top - 5 - list.offsetHeight}px`;
      list.style.left = `${Math.max(10, Math.min(box.left, window.innerWidth - width - 10))}px`;
    }
    function outside(e: Event) {
      if (!list.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
    }
    function scrolled(e: Event) {
      if (e.target instanceof Node && e.target.contains(anchor)) place();
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    window.addEventListener("blur", close);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
      window.removeEventListener("blur", close);
    };
  }, [anchor, close]);
  useLayoutEffect(() => {
    const list = menu.current;
    if (!list) return;
    const row = list.children[active] as HTMLElement | undefined;
    if (!row) list.scrollTop = 0;
    else if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [active]);
  return createPortal(
    <div
      role="listbox"
      aria-label={`${label} options`}
      id={id}
      className="agent-selector-options aw-option-list"
      ref={menu}
    >
      {choices.map((choice, index) => (
        <button
          type="button"
          role="option"
          key={choice.id}
          id={`${id}-${index}`}
          tabIndex={-1}
          aria-selected={choice.id === value}
          data-active={active === index}
          value={choice.id}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => choose(index)}
        >
          <span aria-hidden="true">{choice.id === value ? "✓" : ""}</span>
          {choice.name}
        </button>
      ))}
    </div>,
    anchor.closest("dialog") ?? document.body,
  );
}
