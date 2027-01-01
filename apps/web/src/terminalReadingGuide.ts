export type TrailEffect = "Pen" | "Glow" | "Dots";
type Point = { x: number; y: number; time: number; distance: number };

// A soft stamp keeps an even stroke around corners without a full-pane blur.
function makeBrush(color: string, effect: TrailEffect) {
  const brush = document.createElement("canvas");
  brush.width = brush.height = 32;
  const ctx = brush.getContext("2d")!;
  const fill = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  if (effect === "Glow") {
    fill.addColorStop(0, "#ffffffad");
    fill.addColorStop(.2, color + "63");
    fill.addColorStop(.48, color + "15");
  } else {
    fill.addColorStop(0, color);
    fill.addColorStop(.67, color + "e0");
  }
  fill.addColorStop(1, color + "00");
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, 32, 32);
  return brush;
}

// Mouse coordinates only. Neither terminal cells nor the line-number gutter
// participate in sampling, drawing or hit testing.
export function attachReadingGuide(surface: HTMLElement, color: string, effect: TrailEffect, lifetimeMs: number, reach: number) {
  const size = reach + 24;
  // The canvas is positioned in the CLI pane, inside the output's padding.
  const host = surface.parentElement!;
  const canvas = document.createElement("canvas");
  canvas.className = "terminal-reading-guide";
  canvas.setAttribute("aria-hidden", "true");
  canvas.hidden = true;
  surface.after(canvas);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const points: Point[] = [];
  let brush: HTMLCanvasElement | undefined;
  let frame = 0;
  let fadeTimer = 0;

  function requestPaint() {
    if (fadeTimer) window.clearTimeout(fadeTimer);
    fadeTimer = 0;
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function clear() {
    if (frame) cancelAnimationFrame(frame);
    if (fadeTimer) window.clearTimeout(fadeTimer);
    frame = 0;
    fadeTimer = 0;
    points.length = 0;
    canvas.hidden = true;
  }

  function paint() {
    frame = 0;
    const now = performance.now();
    const head = points.at(-1);
    const life = reduced.matches ? Math.min(160, lifetimeMs) : lifetimeMs;
    if (!head || now - head.time >= life) return clear();
    while (points.length > 1 && points[1]!.time < now - life) points.shift();

    // The entire stroke fits in a small square regardless of window size.
    const bounds = host.getBoundingClientRect();
    let left = head.x, top = head.y;
    for (const point of points) {
      left = Math.min(left, point.x);
      top = Math.min(top, point.y);
    }
    left = Math.floor(left) - 12;
    top = Math.floor(top) - 12;
    const pixels = Math.round(size * Math.min(2, window.devicePixelRatio));
    if (canvas.width !== pixels || canvas.height !== pixels) {
      canvas.width = canvas.height = pixels;
      canvas.style.width = canvas.style.height = size + "px";
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return clear();
    brush ??= makeBrush(color, effect);
    const scale = pixels / size;
    ctx.setTransform(scale, 0, 0, scale, -left * scale, -top * scale);
    ctx.clearRect(left, top, size, size);

    const stamp = (x: number, y: number, strength: number) => {
      if (strength <= 0) return;
      const radius = (effect === "Glow" ? 9 : effect === "Dots" ? 2.8 : 2.3) * (.35 + .65 * strength);
      ctx.globalAlpha = strength * (effect === "Dots" ? .98 : .73);
      ctx.drawImage(brush!, x - radius, y - radius, 2 * radius, 2 * radius);
    };

    stamp(head.x, head.y, 1 - (now - head.time) / life);
    // Interpolate between mouse samples. Each part of the stroke ages
    // independently, so the oldest end disappears first when motion stops.
    const spacing = effect === "Dots" ? 9 : 1.3;
    let distance = head.distance - spacing;
    for (let i = points.length - 1; i > 0; i--) {
      const a = points[i - 1]!, b = points[i]!;
      for (; distance >= a.distance; distance -= spacing) {
        const f = (distance - a.distance) / (b.distance - a.distance);
        const age = now - (a.time + f * (b.time - a.time));
        const strength = 1 - Math.max(age / life, (head.distance - distance) / reach);
        stamp(a.x + f * (b.x - a.x), a.y + f * (b.y - a.y), strength);
      }
    }
    canvas.style.transform = "translate3d(" + (left - bounds.left) + "px," + (top - bounds.top) + "px,0)";
    canvas.hidden = false;
    // A long fade needs fewer repaints once the pointer stops. Movement
    // cancels the delay and draws on the very next frame.
    const elapsed = now - head.time;
    if (elapsed > 50 && life > 1500) {
      fadeTimer = window.setTimeout(requestPaint, Math.min(life / 120, life - elapsed));
    } else {
      frame = requestAnimationFrame(paint);
    }
  }

  const events = new AbortController();
  const options = { passive: true, signal: events.signal };
  surface.addEventListener("pointermove", event => {
    if (event.pointerType !== "mouse" || event.buttons) return clear();
    const x = event.clientX, y = event.clientY, time = performance.now();
    const last = points.at(-1);
    if (last && time - last.time < 110 && !reduced.matches) {
      const step = Math.hypot(x - last.x, y - last.y);
      if (step < .5) return;
      const distance = last.distance + step;
      points.push({ x, y, time, distance });
      // The half-pixel sampling floor bounds the point count even when
      // moving slowly. A fixed sample count would truncate longer trails.
      while (points.length > 2 && distance - points[1]!.distance >= reach) points.shift();
      const first = points[0]!;
      if (distance - first.distance > reach) {
        const next = points[1]!;
        const cut = distance - reach;
        const f = (cut - first.distance) / (next.distance - first.distance);
        first.x += f * (next.x - first.x);
        first.y += f * (next.y - first.y);
        first.time += f * (next.time - first.time);
        first.distance = cut;
      }
    } else {
      points.length = 0;
      points.push({ x, y, time, distance: 0 });
    }
    requestPaint();
  }, options);
  for (const event of ["pointerleave", "pointercancel", "pointerdown"]) surface.addEventListener(event, clear, options);
  surface.addEventListener("wheel", clear, { ...options, capture: true });
  surface.addEventListener("keydown", clear, { ...options, capture: true });
  window.addEventListener("blur", clear, options);
  document.addEventListener("visibilitychange", clear, options);
  return () => {
    events.abort();
    clear();
    canvas.remove();
  };
}
