import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { defaultMixSettings, PROMPT_CONTROL_PATTERN, SESSION_BOARD_COLUMNS, type SessionBoardColumn, type MixMemberOptions, type MixSettings, type DirectoryBrowserResponse } from "@agent-workbench/protocol";
import { SessionPrompt } from "./SessionPrompt";
import type { Api } from "./pulls/api";
import { directorySearch, matchingDirectories, sameDirectoryPath } from "./directorySearch";
import { useLaunchFields, type LaunchPatch, type LoadLaunchOptions } from "./SessionLaunchFields";
import { FavoriteFolders } from "./FavoriteFolders";
import { mobile } from "./mobile";
import { boardLabels } from "./boardMoves";

const MixMembers = React.lazy(() => import("./MixMembers").then(module => ({ default: module.MixMembers })));

function useOpenTarget(target: "tab" | "right") {
  const key = `agent-workbench.new-session.${target}`;
  const [checked, setChecked] = useState(() => {
    try { return localStorage.getItem(key) === "true"; } catch { return false; }
  });
  return [checked, (next: boolean) => {
    setChecked(next);
    try { localStorage.setItem(key, String(next)); } catch { /* Keep the dialog usable without storage. */ }
  }] as const;
}

function OptionToggle({ name, label, value, expanded, disabled, toggle }: {
  name: string; label: string; value: string; expanded: boolean; disabled: boolean; toggle: () => void;
}) {
  return <button type="button" className={`secondary new-session-toggle new-session-${name}`}
    aria-expanded={expanded} disabled={disabled} onClick={toggle}>
    {label}<span>{value}</span>
    <svg aria-hidden="true" fill="none" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" /></svg>
  </button>;
}

export interface NewSessionOptions {
  cwd: string;
  createCwd?: boolean;
  name?: string;
  prompt?: string;
  settings?: MixSettings;
  launch?: LaunchPatch;
  column: SessionBoardColumn;
  openInNewTab: boolean;
  openToRight: boolean;
}

