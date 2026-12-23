import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { BackendStatus } from "@agent-workbench/protocol";

export const agents = [{ id: "codex", name: "Codex CLI" }, { id: "claude", name: "Claude Code" }, { id: "opencode", name: "OpenCode" }, { id: "brainstorm-mix", name: "Mix" }];
export function isVisibleAgent(id: string): boolean { return agents.some((agent) => agent.id === id); }

const filters = [{ id: "all", name: "All agents" }, ...agents];
export function AgentSelector({ backends, value, onChange, filter }: { filter?: boolean; backends: BackendStatus[]; value: string; onChange: (id: string) => void }): React.JSX.Element {
  const choices = filter ? filters : agents;
  const [open, setOpen] = useState(false), [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const hoverOpened = useRef(false), closeTimer = useRef<number | undefined>(undefined);
  const id = useId();
  const openCodeReady = backends.some((backend) => backend.id === "opencode");
  const selected = choices.find((agent) => agent.id === value)?.name ?? backends.find((backend) => backend.id === value)?.name ?? value;
  function keepOpen(): void { if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current); closeTimer.current = undefined; }
  function close(focus = false): void { keepOpen(); hoverOpened.current = false; setOpen(false); if (focus) trigger.current?.focus({ preventScroll: true }); }
  function show(hover = false): void {
    keepOpen(); hoverOpened.current = hover;
    const index = Math.max(0, choices.findIndex((agent) => agent.id === value));
    setActive(index); setOpen(true);
    if (!hover) root.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[index]?.focus({ preventScroll: true });
  }
  useEffect(() => () => keepOpen(), []);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close(); };
    const blur = () => close();
    document.addEventListener("pointerdown", outside); window.addEventListener("blur", blur);
    return () => { document.removeEventListener("pointerdown", outside); window.removeEventListener("blur", blur); };
  }, [open]);
  useLayoutEffect(() => { if (open && !hoverOpened.current) root.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[active]?.focus({ preventScroll: true }); }, [open, active]);
  return <div className="agent-selector" ref={root} onPointerEnter={(event) => {
    if (event.pointerType === "mouse") { keepOpen(); if (!open) show(true); }
  }} onPointerLeave={(event) => {
    if (event.pointerType === "mouse" && open) { keepOpen(); closeTimer.current = window.setTimeout(() => close(Boolean(root.current?.contains(document.activeElement))), 160); }
  }} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) close(); }} onKeyDown={(event) => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === "Tab" && open) close(true);
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); if (!open) show(); else { keepOpen(); hoverOpened.current = false; setActive((current) => (current + (event.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length); }
    } else if (open && (event.key === "Home" || event.key === "End")) {
      event.preventDefault(); keepOpen(); hoverOpened.current = false;
      const index = event.key === "Home" ? 0 : choices.length - 1;
      setActive(index); root.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[index]?.focus({ preventScroll: true });
    }
  }}>
    <button aria-controls={id} aria-expanded={open} aria-haspopup="listbox" aria-label={filter ? "Filter agents" : "Agent"} className="agent-select secondary" onClick={(event) => hoverOpened.current && event.detail > 0 ? show() : open ? close(true) : show()}
      ref={trigger} role="combobox" type="button" value={value}><span>{selected}</span><svg aria-hidden="true" fill="none" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" /></svg></button>
    {open ? <div aria-label="Agents" className="agent-selector-options" id={id} role="listbox">
      {choices.map((agent, index) => <button aria-disabled={agent.id === "opencode" && !openCodeReady ? true : undefined} aria-selected={agent.id === value} data-backend-id={agent.id} key={agent.id}
        onClick={() => { if (agent.id === "opencode" && !openCodeReady) return; onChange(agent.id); close(true); }}
        onFocus={() => setActive(index)} role="option" tabIndex={index === active ? 0 : -1}
        title={agent.id === "opencode" && !openCodeReady ? "Restart Workbench to enable OpenCode" : undefined} type="button"><span aria-hidden="true">{agent.id === value ? "✓" : ""}</span>{agent.name}</button>)}
    </div> : null}
  </div>;
}
