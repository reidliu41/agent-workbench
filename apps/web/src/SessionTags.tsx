import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SessionTag } from "@agent-workbench/protocol";

function tagForeground(color: string): string {
  const channels = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
  return luminance > 0.179 ? "#000000" : "#ffffff";
}

export function SessionTagBadges({ tags, ids, limit = 3 }: { tags: SessionTag[]; ids?: string[]; limit?: number }): React.JSX.Element | null {
  const selected = tags.filter((tag) => ids?.includes(tag.id));
  if (!selected.length) return null;
  return <span className="session-tag-badges">{selected.slice(0, limit).map((tag) => <span className="session-tag-badge" key={tag.id} style={{ color: tagForeground(tag.color), borderColor: tag.color, backgroundColor: tag.color }} title={tag.name}>{tag.name}</span>)}
    {selected.length > limit ? <span className="session-tag-more" title={selected.slice(limit).map((tag) => tag.name).join(", ")}>+{selected.length - limit}</span> : null}</span>;
}

export function TagFilter({ tags, selected, onChange, onManage, loaded, label = "Tags" }: {
  tags: SessionTag[]; selected: string[]; onChange: (ids: string[]) => void; onManage: () => void; loaded: boolean; label?: string;
}): React.JSX.Element {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false), [query, setQuery] = useState("");
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 420 });
  useLayoutEffect(() => {
    if (!open) return;
    const locate = () => {
      const rect = trigger.current!.getBoundingClientRect();
      const top = Math.max(8, Math.min(rect.bottom + 7, window.innerHeight - 240));
      setPosition({ left: Math.max(8, Math.min(rect.right - 280, window.innerWidth - 288)), top, maxHeight: window.innerHeight - top - 8 });
    };
    locate(); window.addEventListener("resize", locate); panel.current?.querySelector("input")?.focus();
    return () => window.removeEventListener("resize", locate);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside); return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const filtered = tags.filter((tag) => tag.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <>
    <button aria-controls={open ? id : undefined} aria-expanded={open} aria-haspopup="dialog" aria-label={label === "Highlight tags" ? "Highlight tags" : "Filter tags"} className={`secondary compact-button tag-filter-toggle ${selected.length ? "active" : ""}`} disabled={!loaded} onClick={() => setOpen((current) => !current)} ref={trigger} type="button">{label}{selected.length ? ` (${selected.length})` : " · All"}</button>
    {open ? createPortal(<div aria-label="Tag filter" className="tag-filter-panel" id={id} ref={panel} role="dialog" style={position} onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}>
      <header><strong>{label}</strong><button className="secondary compact-button" disabled={!selected.length} onClick={() => onChange([])} type="button">Clear</button></header>
      <input aria-label="Search tags" onChange={(event) => setQuery(event.target.value)} placeholder="Search tags…" type="search" value={query} />
      <div className="tag-filter-list">{filtered.map((tag) => <label key={tag.id}><input checked={selected.includes(tag.id)} onChange={(event) => onChange(event.target.checked ? [...selected, tag.id] : selected.filter((id) => id !== tag.id))} type="checkbox" /><span className="tag-color-dot" style={{ backgroundColor: tag.color }} /><span>{tag.name}</span></label>)}
        {!filtered.length ? <p className="graph-muted">{tags.length ? "No matching tags." : "Create tags to organize sessions across Stacks."}</p> : null}
      </div><footer><small>Matches any selected tag</small><button className="secondary compact-button" onClick={() => { setOpen(false); onManage(); }} type="button">Manage tags</button></footer>
    </div>, document.body) : null}
  </>;
}
