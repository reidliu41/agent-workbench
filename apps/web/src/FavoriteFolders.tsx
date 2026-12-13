import { CircleCheck, Plus, X } from "@madronis/icons";
import { Button, IconButton } from "@madronis/react";
import { Folder } from "lucide-react";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { sameDirectoryPath } from "./directorySearch";

const storageKey = "agent-workbench.favorite-folders.v1";

function readFolders(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(stored)) return [];
    const folders: string[] = [];
    for (const path of stored) {
      if (
        typeof path === "string" &&
        /^(?:\/|[A-Za-z]:[/\\]|\\\\)/.test(path) &&
        !/[\p{Cc}]/u.test(path) &&
        !folders.some((folder) => sameDirectoryPath(folder, path))
      ) {
        folders.push(path);
      }
    }
    return folders;
  } catch {
    return [];
  }
}

export function FavoriteFolders({
  selected,
  loading,
  creating,
  onBrowse,
  onClear,
}: {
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: Restore keyboard focus only after the saved folder collection changes.
  useLayoutEffect(() => {
    const path = focusTarget.current;
    if (path === undefined || !sectionRef.current) return;
    focusTarget.current = undefined;
    const root = sectionRef.current;
    const next = [...root.querySelectorAll<HTMLButtonElement>(".new-session-favorite-open")].find(
      (button) => button.title === path,
    );
    (
      next ??
      root.querySelector<HTMLButtonElement>("header > button:not(:disabled)") ??
      root
    ).focus();
  }, [folders]);

  function save(next: string[], focusPath: string | null): void {
    focusTarget.current = focusPath;
    setFolders(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
      setNotice(undefined);
    } catch {
      setNotice(
        "Browser storage is unavailable. Favorites will stay only until this dialog closes.",
      );
    }
  }

  return (
    <section
      aria-label="Favorite folders"
      className="new-session-favorites"
      ref={sectionRef}
      tabIndex={-1}
    >
      <header>
        <h3>Favorite folders</h3>
        <Button
          aria-label="Add current folder to favorites"
          className="secondary compact-button h-auto min-h-[26px] px-2 py-[3px] text-[11px]"
          disabled={creating || loading || !selected || added}
          onClick={() => {
            if (selected && !added) save([...folders, selected], selected);
          }}
          size="sm"
          title={
            added ? "This folder is already saved" : "Save the selected folder for quick access"
          }
          variant="secondary"
        >
          {added ? (
            <CircleCheck aria-hidden="true" size={12} />
          ) : (
            <Plus aria-hidden="true" size={12} />
          )}
          {added ? "Added" : "Add current"}
        </Button>
      </header>
      {folders.length ? (
        <ul aria-label="Saved favorite folders" className="new-session-favorites-list">
          {folders.map((path) => (
            <li className="new-session-favorite" key={path}>
              <input
                aria-label={`Select favorite folder ${path}`}
                checked={Boolean(selected && sameDirectoryPath(path, selected))}
                className="new-session-favorite-check"
                disabled={creating}
                onChange={(event) => {
                  if (event.target.checked) void onBrowse(path);
                  else onClear();
                }}
                title={
                  selected && sameDirectoryPath(path, selected)
                    ? "Clear folder selection"
                    : "Select this folder"
                }
                type="checkbox"
              />
              <Button
                aria-current={
                  selected && sameDirectoryPath(path, selected) ? "location" : undefined
                }
                aria-label={`Open favorite folder ${path}`}
                className="new-session-favorite-open flex h-8 min-h-8 flex-1 justify-start gap-2 rounded-none border-0 bg-transparent px-[5px] py-0 text-left text-xs font-normal whitespace-nowrap text-[color:var(--aw-text)] hover:bg-[var(--aw-list-hover)] aria-[current=location]:text-[color:var(--aw-accent)]"
                disabled={creating}
                onClick={() => void onBrowse(path)}
                size="sm"
                title={path}
                variant="ghost"
              >
                <Folder aria-hidden="true" size={15} />
                <span>{path}</span>
              </Button>
              <IconButton
                aria-label={`Remove favorite folder ${path}`}
                className="new-session-favorite-remove size-[26px] min-h-[26px] rounded-none border-0 bg-transparent p-0 text-[color:var(--aw-secondary)] hover:bg-[var(--aw-list-hover)] hover:text-[color:var(--aw-text)]"
                disabled={creating}
                onClick={() => {
                  const remaining = folders.filter((folder) => folder !== path);
                  save(
                    remaining,
                    remaining[Math.min(folders.indexOf(path), remaining.length - 1)] ?? null,
                  );
                }}
                size="sm"
                title="Remove from favorites"
                variant="ghost"
              >
                <X aria-hidden="true" size={14} />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : (
        <p className="new-session-favorites-hint">Save a folder above for quick access.</p>
      )}
      {notice ? (
        <p className="new-session-favorites-hint" role="status">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
