import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DirectoryBrowserResponse } from "@agent-workbench/protocol";
import { directorySearch, matchingDirectories, sameDirectoryPath } from "./directorySearch";
import { FavoriteFolders } from "./FavoriteFolders";

export function NewSessionDialog({ backendName, creating, onBrowse, onCreate, onClose }: {
  backendName: string;
  creating: boolean;
  onBrowse: (path?: string, signal?: AbortSignal) => Promise<DirectoryBrowserResponse>;
  onCreate: (cwd: string, name?: string) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const [directory, setDirectory] = useState<DirectoryBrowserResponse>();
  const [path, setPath] = useState("");
  const [name, setName] = useState("New session");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [hidden, setHidden] = useState(false);
  const [query, setQuery] = useState<{ parent: string; prefix: string; target: string }>();
  const version = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  const cache = useRef(new Map<string, { value: DirectoryBrowserResponse; at: number }>());
  const home = useRef("");
  const base = useRef("");
  const composing = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const initialized = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  function cancelPending(): number {
    if (timer.current !== undefined) window.clearTimeout(timer.current);
    timer.current = undefined;
    controller.current?.abort();
    controller.current = undefined;
    return ++version.current;
  }

  function remember(result: DirectoryBrowserResponse): void {
    cache.current.delete(result.path);
    cache.current.set(result.path, { value: result, at: Date.now() });
    if (cache.current.size > 20) cache.current.delete(cache.current.keys().next().value!);
  }

  async function browse(nextPath?: string): Promise<void> {
    const request = cancelPending();
    const abort = new AbortController(); controller.current = abort;
    setLoading(true);
    setError(undefined);
    try {
      const result = await onBrowse(nextPath, abort.signal);
      if (request !== version.current) return;
      remember(result);
      if (nextPath === undefined) home.current = result.path;
      base.current = result.path;
      setDirectory(result);
      setPath(result.path);
      setQuery({ parent: result.path, prefix: "", target: result.path });
    } catch (failure) {
      if (request === version.current) { setDirectory(undefined); setError(failure instanceof Error ? failure.message : String(failure)); }
    } finally { if (request === version.current) { initialized.current = true; setLoading(false); } }
  }

  function edit(value: string): void {
    const request = cancelPending();
    setPath(value);
    setError(undefined);
    if (composing.current) { setLoading(true); return; }
    const search = directorySearch(value, base.current || home.current || "/", home.current || base.current || "/");
    setQuery(search);
    const known = cache.current.get(search.parent);
    if (known && Date.now() - known.at < 10000) { setDirectory(known.value); setLoading(false); return; }
    setDirectory(known?.value);
    setLoading(true);
    // Only changing the parent directory needs a request. Prefix matching is
    // immediate against cached entries and never rewrites the input/caret.
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      const abort = new AbortController(); controller.current = abort;
      void onBrowse(search.parent, abort.signal).then((result) => {
        if (request !== version.current) return;
        remember(result); setDirectory(result);
      }).catch((failure: unknown) => {
        if (request === version.current) { setDirectory(undefined); setError(failure instanceof Error ? failure.message : String(failure)); }
      }).finally(() => { if (request === version.current) setLoading(false); });
    }, 150);
  }

  useEffect(() => { void browse(); return () => { cancelPending(); }; }, []);
  useEffect(() => {
    if (!loading && !focused.current) { focused.current = true; inputRef.current?.focus(); }
  }, [loading]);

  const matches = directory ? matchingDirectories(directory.entries, query?.prefix ?? "", hidden) : [];
  const resolved = directory && query && sameDirectoryPath(directory.path, query.parent);
  const selected = !path.trim() ? undefined : resolved && sameDirectoryPath(query.target, directory.path) ? directory.path
    : resolved ? matches.find((entry) => sameDirectoryPath(entry.path, query.target))?.path : undefined;
  const up = selected && directory && !sameDirectoryPath(selected, directory.path) ? directory.path : directory?.parentPath;
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = 0; }, [directory?.path, query?.prefix, hidden]);

  function go(): void {
    if (creating || composing.current) return;
    if (!loading && query?.prefix && !selected && matches.length > 1) { setError("Choose a matching folder, or keep typing."); return; }
    const target = query?.prefix && matches.length === 1 ? matches[0]!.path : query?.target ?? path;
    if (target.trim()) void browse(target);
  }

  async function create(): Promise<void> {
    if (!selected || loading || creating || composing.current) return;
    const customName = name.trim();
    try { await onCreate(selected, customName && customName !== "New session" ? customName : undefined); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }

  return createPortal(
    <div className="modal-backdrop" onMouseDown={() => !creating && onClose()}>
      <div aria-labelledby="new-native-session-title" aria-modal="true" className="modal new-native-session-dialog" onMouseDown={(event) => event.stopPropagation()} ref={dialogRef} role="dialog"
        onKeyDown={(event) => {
          if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && !creating) { event.preventDefault(); onClose(); }
          if (event.key !== "Tab") return;
          const controls = [...dialogRef.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')];
          const first = controls[0], last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }}>
        <header><div><h2 id="new-native-session-title">New session</h2><p>Choose a folder for {backendName}.</p></div><button aria-label="Close" className="secondary compact-button" disabled={creating} onClick={onClose} type="button">×</button></header>
        <label className="new-session-name"><span>Session name</span><input aria-label="Session name" autoComplete="off" disabled={creating} maxLength={200} onChange={(event) => setName(event.target.value)} placeholder="New session" value={name} /></label>
        <form className="new-session-path" onSubmit={(event) => { event.preventDefault(); go(); }}>
          <label><span>Folder</span><input aria-label="Folder path" autoComplete="off" autoFocus disabled={creating || !initialized.current} ref={inputRef}
            onChange={(event) => edit(event.target.value)} onCompositionStart={() => { composing.current = true; cancelPending(); setLoading(true); }}
            onCompositionEnd={(event) => { composing.current = false; edit(event.currentTarget.value); }}
            onKeyDown={(event) => { if (event.key === "Enter" && !composing.current && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); go(); } }}
            placeholder="Type a folder path…" value={path} /></label>
          <button className="secondary" disabled={creating || !path.trim()} type="submit">Go</button>
        </form>
        <FavoriteFolders creating={creating} loading={loading} onBrowse={browse} onClear={() => edit("")} selected={selected} />
        <div className="new-session-directory-tools">
          <button className="secondary compact-button" disabled={creating} onClick={() => void browse()} type="button">Home</button>
          <button className="secondary compact-button" disabled={creating || !up} onClick={() => void browse(up)} type="button">↑ Up</button>
          <label><input checked={hidden} disabled={creating} onChange={(event) => setHidden(event.target.checked)} type="checkbox" />Show hidden</label>
        </div>
        {error ? <p className="error" role="alert">{error}</p> : null}
        <div aria-busy={loading} aria-label="Folders" className="new-session-folder-list" ref={listRef}>
          {loading && !directory ? <p className="empty">Loading folders…</p> : matches.map((entry) =>
            <button className="new-session-folder" disabled={creating} key={entry.path} onClick={() => void browse(entry.path)} title={entry.path} type="button">
              <svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v12H3ZM3 6V4h7l2 2" /></svg>
              <strong>{query?.prefix ? <><mark>{entry.name.slice(0, query.prefix.length)}</mark>{entry.name.slice(query.prefix.length)}</> : entry.name}</strong>{entry.gitRepository ? <small>Git</small> : null}<span aria-hidden="true">›</span>
            </button>)}
          {!loading && directory && !matches.length ? <p className="empty" role="status">{query?.prefix ? "No matching folders." : "No subfolders. You can use this folder."}</p> : null}
        </div>
        <footer><small title={selected ?? directory?.path}>{selected ?? directory?.path ?? "Choose a folder"}</small><button className="secondary" disabled={creating} onClick={onClose} type="button">Cancel</button>
          <button disabled={creating || loading || !selected} onClick={() => void create()} type="button">{creating ? "Starting…" : "Create session"}</button></footer>
      </div>
    </div>, document.body,
  );
}
