import type {
  DirectoryBrowserResponse,
  PullStart,
  SessionBoardColumn,
} from "@agent-workbench/protocol";
import { PROMPT_CONTROL_PATTERN, SESSION_BOARD_COLUMNS } from "@agent-workbench/protocol";
import { X } from "@madronis/icons";
import { Alert, Badge, Button, IconButton, Input } from "@madronis/react";
import { Folder } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { boardLabels } from "./boardMoves";
import { directorySearch, matchingDirectories, sameDirectoryPath } from "./directorySearch";
import { FavoriteFolders } from "./FavoriteFolders";
import {
  readStoredBoardColumn,
  readStoredNewTab,
  readStoredSplit,
  storeBoardColumn,
  storeNewTab,
  storeSplit,
} from "./newSessionPreferences";
import type { Api } from "./pulls/api";
import { SessionPrompt } from "./SessionPrompt";

export interface NewSessionOptions {
  column: SessionBoardColumn;
  createCwd: boolean;
  openInNewTab: boolean;
  openToRight: boolean;
  prompt?: string;
}

export function NewSessionDialog({
  backendName,
  canSplit = false,
  creating,
  api,
  pull,
  onBrowse,
  onCreate,
  onClose,
}: {
  backendName: string;
  canSplit?: boolean;
  creating: boolean;
  api: Api;
  pull?: PullStart;
  onBrowse: (
    path?: string,
    signal?: AbortSignal,
    allowMissing?: boolean,
  ) => Promise<DirectoryBrowserResponse>;
  onCreate: (cwd: string, name?: string, options?: NewSessionOptions) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const idPrefix = useId();
  const [directory, setDirectory] = useState<DirectoryBrowserResponse>();
  const [path, setPath] = useState("");
  const [name, setName] = useState("New session");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [hidden, setHidden] = useState(false);
  const [query, setQuery] = useState<{ parent: string; prefix: string; target: string }>();
  const [column, setColumn] = useState<SessionBoardColumn>(readStoredBoardColumn);
  const [openInNewTab, setOpenInNewTab] = useState<boolean>(readStoredNewTab);
  const [openToRight, setOpenToRight] = useState(readStoredSplit);
  // Keep the optional prompt local to the editor instead of rebuilding the
  // folder list on every keystroke.
  const prompt = useRef<string | undefined>(undefined);
  const [promptState, setPromptState] = useState<"none" | "empty" | "ready">("none");
  const submitLabel = pull?.prompt || promptState !== "none" ? "Create and send" : "Create session";
  const version = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  const cache = useRef(new Map<string, { value: DirectoryBrowserResponse; at: number }>());
  const home = useRef("");
  const base = useRef("");
  const composing = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const focused = useRef(false);
  const initialized = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onBrowseRef = useRef(onBrowse);
  onBrowseRef.current = onBrowse;

  const cancelPending = useCallback((): number => {
    if (timer.current !== undefined) window.clearTimeout(timer.current);
    timer.current = undefined;
    controller.current?.abort();
    controller.current = undefined;
    return ++version.current;
  }, []);

  const remember = useCallback((result: DirectoryBrowserResponse): void => {
    cache.current.delete(result.path);
    cache.current.set(result.path, { value: result, at: Date.now() });
    if (cache.current.size > 20) {
      const oldest = cache.current.keys().next().value;
      if (oldest !== undefined) cache.current.delete(oldest);
    }
  }, []);

  const browse = useCallback(
    async (nextPath?: string, allowMissing = false): Promise<void> => {
      const request = cancelPending();
      const abort = new AbortController();
      controller.current = abort;
      setLoading(true);
      setError(undefined);
      try {
        const result = await onBrowseRef.current(nextPath, abort.signal, allowMissing);
        if (request !== version.current) return;
        remember(result);
        if (nextPath === undefined) home.current = result.path;
        else if (!home.current && result.homePath) home.current = result.homePath;
        if (!result.missing) base.current = result.path;
        setDirectory(result);
        setPath(result.path);
        setQuery({ parent: result.path, prefix: "", target: result.path });
      } catch (failure) {
        if (request === version.current) {
          setDirectory(undefined);
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      } finally {
        if (request === version.current) {
          initialized.current = true;
          setLoading(false);
        }
      }
    },
    [cancelPending, remember],
  );

  function edit(value: string): void {
    const request = cancelPending();
    setPath(value);
    setError(undefined);
    if (composing.current) {
      setLoading(true);
      return;
    }
    const search = directorySearch(
      value,
      base.current || home.current || "/",
      home.current || base.current || "/",
    );
    setQuery(search);
    const known = cache.current.get(search.parent);
    if (known && Date.now() - known.at < 10000) {
      setDirectory(known.value);
      setLoading(false);
      return;
    }
    setDirectory(known?.value);
    setLoading(true);
    // Only changing the parent directory needs a request. Prefix matching is
    // immediate against cached entries and never rewrites the input/caret.
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      const abort = new AbortController();
      controller.current = abort;
      void onBrowseRef
        .current(search.parent, abort.signal, true)
        .then((result) => {
          if (request !== version.current) return;
          remember(result);
          setDirectory(result);
        })
        .catch((failure: unknown) => {
          if (request === version.current) {
            setDirectory(undefined);
            setError(failure instanceof Error ? failure.message : String(failure));
          }
        })
        .finally(() => {
          if (request === version.current) setLoading(false);
        });
    }, 150);
  }

  useEffect(() => {
    void browse();
    return () => {
      cancelPending();
    };
  }, [browse, cancelPending]);

  useEffect(() => {
    if (!loading && !focused.current) {
      focused.current = true;
      inputRef.current?.focus();
    }
  }, [loading]);

  const matches = directory
    ? matchingDirectories(directory.entries, query?.prefix ?? "", hidden)
    : [];
  const resolved = directory && query && sameDirectoryPath(directory.path, query.parent);
  const selected =
    !path.trim() || directory?.missing
      ? undefined
      : resolved && sameDirectoryPath(query.target, directory.path)
        ? directory.path
        : resolved
          ? matches.find((entry) => sameDirectoryPath(entry.path, query.target))?.path
          : undefined;
  const hiddenMatch =
    resolved &&
    !hidden &&
    query.prefix.startsWith(".") &&
    directory.entries.some((entry) => entry.hidden && sameDirectoryPath(entry.path, query.target));
  const pendingFolder =
    resolved && path.trim() && !selected && !matches.length && !hiddenMatch && query.prefix !== "."
      ? query.target
      : undefined;
  const cwd = selected ?? pendingFolder;
  const up =
    selected && directory && !sameDirectoryPath(selected, directory.path)
      ? directory.path
      : directory?.parentPath;

  const listResetKey = `${directory?.path ?? ""}\0${query?.prefix ?? ""}\0${hidden}`;
  const lastListResetKeyRef = useRef(listResetKey);
  useEffect(() => {
    if (lastListResetKeyRef.current !== listResetKey) {
      lastListResetKeyRef.current = listResetKey;
      if (listRef.current) listRef.current.scrollTop = 0;
    }
  }, [listResetKey]);

  function go(): void {
    if (creating || composing.current) return;
    if (!loading && query?.prefix && !selected && matches.length > 1) {
      setError("Choose a matching folder, or keep typing.");
      return;
    }
    const firstMatch = matches[0];
    const target =
      query?.prefix && matches.length === 1 && firstMatch
        ? firstMatch.path
        : (query?.target ?? path);
    if (target.trim()) void browse(target, true);
  }

  async function create(): Promise<void> {
    if (!cwd || loading || creating || composing.current || promptState === "empty") return;
    if (prompt.current && new RegExp(PROMPT_CONTROL_PATTERN).test(prompt.current)) {
      setError("Prompts cannot contain terminal control characters.");
      return;
    }
    const customName = name.trim();
    const customTitle = customName && customName !== "New session" ? customName : undefined;
    try {
      if (column !== "todo" || pendingFolder || openInNewTab || openToRight || prompt.current) {
        await onCreate(cwd, customTitle, {
          column,
          createCwd: Boolean(pendingFolder),
          openInNewTab,
          openToRight: canSplit && openToRight,
          prompt: prompt.current,
        });
      } else {
        await onCreate(cwd, customTitle);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: Modal backdrop dismisses on outside mouse click; keyboard users dismiss via Escape or the Close button.
    <div className="modal-backdrop" onMouseDown={() => !creating && onClose()}>
      <div
        aria-labelledby="new-native-session-title"
        aria-modal="true"
        className="modal new-native-session-dialog"
        onKeyDown={(event) => {
          if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && !creating) {
            event.preventDefault();
            onClose();
          }
          if (event.key !== "Tab") return;
          const dialog = dialogRef.current;
          if (!dialog) return;
          const controls = [
            ...dialog.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)"),
          ];
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
        onMouseDown={(event) => event.stopPropagation()}
        ref={dialogRef}
        role="dialog"
      >
        <header>
          <div>
            <h2 id="new-native-session-title">New session</h2>
            <p>Choose a folder for {backendName}.</p>
          </div>
          <IconButton
            aria-label="Close"
            className="secondary compact-button size-[30px] min-h-[30px] p-0"
            disabled={creating}
            onClick={onClose}
            size="sm"
            variant="secondary"
          >
            <X aria-hidden="true" size={14} />
          </IconButton>
        </header>
        <label className="new-session-name" htmlFor={`${idPrefix}-name`}>
          <span>Session name</span>
          <Input
            aria-label="Session name"
            autoComplete="off"
            className="min-h-0 border-0 p-0"
            disabled={creating}
            id={`${idPrefix}-name`}
            maxLength={200}
            onChange={(event) => setName(event.target.value)}
            placeholder="New session"
            size="sm"
            value={name}
          />
        </label>
        <form
          className="new-session-path"
          onSubmit={(event) => {
            event.preventDefault();
            go();
          }}
        >
          <label htmlFor={`${idPrefix}-path`}>
            <span>Folder</span>
            <Input
              aria-label="Folder path"
              autoComplete="off"
              className="min-h-0 border-0 p-0"
              disabled={creating || !initialized.current}
              id={`${idPrefix}-path`}
              onChange={(event) => edit(event.target.value)}
              onCompositionEnd={(event) => {
                composing.current = false;
                edit(event.currentTarget.value);
              }}
              onCompositionStart={() => {
                composing.current = true;
                cancelPending();
                setLoading(true);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !composing.current &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                ) {
                  event.preventDefault();
                  go();
                }
              }}
              placeholder="Type a folder path…"
              ref={inputRef}
              size="sm"
              value={path}
            />
          </label>
          <Button
            className="secondary"
            disabled={creating || !path.trim()}
            size="sm"
            type="submit"
            variant="secondary"
          >
            Go
          </Button>
        </form>
        <FavoriteFolders
          creating={creating}
          loading={loading}
          onBrowse={browse}
          onClear={() => edit("")}
          selected={selected}
        />
        <div className="new-session-directory-tools">
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
            disabled={creating}
            onClick={() => void browse()}
            size="sm"
            variant="secondary"
          >
            Home
          </Button>
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
            disabled={creating || !up}
            onClick={() => void browse(up)}
            size="sm"
            variant="secondary"
          >
            ↑ Up
          </Button>
          <label>
            <input
              checked={hidden}
              disabled={creating}
              onChange={(event) => setHidden(event.target.checked)}
              type="checkbox"
            />
            Show hidden
          </label>
        </div>
        {pull ? (
          <small>
            {pull.repo} #{pull.number} ·{" "}
            {pull.prompt ? "Create and send the selected prompt" : "Link to this pull request"}
          </small>
        ) : null}
        {!pull ? (
          <SessionPrompt
            api={api}
            disabled={creating}
            onChange={(content) => {
              prompt.current = content;
              setPromptState(content === undefined ? "none" : content.trim() ? "ready" : "empty");
            }}
          />
        ) : null}
        <fieldset className="new-session-launch-options m-0 border-0 px-3 py-2">
          <legend className="px-0 text-xs text-[var(--aw-secondary)]">Launch options</legend>
          <fieldset aria-label="Board column" className="m-0 border-0 p-0 flex flex-wrap gap-1.5">
            {SESSION_BOARD_COLUMNS.map((id) => (
              <Button
                aria-pressed={column === id}
                className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                disabled={creating}
                key={id}
                onClick={() => {
                  setColumn(id);
                  storeBoardColumn(id);
                }}
                size="sm"
                variant={column === id ? "primary" : "secondary"}
              >
                {boardLabels[id]}
              </Button>
            ))}
          </fieldset>
          <div className="mt-2 flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-xs">
              <input
                checked={openInNewTab}
                disabled={creating}
                onChange={(event) => {
                  const next = event.target.checked;
                  setOpenInNewTab(next);
                  storeNewTab(next);
                }}
                type="checkbox"
              />
              Open in new tab
            </label>
            {canSplit ? (
              <label className="flex items-center gap-2 text-xs">
                <input
                  checked={openToRight}
                  disabled={creating}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setOpenToRight(next);
                    storeSplit(next);
                  }}
                  type="checkbox"
                />
                Open to the right
              </label>
            ) : null}
          </div>
        </fieldset>
        {error ? (
          <Alert className="error px-3 py-2 text-xs" description={error} tone="danger" />
        ) : null}
        <section
          aria-busy={loading}
          aria-label="Folders"
          className="new-session-folder-list"
          ref={listRef}
        >
          {loading && !directory ? (
            <p className="empty">Loading folders…</p>
          ) : (
            matches.map((entry) => (
              <Button
                className="new-session-folder grid h-auto min-h-[44px] w-full grid-cols-[18px_minmax(0,1fr)_auto_12px] items-center justify-start gap-2 rounded-none border-0 border-b border-[var(--aw-divider)] bg-transparent px-3 py-2.5 text-left font-normal whitespace-normal last:border-b-0"
                disabled={creating}
                key={entry.path}
                onClick={() => void browse(entry.path)}
                title={entry.path}
                variant="ghost"
              >
                <Folder aria-hidden="true" className="size-[18px] text-[var(--aw-accent)]" />
                <strong>
                  {query?.prefix ? (
                    <>
                      <mark>{entry.name.slice(0, query.prefix.length)}</mark>
                      {entry.name.slice(query.prefix.length)}
                    </>
                  ) : (
                    entry.name
                  )}
                </strong>
                {entry.gitRepository ? (
                  <Badge className="px-1.5 py-0.5 text-[10px]" tone="neutral">
                    Git
                  </Badge>
                ) : null}
                <span aria-hidden="true">›</span>
              </Button>
            ))
          )}
          {!loading && directory && !matches.length ? (
            <p className="empty" role="status">
              {pendingFolder
                ? "The missing folder will be created when you create the session."
                : query?.prefix
                  ? "No matching folders."
                  : "No subfolders. You can use this folder."}
            </p>
          ) : null}
        </section>
        <footer>
          <small title={cwd ?? directory?.path}>
            {cwd ?? directory?.path ?? "Choose a folder"}
          </small>
          <Button
            className="secondary"
            disabled={creating}
            onClick={onClose}
            size="sm"
            variant="secondary"
          >
            Cancel
          </Button>
          <Button
            disabled={creating || loading || !cwd || promptState === "empty"}
            onClick={() => void create()}
            size="sm"
            variant="primary"
          >
            {creating ? "Starting…" : submitLabel}
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
