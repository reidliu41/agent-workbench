import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { sameDirectoryPath } from "./directorySearch";

const storageKey = "agent-workbench.favorite-folders.v1";

function readFolders(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(stored)) return [];
    const folders: string[] = [];
    for (const path of stored) {
      if (typeof path === "string" && /^(?:\/|[A-Za-z]:[/\\]|\\\\)/.test(path) && !/[\u0000-\u001f\u007f]/.test(path)
        && !folders.some((folder) => sameDirectoryPath(folder, path))) folders.push(path);
    }
    return folders;
  } catch { return []; }
}

export function FavoriteFolders({ selected, loading, creating, onBrowse, onClear }: {
  selected?: string;
  loading: boolean;
  creating: boolean;
  onBrowse: (path: string) => Promise<void>;
  onClear: () => void;
}): React.JSX.Element {
  const [folders, setFolders] = useState(readFolders);
  const [notice, setNotice] = useState<string>();
  const sectionRef = useRef<HTMLElement>(null);
  const focusTarget = useRef<string | null | undefined>(undefined);
  const added = Boolean(selected && folders.some((path) => sameDirectoryPath(path, selected)));

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setFolders(readFolders());
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  useLayoutEffect(() => {
    const path = focusTarget.current;
    if (path === undefined || !sectionRef.current) return;
    focusTarget.current = undefined;
    const root = sectionRef.current;
    const next = [...root.querySelectorAll<HTMLButtonElement>(".new-session-favorite-open")].find((button) => button.title === path);
    // Adding disables its button; deleting removes the focused row. Keep
    // keyboard focus in the dialog without navigating another folder.
    (next ?? root.querySelector<HTMLButtonElement>("header > button:not(:disabled)") ?? root).focus();
  }, [folders]);

  function save(next: string[], focusPath: string | null): void {
    focusTarget.current = focusPath;
    setFolders(next);
    try { window.localStorage.setItem(storageKey, JSON.stringify(next)); setNotice(undefined); }
    catch { setNotice("Browser storage is unavailable. Favorites will stay only until this dialog closes."); }
  }

  return <section aria-label="Favorite folders" className="new-session-favorites" ref={sectionRef} tabIndex={-1}>
    <header><h3>Favorite folders</h3><button aria-label="Add current folder to favorites" className="secondary compact-button"
      disabled={creating || loading || !selected || added} onClick={() => { if (selected && !added) save([...folders, selected], selected); }}
      title={added ? "This folder is already saved" : "Save the selected folder for quick access"} type="button">{added ? "✓ Added" : "+ Add current"}</button></header>
    {folders.length ? <div aria-label="Saved favorite folders" className="new-session-favorites-list" role="list">
      {folders.map((path) => <div className="new-session-favorite" key={path} role="listitem">
        <input aria-label={`Select favorite folder ${path}`} checked={Boolean(selected && sameDirectoryPath(path, selected))}
          className="new-session-favorite-check" disabled={creating} onChange={(event) => { if (event.target.checked) void onBrowse(path); else onClear(); }}
          title={selected && sameDirectoryPath(path, selected) ? "Clear folder selection" : "Select this folder"} type="checkbox" />
        <button aria-current={selected && sameDirectoryPath(path, selected) ? "location" : undefined} aria-label={`Open favorite folder ${path}`}
          className="new-session-favorite-open" disabled={creating} onClick={() => void onBrowse(path)} title={path} type="button">
          <svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v12H3ZM3 6V4h7l2 2" /></svg><span>{path}</span>
        </button>
        <button aria-label={`Remove favorite folder ${path}`} className="new-session-favorite-remove" disabled={creating}
          onClick={() => {
            const remaining = folders.filter((folder) => folder !== path);
            save(remaining, remaining[Math.min(folders.indexOf(path), remaining.length - 1)] ?? null);
          }} title="Remove from favorites" type="button">×</button>
      </div>)}
    </div> : <p className="new-session-favorites-hint">Save a folder above for quick access.</p>}
    {notice ? <p className="new-session-favorites-hint" role="status">{notice}</p> : null}
  </section>;
}
