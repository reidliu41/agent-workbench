import type React from "react";
import { useCallback, useId, useRef, useState } from "react";
import { type Choice, OptionList } from "./OptionList";

export function ChoiceSelect({
  label,
  value,
  choices,
  onChange,
  disabled,
  onOpen,
  className,
  children,
}: {
  label: string;
  value: string;
  choices: Choice[];
  onChange: (value: string) => void;
  disabled?: boolean;
  onOpen?: () => void;
  className?: string;
  children?: React.ReactNode;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const prefix = useRef({ text: "", time: 0 });
  const [active, setActive] = useState<number | null>(null);
  const selected = choices.findIndex((c) => c.id === value);
  const open = active !== null;
  function highlight(index: number) {
    if (!open) onOpen?.();
    setActive(index);
  }
  const close = useCallback(() => {
    setActive(null);
    prefix.current.text = "";
  }, []);
  function choose(index: number) {
    const choice = choices[index];
    close();
    trigger.current?.focus({ preventScroll: true });
    if (choice && choice.id !== value) onChange(choice.id);
  }
  function keyDown(e: React.KeyboardEvent) {
    if (e.key === "Tab") return close();
    if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
    const count = choices.length;
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      highlight(
        active === null
          ? Math.max(selected, 0)
          : (active + (e.key === "ArrowDown" ? 1 : -1) + count) % count,
      );
    } else if (e.key === "Home" || e.key === "End") {
      highlight(e.key === "Home" ? 0 : count - 1);
    } else if ((e.key === "Enter" || e.key === " ") && active !== null) {
      choose(active);
    } else if (e.key.length === 1 && e.key !== " ") {
      const now = Date.now();
      const text =
        (now - prefix.current.time < 650 ? prefix.current.text : "") + e.key.toLowerCase();
      prefix.current = { time: now, text };
      const index = choices.findIndex((c) => c.name.toLowerCase().startsWith(text));
      if (index >= 0) highlight(index);
    } else return;
    e.preventDefault();
  }
  return (
    <>
      <button
        className={className ?? "agent-select aw-choice"}
        type="button"
        role="combobox"
        aria-label={label}
        value={value}
        ref={trigger}
        disabled={disabled || !choices.length}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        onKeyDown={keyDown}
        onClick={() => (open ? close() : highlight(Math.max(0, selected)))}
      >
        {children}
        <span>{choices[selected]?.name ?? value}</span>
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="m4 6 4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {active !== null && trigger.current && (
        <OptionList
          anchor={trigger.current}
          id={id}
          label={label}
          choices={choices}
          value={value}
          active={active}
          choose={choose}
          close={close}
        />
      )}
    </>
  );
}
