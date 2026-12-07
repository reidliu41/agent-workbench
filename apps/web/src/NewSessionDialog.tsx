import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DirectoryBrowserResponse } from "@agent-workbench/protocol";

export function NewSessionDialog({ backendName, creating, onBrowse, onCreate, onClose }: {
  backendName: string;
  creating: boolean;
  onBrowse: (path?: string) => Promise<DirectoryBrowserResponse>;
  onCreate: (cwd: string) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const [directory, setDirectory] = useState<DirectoryBrowserResponse>();
  const [path, setPath] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [hidden, setHidden] = useState(false);
  const version = useRef(0);
  const dialogRef = useRef<HTMLDivElement>(null);

  async function browse(nextPath?: string): Promise<void> {
    const request = ++version.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await onBrowse(nextPath);
      if (request !== version.current) return;
      setDirectory(result);
      setPath(result.path);
    } catch (failure) {
      if (request === version.current) { setDirectory(undefined); setError(failure instanceof Error ? failure.message : String(failure)); }
    } finally { if (request === version.current) setLoading(false); }
  }

  useEffect(() => { void browse(); return () => { version.current++; }; }, []);

  async function create(): Promise<void> {
    if (!directory || loading || creating || path.trim() !== directory.path) return;
    try { await onCreate(directory.path); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }

  return createPortal(
    <div className="modal-backdrop" onMouseDown={() => !creating && onClose()}>
      <div aria-labelledby="new-native-session-title" aria-modal="true" className="modal new-native-session-dialog" onMouseDown={(event) => event.stopPropagation()} ref={dialogRef} role="dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !creating) { event.preventDefault(); onClose(); }
          if (event.key !== "Tab") return;
          const controls = [...dialogRef.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')];
          const first = controls[0], last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }}>
        <header><div><h2 id="new-native-session-title">New session</h2><p>Choose a folder for {backendName}.</p></div><button aria-label="Close" className="secondary compact-button" disabled={creating} onClick={onClose} type="button">×</button></header>
        <form className="new-session-path" onSubmit={(event) => { event.preventDefault(); void browse(path); }}>
          <label><span>Folder</span><input aria-label="Folder path" autoFocus disabled={creating} onChange={(event) => setPath(event.target.value)} placeholder="Loading Home…" value={path} /></label>
          <button className="secondary" disabled={creating || loading || !path.trim()} type="submit">Go</button>
        </form>
        <div className="new-session-directory-tools">
          <button className="secondary compact-button" disabled={creating || loading} onClick={() => void browse()} type="button">Home</button>
          <button className="secondary compact-button" disabled={creating || loading || !directory?.parentPath} onClick={() => void browse(directory?.parentPath)} type="button">↑ Up</button>
          <label><input checked={hidden} disabled={creating} onChange={(event) => setHidden(event.target.checked)} type="checkbox" />Show hidden</label>
        </div>
        {error ? <p className="error" role="alert">{error}</p> : null}
        <div aria-busy={loading} aria-label="Folders" className="new-session-folder-list">
          {loading ? <p className="empty">Loading folders…</p> : directory?.entries.filter((entry) => hidden || !entry.hidden).map((entry) =>
            <button className="new-session-folder" disabled={creating} key={entry.path} onClick={() => void browse(entry.path)} title={entry.path} type="button">
              <svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v12H3ZM3 6V4h7l2 2" /></svg>
              <strong>{entry.name}</strong>{entry.gitRepository ? <small>Git</small> : null}<span aria-hidden="true">›</span>
            </button>)}
          {!loading && directory && directory.entries.every((entry) => !hidden && entry.hidden) ? <p className="empty">No subfolders. You can use this folder.</p> : null}
        </div>
        <footer><small title={directory?.path}>{directory?.path ?? "Choose a folder"}</small><button className="secondary" disabled={creating} onClick={onClose} type="button">Cancel</button>
          <button disabled={creating || loading || !directory || path.trim() !== directory.path} onClick={() => void create()} type="button">{creating ? "Starting…" : "Create session"}</button></footer>
      </div>
    </div>, document.body,
  );
}
