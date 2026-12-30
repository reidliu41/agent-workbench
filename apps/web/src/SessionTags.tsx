import type { SessionTag } from "@agent-workbench/protocol";
import { Badge, Button, Input } from "@madronis/react";
import type React from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

function tagForeground(color: string): string {
  const channels = [1, 3, 5].map(
    (offset) => Number.parseInt(color.slice(offset, offset + 2), 16) / 255,
  );
  const linear = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  );
  const [red = 0, green = 0, blue = 0] = linear;
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return luminance > 0.179 ? "#000000" : "#ffffff";
}

export function SessionTagBadges({
  tags,
  ids,
  limit = 3,
}: {
  tags: SessionTag[];
  ids?: string[];
  limit?: number;
}): React.JSX.Element | null {
  const selected = tags.filter((tag) => ids?.includes(tag.id));
  if (!selected.length) return null;
  return (
    <span className="session-tag-badges">
      {selected.slice(0, limit).map((tag) => (
        <Badge
          className="session-tag-badge inline-block max-w-[120px] truncate px-1.5 py-[1px] text-[10px] leading-4 font-semibold"
          key={tag.id}
          style={{
            color: tagForeground(tag.color),
            borderColor: tag.color,
            backgroundColor: tag.color,
          }}
          title={tag.name}
        >
          {tag.name}
        </Badge>
      ))}
      {selected.length > limit ? (
        <Badge
          className="session-tag-more border-0 bg-transparent px-1 py-0 text-[10px]"
          title={selected
            .slice(limit)
            .map((tag) => tag.name)
            .join(", ")}
          tone="neutral"
        >
          +{selected.length - limit}
        </Badge>
      ) : null}
    </span>
  );
}

export function TagFilter({
  tags,
  selected,
  onChange,
  onManage,
  loaded,
  label = "Tags",
}: {
  tags: SessionTag[];
  selected: string[];
  onChange: (ids: string[]) => void;
  onManage: () => void;
  loaded: boolean;
  label?: string;
}): React.JSX.Element {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 420 });

  useLayoutEffect(() => {
    if (!open) return;
    const locate = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const top = Math.max(8, Math.min(rect.bottom + 7, window.innerHeight - 240));
      setPosition({
        left: Math.max(8, Math.min(rect.right - 280, window.innerWidth - 288)),
        top,
        maxHeight: window.innerHeight - top - 8,
      });
    };
    locate();
    window.addEventListener("resize", locate);
    panel.current?.querySelector("input")?.focus();
    return () => window.removeEventListener("resize", locate);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        !panel.current?.contains(event.target as Node) &&
        !trigger.current?.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const filtered = tags.filter((tag) =>
    tag.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  return (
    <>
      <Button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={label === "Highlight tags" ? "Highlight tags" : "Filter tags"}
        className={`secondary compact-button tag-filter-toggle h-auto min-h-[30px] px-[9px] py-1 text-xs ${selected.length ? "active" : ""}`}
        disabled={!loaded}
        onClick={() => setOpen((current) => !current)}
        ref={trigger}
        size="sm"
        variant="secondary"
      >
        {label}
        {selected.length ? ` (${selected.length})` : " · All"}
      </Button>
      {open
        ? createPortal(
            <div
              aria-label="Tag filter"
              className="tag-filter-panel"
              id={id}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpen(false);
                  trigger.current?.focus();
                }
              }}
              ref={panel}
              role="dialog"
              style={position}
            >
              <header>
                <strong>{label}</strong>
                <Button
                  className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                  disabled={!selected.length}
                  onClick={() => onChange([])}
                  size="sm"
                  variant="secondary"
                >
                  Clear
                </Button>
              </header>
              <Input
                aria-label="Search tags"
                className="min-h-0 border-0 p-0"
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search tags…"
                size="sm"
                type="search"
                value={query}
              />
              <div className="tag-filter-list">
                {filtered.map((tag) => (
                  <label key={tag.id}>
                    <input
                      checked={selected.includes(tag.id)}
                      onChange={(event) =>
                        onChange(
                          event.target.checked
                            ? [...selected, tag.id]
                            : selected.filter((item) => item !== tag.id),
                        )
                      }
                      type="checkbox"
                    />
                    <span className="tag-color-dot" style={{ backgroundColor: tag.color }} />
                    <span>{tag.name}</span>
                  </label>
                ))}
                {!filtered.length ? (
                  <p className="graph-muted">
                    {tags.length
                      ? "No matching tags."
                      : "Create tags to organize sessions across Stacks."}
                  </p>
                ) : null}
              </div>
              <footer>
                <small>Matches any selected tag</small>
                <Button
                  className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                  onClick={() => {
                    setOpen(false);
                    onManage();
                  }}
                  size="sm"
                  variant="secondary"
                >
                  Manage tags
                </Button>
              </footer>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
