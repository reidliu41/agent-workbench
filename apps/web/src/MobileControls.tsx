import { apiFetch } from "./gatewayAuth";
import React, { useEffect, useRef, useState } from "react";
import { mobileTokenKey } from "./mobile";
import type { WorkspaceView } from "./useWorkspaceNavigation";

const terminalKeys = [
  ["Escape", "Esc"], ["ArrowLeft", "←"], ["ArrowUp", "↑"], ["ArrowDown", "↓"], ["ArrowRight", "→"], ["Enter", "Enter"],
] as const;
export type MobileTerminalKey = typeof terminalKeys[number][0];
export type AttachImages = (images: File[], signal: AbortSignal, progress: (current: number) => void) => Promise<void>;

export function MobileTerminalKeys({ disabled, send, attach, camera }: {
  disabled: boolean; send: (key: MobileTerminalKey) => void; attach?: AttachImages; camera?: React.Ref<HTMLInputElement>;
}) {
  return <div className="mobile-terminal-keys" data-images={!!attach} role="group" aria-label="Terminal keys">
    {attach && <MobileImageButton disabled={disabled} attach={attach} camera={camera} />}
    {terminalKeys.map(([key, label]) => <button key={key} type="button" aria-label={key} disabled={disabled}
      className="secondary" onMouseDown={event => event.preventDefault()} onClick={() => send(key)}>{label}</button>)}
  </div>;
}

function MobileImageButton({ disabled, attach, camera }: { disabled: boolean; attach: AttachImages; camera?: React.Ref<HTMLInputElement> }) {
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController>(undefined);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (disabled) {
      setProgress("");
      setError("");
    }
    return () => {
      request.current?.abort();
      request.current = undefined;
    };
  }, [disabled]);

  async function select(input: HTMLInputElement) {
    const images = Array.from(input.files ?? []);
    input.value = ""; // Allow selecting the same screenshot again.
    if (!images.length || disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    try {
      await attach(images, controller.signal, n => setProgress(`Uploading image ${n} of ${images.length}…`));
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Could not attach images.");
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        if (!controller.signal.aborted) setProgress("");
      }
    }
  }

  return <>
    <input hidden ref={picker} type="file" accept="image/*" multiple onChange={e => void select(e.currentTarget)} />
    <input hidden ref={camera} type="file" accept="image/*" capture="environment" disabled={disabled || !!progress}
      onChange={e => void select(e.currentTarget)} />
    <button className="secondary mobile-attach" type="button" aria-label="Attach images" disabled={disabled || !!progress}
      onMouseDown={event => event.preventDefault()} onClick={() => picker.current?.click()}>
      <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <circle cx="8.5" cy="9" r="1.5" />
        <path d="m3.5 17 4-4 3 3 5-6 5.5 6" />
      </svg>
    </button>
    {(progress || error) && <div className="mobile-attach-notice">
      <span role={error ? "alert" : "status"}>{error || progress}</span>
      <button type="button" className="secondary" aria-label={error ? "Dismiss upload error" : "Cancel upload"}
        onClick={() => { request.current?.abort(); request.current = undefined; setProgress(""); setError(""); }}>×</button>
    </div>}
  </>;
}

const session = ["session", "Sessions", "M4 4h16v12H9l-5 4z M8 8h8 M8 12h5"] as const;
const board = ["board", "Board", "M3 4h18v16H3z M9 4v16 M15 4v16"] as const;
const notes = ["notes", "Note Board", "M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM2 8h4m-4 8h4m3-4 2.5 2.5L16 10"] as const;
const graph = ["graph", "Graph", "M3 3h6v6H3z M15 15h6v6h-6z M6 9v6q0 3 3 3h6 M15 3h6v6h-6z M9 6h6"] as const;
const prs = ["prs", "PR", "M6 8v8M18 16v-6q0-4-4-4h-3m3-3-3 3 3 3 M8 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M8 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M20 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0"] as const;
const settings = ["settings", "Settings", "M3 6h5m4 0h9 M8 4h4v4H8z M3 17h10m4 0h4 M13 15h4v4h-4z"] as const;

export const desktopViews = [settings, graph, board, notes, [...prs, "Pull requests"]] as const;
const tabs = [session, board, [notes[0], "Notes", notes[2]], graph, prs, settings] as const;

export function MobileNavigation({ view, onChange }: { view: WorkspaceView; onChange: (view: WorkspaceView) => void }) {
  return <nav className="mobile-nav" aria-label="Workspace views">
    {tabs.map(([id, name, path]) => <button key={id} type="button" aria-current={id === view ? "page" : undefined} onClick={() => onChange(id)}>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"><path d={path} /></svg>
      {name}
    </button>)}
  </nav>;
}

// An installed web app may have separate storage from the phone browser.
export function MobileLogin() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return <main className="mobile-login"><form onSubmit={async event => {
    event.preventDefault();
    if (busy) return;
    const value = String(new FormData(event.currentTarget).get("access")).trim();
    setBusy(true);
    try {
      const credential = /^https?:/i.test(value) ? new URL(value).searchParams.get("token") : value;
      if (!credential) { setError("Paste the private link printed by aw url."); return; }
      const result = await apiFetch(credential, "/api/backends");
      if (!result.ok) { setError("Check the token for this Workbench server."); return; }
      localStorage.setItem(mobileTokenKey, credential);
      location.reload();
    } catch { setError("Could not connect. Check the link and your network."); }
    finally { setBusy(false); }
  }}>
    <span className="brand-mark">AW</span>
    <h1>Agent Workbench</h1>
    <p>Run <code>aw url</code> on your computer and paste the private link for this server.</p>
    <label>Workbench link or token<input type="password" name="access" autoComplete="off" required /></label>
    {error && <p role="alert">{error}</p>}
    <button type="submit" disabled={busy}>{busy ? "Connecting…" : "Connect"}</button>
  </form></main>;
}
