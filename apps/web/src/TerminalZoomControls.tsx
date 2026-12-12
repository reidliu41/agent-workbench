import React, { useEffect, useState } from "react";

const minZoom = 80, maxZoom = 200, zoomStep = 10;

export function useTerminalZoom(storageKey: string, defaultZoom = 120) {
  const [zoom, setZoom] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(storageKey));
      return Number.isFinite(saved) && saved >= minZoom && saved <= maxZoom ? Math.round(saved / zoomStep) * zoomStep : defaultZoom;
    } catch { return defaultZoom; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(storageKey, String(zoom)); } catch { /* Keep this pane usable when browser storage is unavailable. */ }
  }, [storageKey, zoom]);
  return [zoom, setZoom] as const;
}

export function TerminalZoomControls({ zoom, setZoom, shell = false }: {
  zoom: number;
  setZoom: React.Dispatch<React.SetStateAction<number>>;
  shell?: boolean;
}): React.JSX.Element {
  return <div aria-label={shell ? "Shell zoom" : "Terminal zoom"} className="terminal-zoom-controls">
    <button aria-label={shell ? "Shell zoom out" : "Zoom out"} disabled={zoom <= minZoom}
      onClick={() => setZoom((current) => Math.max(minZoom, current - zoomStep))} title="Zoom out" type="button">−</button>
    <output aria-label={shell ? "Shell zoom percentage" : "Terminal zoom percentage"} aria-live="polite">{zoom}%</output>
    <button aria-label={shell ? "Shell zoom in" : "Zoom in"} disabled={zoom >= maxZoom}
      onClick={() => setZoom((current) => Math.min(maxZoom, current + zoomStep))} title="Zoom in" type="button">+</button>
  </div>;
}
