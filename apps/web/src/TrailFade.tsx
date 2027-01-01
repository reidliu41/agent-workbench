import React, { useLayoutEffect, useRef, useState } from "react";

export default function TrailFade({ seconds, save, min, max, initial }: {
  seconds: number; save: (value: string) => void; min: number; max: number; initial: number;
}) {
  // Preview the value locally while dragging. Other panes only update on release.
  const [draft, setDraft] = useState<number | null>(null);
  const slider = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const input = slider.current;
    return () => {
      if (document.activeElement === input) previousFocus.current?.focus({ preventScroll: true });
    };
  }, []);
  const value = draft ?? seconds;
  return <div className="trail-fade">
    <strong>Fade time</strong>
    <output>{value.toFixed(1)} s</output>
    <button type="button" disabled={value === initial} onClick={() => save(String(initial))}
      title="Reset fade time to 1 second" aria-label="Reset fade time">Reset</button>
    <input ref={slider} type="range" aria-label="Fade time" aria-valuetext={value + " seconds"}
      min={min} max={max} step={0.1} value={value}
      onMouseDown={event => event.stopPropagation()}
      onPointerDown={event => {
        if (document.activeElement !== event.currentTarget && document.activeElement instanceof HTMLElement) {
          previousFocus.current = document.activeElement;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        setDraft(seconds);
      }}
      onChange={event => draft === null ? save(event.currentTarget.value) : setDraft(event.currentTarget.valueAsNumber)}
      onPointerUp={event => {
        save(event.currentTarget.value);
        setDraft(null);
      }}
      onPointerCancel={() => setDraft(null)} />
  </div>;
}
