import type { BackendStatus } from "@agent-workbench/protocol";
import { Badge } from "@madronis/react";
import { Check, ChevronDown } from "lucide-react";
import type React from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

export const agents = [
  { id: "codex", name: "Codex CLI" },
  { id: "claude", name: "Claude Code" },
  { id: "opencode", name: "OpenCode" },
  { id: "hermes", name: "Mad Hermes" },
  { id: "brainstorm-mix", name: "Brainstorm Mix" },
];

export function isVisibleAgent(id: string): boolean {
  return agents.some((agent) => agent.id === id);
}

function HermesBadge(): React.JSX.Element {
  return (
    <Badge
      aria-hidden="true"
      className="inline-flex size-[18px] min-h-[18px] shrink-0 justify-center rounded-[var(--ux-radius-sm)] border-0 p-0 text-[10px] leading-none"
      tone="accent"
    >
      H
    </Badge>
  );
}

export interface AgentSelectorProps {
  backends: BackendStatus[];
  onChange: (backendId: string) => void;
  value: string;
}

/** Themed agent picker with a hover menu that never steals terminal input
 * focus. Hover to open, keep the pointer inside to choose, move away to
 * collapse. Click, touch, Arrow keys, Home/End, Enter and Escape also work. */
export function AgentSelector({
  backends,
  onChange,
  value,
}: AgentSelectorProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const hoverOpened = useRef(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const id = useId();
  const registered = new Set(backends.map((backend) => backend.id));
  const unavailable = (agentId: string): boolean =>
    (agentId === "opencode" || agentId === "hermes") && !registered.has(agentId);
  const selected =
    agents.find((agent) => agent.id === value)?.name ??
    backends.find((backend) => backend.id === value)?.name ??
    value;

  function keepOpen(): void {
    if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }
  function close(focus = false): void {
    keepOpen();
    hoverOpened.current = false;
    setOpen(false);
    if (focus) trigger.current?.focus({ preventScroll: true });
  }
  function show(hover = false): void {
    keepOpen();
    hoverOpened.current = hover;
    const index = Math.max(
      0,
      agents.findIndex((agent) => agent.id === value),
    );
    setActive(index);
    setOpen(true);
    if (!hover) {
      root.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[index]?.focus({
        preventScroll: true,
      });
    }
  }

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The dismiss helper only reads refs and setState, so it must remain stable while the menu is open.
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) close();
    };
    const blur = (): void => close();
    document.addEventListener("pointerdown", outside);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", blur);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (open && !hoverOpened.current) {
      root.current
        ?.querySelectorAll<HTMLButtonElement>('[role="option"]')
        [active]?.focus({ preventScroll: true });
    }
  }, [open, active]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Custom combobox container; the trigger button carries the combobox role and keyboard users focus options directly.
    <div
      className="agent-selector"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) close();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        } else if (event.key === "Tab" && open) {
          close(true);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (!open) show();
          else {
            keepOpen();
            hoverOpened.current = false;
            setActive(
              (current) =>
                (current + (event.key === "ArrowDown" ? 1 : agents.length - 1)) % agents.length,
            );
          }
        } else if (open && (event.key === "Home" || event.key === "End")) {
          event.preventDefault();
          keepOpen();
          hoverOpened.current = false;
          const index = event.key === "Home" ? 0 : agents.length - 1;
          setActive(index);
          root.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[index]?.focus({
            preventScroll: true,
          });
        }
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") {
          keepOpen();
          if (!open) show(true);
        }
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse" && open) {
          keepOpen();
          closeTimer.current = window.setTimeout(
            () => close(Boolean(root.current?.contains(document.activeElement))),
            160,
          );
        }
      }}
      ref={root}
    >
      <button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label="Agent"
        className="agent-select"
        onClick={(event) => {
          if (hoverOpened.current && event.detail > 0) show();
          else if (open) close(true);
          else show();
        }}
        ref={trigger}
        role="combobox"
        type="button"
        value={value}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {value === "hermes" ? <HermesBadge /> : null}
          <span>{selected}</span>
        </span>
        <ChevronDown aria-hidden="true" size={14} />
      </button>
      {open ? (
        <div aria-label="Agents" className="agent-selector-options" id={id} role="listbox">
          {agents.map((agent, index) => (
            <button
              aria-disabled={unavailable(agent.id) ? true : undefined}
              aria-selected={agent.id === value}
              data-backend-id={agent.id}
              key={agent.id}
              onClick={() => {
                if (unavailable(agent.id)) return;
                onChange(agent.id);
                close(true);
              }}
              onFocus={() => setActive(index)}
              role="option"
              tabIndex={index === active ? 0 : -1}
              title={
                unavailable(agent.id) ? `Restart Workbench to enable ${agent.name}` : undefined
              }
              type="button"
            >
              <span aria-hidden="true" className="agent-selector-check">
                {agent.id === value ? <Check size={13} /> : null}
              </span>
              {agent.id === "hermes" ? <HermesBadge /> : null}
              {agent.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
