import React, { useEffect, useState } from "react";

export type SessionCardSurface = "sidebar" | "board";
interface DetailsPreference { expanded: boolean; overrides: Record<string, boolean> }
export interface SessionCardDetails {
  isExpanded: (id: string) => boolean;
  setAll: (expanded: boolean) => void;
  toggle: (id: string) => void;
}
const empty = (): DetailsPreference => ({ expanded: false, overrides: {} });

function read(key: string): DetailsPreference {
  try {
    const value = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (!value || typeof value.expanded !== "boolean") return empty();
    return { expanded: value.expanded, overrides: Object.fromEntries(Object.entries(value.overrides ?? {}).filter(([id, expanded]) => id.length > 0 && typeof expanded === "boolean")) as Record<string, boolean> };
  } catch { return empty(); }
}

/** Browser-only display preferences; never change a native session or its data. */
export function useSessionCardDetails(surface: SessionCardSurface, backendId: string): SessionCardDetails {
  const key = `agent-workbench.card-details.v1.${surface}.${backendId}`;
  const [saved, setSaved] = useState(() => ({ key, value: read(key) }));
  const value = saved.key === key ? saved.value : read(key);
  useEffect(() => {
    setSaved({ key, value: read(key) });
    const changed = (event: StorageEvent) => { if (event.key === key || event.key === null) setSaved({ key, value: read(key) }); };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [key]);
  useEffect(() => {
    // A backend switch must not write the previous backend's preferences here.
    if (saved.key !== key) return;
    try { window.localStorage.setItem(key, JSON.stringify(saved.value)); } catch { /* Keep toggles usable when storage is unavailable. */ }
  }, [key, saved]);
  return {
    isExpanded: (id) => typeof value.overrides[id] === "boolean" ? value.overrides[id]! : value.expanded,
    setAll: (expanded) => setSaved({ key, value: { expanded, overrides: {} } }),
    toggle: (id) => setSaved((current) => {
      const previous = current.key === key ? current.value : read(key);
      const expanded = !(typeof previous.overrides[id] === "boolean" ? previous.overrides[id] : previous.expanded);
      const overrides = { ...previous.overrides, [id]: expanded };
      if (expanded === previous.expanded) delete overrides[id];
      return { key, value: { expanded: previous.expanded, overrides } };
    }),
  };
}

export function CardDetailsIcon({ expanded }: { expanded: boolean }): React.JSX.Element {
  return <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" viewBox="0 0 24 24">
    <path d={expanded ? "m7 9 5-5 5 5M5 14h14M5 19h14" : "M5 5h14M5 10h14M7 15l5 5 5-5"} />
  </svg>;
}

export function SessionCardDetailsButton({ surface, expanded, disabled, onToggle }: {
  surface: SessionCardSurface; expanded: boolean; disabled?: boolean; onToggle: () => void;
}): React.JSX.Element {
  const label = `${expanded ? "Collapse" : "Expand"} all ${surface === "board" ? "Board" : "sidebar"} cards`;
  return <button aria-expanded={expanded} aria-label={label} className="secondary compact-button session-card-details-toggle" disabled={disabled}
    onClick={onToggle} title={label} type="button"><CardDetailsIcon expanded={expanded} /></button>;
}
