/// <reference types="vite/client" />

// A narrow desktop window still uses the desktop workspace. Keep the same
// mode across soft keyboard resizes and orientation changes.
export const mobile = typeof window !== "undefined" && (window.location.pathname === "/mobile/" ||
  (window.matchMedia("(max-width: 980px) and (pointer: coarse) and (hover: none)").matches &&
   !window.matchMedia("(any-pointer: fine)").matches));

export const mobileTokenKey = "agent-workbench-mobile-token";

export function prepareMobile(): void {
  const url = new URL(location.href);
  const fromDesktopEntry = url.pathname !== "/mobile/";
  url.pathname = "/mobile/";
  url.searchParams.delete("token");
  history.replaceState(history.state, "", url);
  document.documentElement.classList.add("aw-mobile");
  if (fromDesktopEntry) {
    for (const [rel, href] of [["manifest", "/mobile/app.webmanifest"], ["apple-touch-icon", "/mobile/aw-192.png"]] as const) {
      const link = document.createElement("link");
      link.rel = rel;
      link.href = href;
      document.head.append(link);
    }
    const color = document.createElement("meta");
    color.name = "theme-color";
    color.content = "#141d1e";
    document.head.append(color);
  }
  if (window.isSecureContext && "serviceWorker" in navigator && import.meta.env.PROD) {
    void navigator.serviceWorker.register("/mobile/sw.js", { scope: "/mobile/" })
      .catch(() => { /* Private browsing can disable service workers. */ });
  }
  const viewport = window.visualViewport;
  const root = document.documentElement;
  let frame = 0, settle = 0;
  const fit = () => {
    frame = 0;
    if (viewport && Math.abs(viewport.scale - 1) > 0.01) return;
    const height = Math.floor(viewport?.height ?? window.innerHeight);
    if (!height) return;
    const typing = document.activeElement?.classList.contains("xterm-helper-textarea");
    root.style.setProperty("--mobile-height", height + "px");
    root.style.setProperty("--mobile-top", Math.max(0, viewport?.offsetTop ?? 0) + "px");
    // The iOS keyboard can shrink only the visual viewport. A max-height
    // media query still sees the full page in that case.
    const compact = height <= 520 || window.innerHeight - height > 96;
    root.classList.toggle("terminal-compact", !!typing && compact);
    root.classList.toggle("terminal-short", !!typing && height < 310);
    root.classList.toggle("side-compact", compact);
    // Apply this with the viewport frame. A synchronous :focus rule moves
    // the tapped folder between the input losing focus and the click.
    root.classList.toggle("folder-typing", compact && !!document.activeElement?.matches(".new-session-path input"));
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(fit); };
  const focusChanged = () => {
    schedule();
    // Some web views report the final dimensions after the keyboard animation.
    window.clearTimeout(settle);
    settle = window.setTimeout(schedule, 360);
  };
  viewport?.addEventListener("resize", schedule);
  viewport?.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("pageshow", schedule);
  document.addEventListener("focusin", focusChanged);
  document.addEventListener("focusout", focusChanged);
  fit();
}