export function NewSessionDialog({ api, initialPath, pull, backendId, loadLaunchOptions, loadMixOptions, backendName, canSplit, creating, onBrowse, onCreate, onClose }: {
  api: Api;
  backendId: string;
  loadLaunchOptions: LoadLaunchOptions;
  loadMixOptions?: () => Promise<MixMemberOptions>;
  backendName: string;
  canSplit: boolean;
  creating: boolean;
  initialPath?: string;
  pull?: import("@agent-workbench/protocol").PullStart;
  onBrowse: (path?: string, signal?: AbortSignal, allowMissing?: boolean) => Promise<DirectoryBrowserResponse>;
  onCreate: (options: NewSessionOptions) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const mix = !!loadMixOptions;
  const launch = useLaunchFields(loadLaunchOptions, mix ? undefined : backendId, creating);
  const [showLaunch, setShowLaunch] = useState(false);
  const connection = launch.patch?.launch;
  const [showBoard, setShowBoard] = useState(false);
  const [column, setColumn] = useState<SessionBoardColumn>("todo");
  // Keep typing local to the editor instead of rebuilding the folder list on every key.
  const prompt = useRef<string | undefined>(undefined);
  const [promptState, setPromptState] = useState<"none" | "empty" | "ready">("none");
  const submitLabel = mix ? "Create Mix" : pull?.prompt || promptState !== "none" ? "Create and send" : "Create session";
  const [directory, setDirectory] = useState<DirectoryBrowserResponse>();
  const [options, setOptions] = useState<MixMemberOptions>();
  const [path, setPath] = useState("");
  const [name, setName] = useState(pull ? "pr-" + pull.number : mix ? "New Mix" : "New session");
  const [openInNewTab, setOpenInNewTab] = useOpenTarget("tab");
  const [openToRight, setOpenToRight] = useOpenTarget("right");
  const [settings, setSettings] = useState<MixSettings>();
  const [choosingMembers, setChoosingMembers] = useState(false);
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

  async function browse(nextPath?: string, allowMissing = false): Promise<void> {
    const request = cancelPending();
    const abort = new AbortController(); controller.current = abort;
    setLoading(true);
    setError(undefined);
    try {
      const result = await onBrowse(nextPath, abort.signal, allowMissing);
      if (request !== version.current) return;
      if (nextPath === undefined) home.current = result.path;
      else if (!home.current && result.homePath) home.current = result.homePath;
      remember(result);
      if (!result.missing) base.current = result.path;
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
      void onBrowse(search.parent, abort.signal, true).then((result) => {
        if (request !== version.current) return;
        remember(result); setDirectory(result);
      }).catch((failure: unknown) => {
        if (request === version.current) { setDirectory(undefined); setError(failure instanceof Error ? failure.message : String(failure)); }
      }).finally(() => { if (request === version.current) setLoading(false); });
    }, 150);
  }

  useEffect(() => {
    // Let touch users browse before bringing up the software keyboard.
    if (mobile) dialogRef.current?.focus({ preventScroll: true });
    void browse(initialPath, Boolean(initialPath));
    return () => { cancelPending(); };
  }, []);
  useEffect(() => {
    if (!mobile && !loading && !focused.current) { focused.current = true; inputRef.current?.focus(); }
  }, [loading]);

  const matches = directory ? matchingDirectories(directory.entries, query?.prefix ?? "", hidden) : [];
  const resolved = directory && query && sameDirectoryPath(directory.path, query.parent);
  const selected = !path.trim() || directory?.missing ? undefined : resolved && sameDirectoryPath(query.target, directory.path) ? directory.path
    : resolved ? matches.find((entry) => sameDirectoryPath(entry.path, query.target))?.path : undefined;
  // A partial match is still a search. A trailing slash requests the exact path.
  const hiddenMatch = resolved && !hidden && query.prefix.startsWith(".") &&
    directory.entries.some(entry => entry.hidden && sameDirectoryPath(entry.path, query.target));
  const pendingFolder = resolved && path.trim() && !selected && !matches.length && !hiddenMatch && query.prefix !== "."
    ? query.target : undefined;
  const cwd = selected ?? pendingFolder;
  const up = selected && directory && !sameDirectoryPath(selected, directory.path) ? directory.path : directory?.parentPath;
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = 0; }, [directory?.path, query?.prefix, hidden]);

  function go(): void {
    if (creating || composing.current) return;
    if (!loading && query?.prefix && !selected && matches.length > 1) { setError("Choose a matching folder, or keep typing."); return; }
    const target = query?.prefix && matches.length === 1 ? matches[0]!.path : query?.target ?? path;
    if (target.trim()) void browse(target, true);
  }

  async function create(): Promise<void> {
    if (!cwd || loading || creating || composing.current || launch.blocked || promptState === "empty") return;
    if (prompt.current && new RegExp(PROMPT_CONTROL_PATTERN).test(prompt.current)) {
      setError("Prompts cannot contain terminal control characters.");
      return;
    }
    if (loadMixOptions && !choosingMembers) {
      if (!settings) {
        const request = cancelPending();
        setLoading(true);
        setError(undefined);
        try {
          const saved = await loadMixOptions();
          if (request !== version.current) return;
          setOptions(saved);
          setSettings(defaultMixSettings(saved.defaults));
        } catch (failure) {
          if (request === version.current) setError(failure instanceof Error ? failure.message : String(failure));
          return;
        } finally { if (request === version.current) setLoading(false); }
      }
      setChoosingMembers(true);
      return;
    }
    const customName = name.trim();
    try {
      await onCreate({
        cwd, createCwd: pendingFolder ? true : undefined, name: customName && customName !== "New session" ? customName : undefined,
        settings, launch: launch.patch, column, prompt: prompt.current, openInNewTab, openToRight: canSplit && openToRight,
      });
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }

  return createPortal(
    <div className="modal-backdrop" onMouseDown={() => !creating && onClose()}>
      <div aria-labelledby="new-native-session-title" aria-modal="true" className="modal new-native-session-dialog" onMouseDown={(event) => event.stopPropagation()} ref={dialogRef} role="dialog" tabIndex={mobile ? -1 : undefined}
        onKeyDown={(event) => {
          if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && !creating) { event.preventDefault(); onClose(); }
          if (event.key !== "Tab") return;
          const controls = [...dialogRef.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)')];
          const first = controls.find(control => !mobile || control.getClientRects().length), last = controls.at(-1);
          if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }}>
        <header><div><h2 id="new-native-session-title">{mix ? "New Mix" : "New session"}</h2><p>{choosingMembers ? "Choose who joins the discussion." : mobile ? backendName : `Choose a folder for ${backendName}.`}</p></div><button aria-label="Close" className="secondary compact-button" disabled={creating} onClick={onClose} type="button">×</button></header>
        {pull && <small>{pull.repo} #{pull.number} · {pull.prompt ? "Create and send the selected prompt" : "Link to this pull request"}</small>}
        <label className="new-session-name"><span>Session name</span><input aria-label="Session name" autoComplete="off" disabled={creating} maxLength={200} onChange={(event) => setName(event.target.value)} placeholder="New session" value={name} /></label>
        {!choosingMembers && <div className="new-session-options">
          {connection ? <>
            <OptionToggle name="connection" label={backendId === "claude" ? "Connection" : "Connection & model"}
              value={launch.blocked ? "Proxy unavailable" : [connection.network, connection.model, connection.effort].filter(Boolean).join(" · ")}
              expanded={showLaunch} disabled={creating} toggle={() => setShowLaunch(!showLaunch)} />
            {showLaunch && launch.fields}
          </> : launch.fields}
          <OptionToggle name="board" label="Board" value={boardLabels[column]} expanded={showBoard}
            disabled={creating} toggle={() => setShowBoard(!showBoard)} />
          {!mix && !pull && <SessionPrompt api={api} disabled={creating} onChange={content => {
            prompt.current = content;
            setPromptState(content === undefined ? "none" : content.trim() ? "ready" : "empty");
          }} />}
          {showBoard && <div className="network-buttons" role="group" aria-label="Board column">
            {SESSION_BOARD_COLUMNS.map(id => <button key={id} className="secondary compact-button" type="button"
              disabled={creating} aria-pressed={column === id} onClick={() => setColumn(id)}>{boardLabels[id]}</button>)}
          </div>}
        </div>}
        {choosingMembers && settings && options ? <React.Suspense fallback={<p>Loading members…</p>}><MixMembers value={settings} options={options} change={setSettings} /></React.Suspense> : <>
        <form className="new-session-path" onSubmit={(event) => { event.preventDefault(); go(); }}>
          <label><span>Folder</span><input aria-label="Folder path" autoComplete="off" autoFocus={!mobile} autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={creating || !initialized.current} ref={inputRef}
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
          {!loading && directory && !matches.length ? <p className="empty" role="status">{pendingFolder
            ? `Missing folders will be created when you click ${submitLabel}.`
            : query?.prefix ? "No matching folders." : "No subfolders. You can use this folder."}</p> : null}
        </div>
        </>}
        {choosingMembers && error ? <p className="error" role="alert">{error}</p> : null}
        <footer>
          <small title={cwd ?? directory?.path}>{cwd ?? directory?.path ?? "Choose a folder"}</small>
          {(!mix || choosingMembers) && <div className="new-session-targets" role="group" aria-label="Where to open the session">
            <label>
              <input type="checkbox" checked={openInNewTab} disabled={creating}
                onChange={event => setOpenInNewTab(event.target.checked)} />
              Open in new tab
            </label>
            {canSplit && <label title="Keep the current session open and add a split pane on the right">
              <input type="checkbox" checked={openToRight} disabled={creating}
                onChange={event => setOpenToRight(event.target.checked)} />
              Open to the right
            </label>}
          </div>}
          <button className="secondary" disabled={creating} onClick={choosingMembers ? () => { setChoosingMembers(false); setError(undefined); } : onClose} type="button">{choosingMembers ? "Back" : "Cancel"}</button>
          <button disabled={creating || loading || !cwd || launch.blocked || promptState === "empty"} onClick={() => void create()} type="button">{creating ? "Starting…" : mix && !choosingMembers ? "Next" : submitLabel}</button></footer>
      </div>
    </div>, document.body,
  );
}
