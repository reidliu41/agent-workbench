import { IconButton } from "@madronis/react";
import type React from "react";
import { useEffect, useState } from "react";

const minZoom = 80;
const maxZoom = 200;
const zoomStep = 10;

export function useTerminalZoom(storageKey: string, defaultZoom = 120) {
  const [zoom, setZoom] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(storageKey));
      return Number.isFinite(saved) && saved >= minZoom && saved <= maxZoom
        ? Math.round(saved / zoomStep) * zoomStep
        : defaultZoom;
    } catch {
      return defaultZoom;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, String(zoom));
    } catch {
      /* Keep this pane usable when browser storage is unavailable. */
    }
  }, [storageKey, zoom]);
  return [zoom, setZoom] as const;
}

// `target` labels the zoom surface (Terminal, Shell or PR) so each one keeps
// its own persistent preference.
export function TerminalZoomControls({
  zoom,
  setZoom,
  target = "Terminal",
}: {
  zoom: number;
  setZoom: React.Dispatch<React.SetStateAction<number>>;
  target?: "Terminal" | "Shell" | "PR";
}): React.JSX.Element {
  const label = target === "Terminal" ? "Zoom" : `${target} zoom`;
  return (
    <div aria-label={`${target} zoom`} className="terminal-zoom-controls" role="toolbar">
      <IconButton
        aria-label={`${label} out`}
        className="size-[26px] min-h-[26px] rounded-none border-0 bg-transparent text-[color:var(--aw-text)] hover:bg-[var(--aw-control-hover)]"
        disabled={zoom <= minZoom}
        onClick={() => setZoom((current) => Math.max(minZoom, current - zoomStep))}
        size="sm"
        title="Zoom out"
        variant="ghost"
      >
        −
      </IconButton>
      <output aria-label={`${target} zoom percentage`} aria-live="polite">
        {zoom}%
      </output>
      <IconButton
        aria-label={`${label} in`}
        className="size-[26px] min-h-[26px] rounded-none border-0 bg-transparent text-[color:var(--aw-text)] hover:bg-[var(--aw-control-hover)]"
        disabled={zoom >= maxZoom}
        onClick={() => setZoom((current) => Math.min(maxZoom, current + zoomStep))}
        size="sm"
        title="Zoom in"
        variant="ghost"
      >
        +
      </IconButton>
    </div>
  );
}
