import React, { useLayoutEffect, useRef, useState } from "react";
import type { TrailEffect } from "./terminalReadingGuide";

interface Range {
  min: number;
  max: number;
  step: number;
  initial: number;
  value: number;
  save: (value: string) => void;
}

function TrailSlider({ label, unit, range }: { label: string; unit: "s" | "px"; range: Range }) {
  const { min, max, step, initial, save } = range;
  // Preview the value locally while dragging. Other panes only update on release.
  const [draft, setDraft] = useState<number | null>(null);
  const value = draft ?? range.value;
  const text = value.toFixed(unit === "s" ? 1 : 0) + " " + unit;
  const reset = "Reset " + label.toLowerCase();
  return <div className="trail-slider">
    <strong>{label}</strong>
    <output>{text}</output>
    <button type="button" disabled={value === initial} onClick={() => save(String(initial))}
      title={reset + " to " + initial + " " + unit} aria-label={reset}>Reset</button>
    <input type="range" aria-label={label} aria-valuetext={text}
      min={min} max={max} step={step} value={value}
      onMouseDown={event => event.stopPropagation()}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDraft(range.value);
      }}
      onChange={event => draft === null ? save(event.currentTarget.value) : setDraft(event.currentTarget.valueAsNumber)}
      onPointerUp={event => {
        if (draft !== null) save(event.currentTarget.value);
        setDraft(null);
      }}
      onPointerCancel={() => setDraft(null)} />
  </div>;
}

export default function TrailSettings({ colors, color, setColor, trailEffects, effect, setStyle, fade, length }: {
  colors: readonly (readonly [string, string])[];
  color: string;
  setColor: (name: string) => void;
  trailEffects: TrailEffect[];
  effect: TrailEffect;
  setStyle: (name: string) => void;
  fade: Range;
  length: Range;
}) {
  // Restore the original terminal focus even if the user adjusts both sliders.
  const sliders = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = sliders.current;
    const previous = document.activeElement;
    return () => {
      if (panel?.contains(document.activeElement) && previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, []);
  return <>
    <strong>Color</strong>
    <div className="trail-colors">
      {colors.map(([name, hex]) => <button key={name} type="button" title={name} aria-label={name} aria-pressed={color === hex}
        style={{color:hex}} onClick={() => setColor(name)}>
        <span>{color === hex && <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="m3 8 3 3 7-7" /></svg>}</span>
      </button>)}
    </div>
    <strong>Effect</strong>
    {trailEffects.map(name => <button key={name} type="button" className="trail-effect" aria-pressed={effect === name} onClick={() => setStyle(name)}>
      <svg aria-hidden="true" width="64" height="18" viewBox="0 0 64 18" fill="none" stroke={color} strokeLinecap="round">
        <path d="M4 13C19 13 15 3 32 9S49 15 59 4" strokeWidth={name === "Dots" ? 3.5 : 2.5} strokeDasharray={name === "Dots" ? ".1 6" : undefined}
          style={name === "Glow" ? {filter:"drop-shadow(0 0 3px " + color + ")"} : undefined} />
      </svg>
      {name}{effect === name && <span aria-hidden="true">✓</span>}
    </button>)}
    <div ref={sliders}>
      <TrailSlider label="Fade time" unit="s" range={fade} />
      <TrailSlider label="Trail length" unit="px" range={length} />
    </div>
  </>;
}
