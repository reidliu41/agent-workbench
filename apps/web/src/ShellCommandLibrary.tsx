import type { SavedShellCommand, SaveShellCommandRequest, Task } from "@agent-workbench/protocol";
import {
  matchesSearch,
  PROMPT_TITLE_LIMIT,
  pinnedFirst,
  SEARCH_QUERY_LIMIT,
  SHELL_SELECTION_LIMIT,
  searchTerms,
} from "@agent-workbench/protocol";
import { ScanLine, X } from "@madronis/icons";
import { Alert, Button, IconButton, Input, Textarea } from "@madronis/react";
import type React from "react";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "./auth";
import { LibraryContentPreview } from "./LibraryContentPreview";
import { LibraryDeleteDialog } from "./LibraryDeleteDialog";
import { LibraryPinButton } from "./LibraryPinButton";
import { ShellSelectionDialog } from "./TerminalShellAction";

type Draft = SaveShellCommandRequest & { id?: string };

export function ShellCommandLibrary({
  task,
  token,
  selecting,
  onSelect,
  onOpenShell,
}: {
  task: Task;
  token: string;
  selecting: boolean;
  onSelect: () => void;
  onOpenShell: (id?: string) => void;
}): React.JSX.Element {
  const id = useId();
  const previewId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const previewTimer = useRef<number | undefined>(undefined);
  const hoveredOpen = useRef(false);
  const keyboardOpen = useRef(false);
  const busyRef = useRef(false);
  const alive = useRef(true);
  const [open, setOpen] = useState(false);
  const [commands, setCommands] = useState<SavedShellCommand[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState<SavedShellCommand>();
  const [running, setRunning] = useState<SavedShellCommand>();
  const [preview, setPreview] = useState<{ command: SavedShellCommand; anchor: HTMLElement }>();
  const [position, setPosition] = useState({ left: 12, top: 12, maxHeight: 500 });

  const request = useCallback(
    async <T,>(path = "", method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> => {
      const response = await apiFetch(
        `/api/shell-commands${path}`,
        {
          method,
          signal,
          cache: "no-store",
          ...(body
            ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
            : {}),
        },
        token,
      );
      const result = (await response.json().catch(() => ({}))) as T & { message?: string };
      if (!response.ok) {
        throw new Error(
          response.status === 404 && !path
            ? "Saved commands need the updated Workbench gateway. Restart Workbench when running tasks can be interrupted."
            : result.message || "Could not save the command. Please try again.",
        );
      }
      return result;
    },
    [token],
  );

  const keepOpen = useCallback(() => {
    if (closeTimer.current !== undefined) clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }, []);
  const keepPreview = useCallback(() => {
    if (previewTimer.current !== undefined) clearTimeout(previewTimer.current);
    previewTimer.current = undefined;
  }, []);
  const hidePreview = useCallback(() => {
    keepPreview();
    previewTimer.current = window.setTimeout(() => setPreview(undefined), 160);
  }, [keepPreview]);
  const close = useCallback(() => {
    if (busyRef.current) return;
    keepOpen();
    keepPreview();
    setOpen(false);
    setPreview(undefined);
  }, [keepOpen, keepPreview]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      keepOpen();
      keepPreview();
    };
  }, [keepOpen, keepPreview]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setLoaded(false);
    setError(undefined);
    void request<SavedShellCommand[]>("", "GET", undefined, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setCommands(items);
          setLoaded(true);
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted) {
          setCommands([]);
          setError(message(failure));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, request]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(460, window.innerWidth - 24);
      const top = Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - 260));
      const next = {
        left: Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12)),
        top,
        maxHeight: window.innerHeight - top - 12,
      };
      setPosition((current) =>
        current.left === next.left &&
        current.top === next.top &&
        current.maxHeight === next.maxHeight
          ? current
          : next,
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  const editing = Boolean(draft);
  useEffect(() => {
    if (open && (editing || keyboardOpen.current || !hoveredOpen.current)) {
      panel.current
        ?.querySelector<HTMLInputElement>(
          editing ? '[name="command-title"]' : '[aria-label="Search commands"]',
        )
        ?.focus();
    }
  }, [open, editing]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Dismiss previews whenever the library, editor, selection, or query changes.
  useEffect(() => {
    keepPreview();
    setPreview(undefined);
  }, [open, editing, deleting, query, keepPreview]);

  useEffect(() => {
    keepOpen();
    if (!open || editing || deleting || busy) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      [trigger, panel, previewRef].some((ref) => ref.current?.contains(target));
    const collapse = () => {
      if (closeTimer.current === undefined) {
        closeTimer.current = window.setTimeout(close, 160);
      }
    };
    const enter = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      if (!inside(event.target)) {
        collapse();
        return;
      }
      keepOpen();
      if (
        !previewRef.current?.contains(event.target as Node) &&
        !(event.target instanceof Element && event.target.closest(".shell-command-row"))
      ) {
        hidePreview();
      }
    };
    const leave = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && inside(event.target) && !inside(event.relatedTarget)) {
        collapse();
      }
    };
    const outside = (event: PointerEvent) => {
      if (!inside(event.target)) close();
    };
    document.addEventListener("pointerover", enter);
    document.addEventListener("pointerout", leave);
    document.addEventListener("pointerdown", outside);
    return () => {
      keepOpen();
      document.removeEventListener("pointerover", enter);
      document.removeEventListener("pointerout", leave);
      document.removeEventListener("pointerdown", outside);
    };
  }, [open, editing, deleting, busy, close, hidePreview, keepOpen]);

  function edit(command?: SavedShellCommand): void {
    hoveredOpen.current = false;
    keepOpen();
    setPreview(undefined);
    setError(undefined);
    setDraft(command ? { ...command } : { title: "", content: "" });
  }

  async function save(): Promise<void> {
    if (!draft || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const saved = await request<SavedShellCommand>(
        draft.id ? `/${encodeURIComponent(draft.id)}` : "",
        draft.id ? "PUT" : "POST",
        { title: draft.title.trim(), content: draft.content },
      );
      if (alive.current) {
        setCommands((items) =>
          items.some((item) => item.id === saved.id)
            ? items.map((item) => (item.id === saved.id ? saved : item))
            : [...items, saved],
        );
        setDraft(undefined);
        setQuery("");
      }
    } catch (failure) {
      if (alive.current) setError(message(failure));
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    if (!deleting || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await request(`/${encodeURIComponent(deleting.id)}`, "DELETE");
      if (alive.current) {
        setCommands((items) => items.filter((item) => item.id !== deleting.id));
        setDeleting(undefined);
      }
    } catch (failure) {
      if (alive.current) setError(message(failure));
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function togglePin(command: SavedShellCommand): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    keepPreview();
    setPreview(undefined);
    setBusy(true);
    setError(undefined);
    try {
      const saved = await request<SavedShellCommand>(
        `/${encodeURIComponent(command.id)}/pin`,
        "PATCH",
        { pinned: !command.pinned },
      );
      if (alive.current) {
        setCommands((items) => items.map((item) => (item.id === saved.id ? saved : item)));
      }
    } catch (failure) {
      if (alive.current) setError(message(failure));
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const terms = useMemo(() => searchTerms(query), [query]);
  const deferredTerms = useDeferredValue(terms);
  const index = useMemo(
    () =>
      pinnedFirst(commands).map((command) => ({
        command,
        text: `${command.title}\n${command.content}`.toLowerCase(),
      })),
    [commands],
  );
  const filtered = index
    .filter((entry) => matchesSearch(entry.text, deferredTerms))
    .map((entry) => entry.command);

  return (
    <>
      <Button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Select commands for Shell"
        aria-pressed={selecting}
        className="secondary compact-button terminal-command-select-toggle h-auto min-h-[30px] px-2.5 py-1 text-xs"
        disabled={busy}
        onClick={() => {
          close();
          onSelect();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !selecting) {
            event.preventDefault();
            keyboardOpen.current = true;
            hoveredOpen.current = false;
            setOpen(true);
          }
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse" && !selecting && !running) {
            keepOpen();
            if (!open) {
              hoveredOpen.current = true;
              keyboardOpen.current = false;
              setOpen(true);
            }
          }
        }}
        ref={trigger}
        size="sm"
        title="Click to select commands · Hover for saved Shell commands"
        variant="secondary"
      >
        <ScanLine aria-hidden="true" size={15} />
        Select commands
      </Button>
      {open
        ? createPortal(
            <div
              aria-label="Shell commands"
              className="prompt-library-panel shell-command-library"
              id={id}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                  trigger.current?.focus();
                }
              }}
              ref={panel}
              role="dialog"
              style={position}
            >
              <header>
                <h3>{draft ? (draft.id ? "Edit command" : "New command") : "Shell commands"}</h3>
                {!draft ? (
                  <Button
                    className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                    disabled={loading || !loaded || busy}
                    onClick={() => edit()}
                    size="sm"
                    variant="secondary"
                  >
                    + New command
                  </Button>
                ) : null}
                <IconButton
                  aria-label="Close command library"
                  className="secondary compact-button size-[30px] min-h-[30px] p-0 text-xs"
                  disabled={busy}
                  onClick={close}
                  size="sm"
                  variant="secondary"
                >
                  <X aria-hidden="true" size={14} />
                </IconButton>
              </header>
              {error ? (
                <Alert
                  className="prompt-library-error mx-3 my-2 w-auto py-2 text-xs"
                  description={error}
                  tone="danger"
                />
              ) : null}
              {draft ? (
                <form
                  className="prompt-library-editor"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                  }}
                >
                  <label htmlFor={`${id}-title`}>
                    Name / alias
                    <Input
                      aria-label="Command name"
                      autoComplete="off"
                      disabled={busy}
                      id={`${id}-title`}
                      maxLength={PROMPT_TITLE_LIMIT}
                      name="command-title"
                      onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                      required
                      size="sm"
                      value={draft.title}
                    />
                  </label>
                  <label htmlFor={`${id}-content`}>
                    Command
                    <Textarea
                      aria-label="Shell command"
                      autoCapitalize="off"
                      autoCorrect="off"
                      disabled={busy}
                      id={`${id}-content`}
                      maxLength={SHELL_SELECTION_LIMIT}
                      onChange={(event) => setDraft({ ...draft, content: event.target.value })}
                      required
                      rows={8}
                      spellCheck={false}
                      value={draft.content}
                      wrap="soft"
                    />
                  </label>
                  <footer>
                    <Button
                      className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                      disabled={busy}
                      onClick={() => {
                        setDraft(undefined);
                        setError(undefined);
                      }}
                      size="sm"
                      variant="secondary"
                    >
                      Cancel
                    </Button>
                    <Button
                      className="compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                      disabled={busy || !draft.title.trim() || !draft.content.trim()}
                      size="sm"
                      type="submit"
                      variant="primary"
                    >
                      {busy ? "Saving…" : "Save command"}
                    </Button>
                  </footer>
                </form>
              ) : (
                <>
                  <Input
                    aria-label="Search commands"
                    maxLength={SEARCH_QUERY_LIMIT}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search commands…"
                    size="sm"
                    type="search"
                    value={query}
                    wrapperClassName="prompt-library-search w-[calc(100%-24px)]"
                  />
                  <section
                    aria-busy={loading}
                    aria-label="Saved Shell commands"
                    className="prompt-library-list"
                    onScroll={() => setPreview(undefined)}
                  >
                    {loading ? (
                      <p className="prompt-library-hint">Loading commands…</p>
                    ) : filtered.length ? (
                      filtered.map((command) => (
                        <article
                          className="prompt-library-row shell-command-row"
                          key={command.id}
                          onMouseEnter={(event) => {
                            keepPreview();
                            setPreview({ command, anchor: event.currentTarget });
                          }}
                          onMouseLeave={hidePreview}
                        >
                          <LibraryPinButton
                            disabled={busy}
                            onToggle={() => void togglePin(command)}
                            pinned={command.pinned}
                            title={command.title}
                          />
                          <Button
                            aria-label={`Run command ${command.title}`}
                            className="prompt-library-insert shell-command-open grid h-auto min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] items-start justify-start justify-items-stretch gap-[5px] whitespace-normal border-0 bg-transparent px-0.5 py-2.5 text-left text-[13px] font-normal text-[color:var(--aw-text)] hover:bg-transparent"
                            disabled={busy}
                            onClick={() => {
                              close();
                              setRunning(command);
                            }}
                            onFocus={(event) => {
                              keepPreview();
                              setPreview({ command, anchor: event.currentTarget });
                            }}
                            size="sm"
                            variant="ghost"
                          >
                            <strong>{command.title}</strong>
                            <span>{command.content}</span>
                          </Button>
                          <div className="prompt-library-row-actions">
                            <Button
                              aria-label={`Edit command ${command.title}`}
                              className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                              disabled={busy}
                              onClick={() => edit(command)}
                              size="sm"
                              variant="secondary"
                            >
                              Edit
                            </Button>
                            <Button
                              aria-label={`Delete command ${command.title}`}
                              className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                              disabled={busy}
                              onClick={() => {
                                setPreview(undefined);
                                setError(undefined);
                                setDeleting(command);
                              }}
                              size="sm"
                              variant="secondary"
                            >
                              Del
                            </Button>
                          </div>
                        </article>
                      ))
                    ) : (
                      <p className="prompt-library-hint">
                        {query.trim()
                          ? "No matching commands."
                          : "No saved commands. Add a name and a command to get started."}
                      </p>
                    )}
                  </section>
                  <footer className="prompt-library-hint">
                    Click a command to review it in Run in Shell. Commands are saved privately and
                    can contain multiple lines.
                  </footer>
                </>
              )}
            </div>,
            document.body,
          )
        : null}
      {open && preview && !draft && !deleting ? (
        <LibraryContentPreview
          anchor={preview.anchor}
          content={preview.command.content}
          heading={preview.command.title}
          id={previewId}
          label={`Command preview: ${preview.command.title}`}
          layout={position}
          onDismiss={() => setPreview(undefined)}
          onEnter={keepPreview}
          onLeave={hidePreview}
          panelRef={previewRef}
        />
      ) : null}
      {deleting ? (
        <LibraryDeleteDialog
          busy={busy}
          error={error}
          kind="command"
          onCancel={() => {
            if (!busyRef.current) {
              setDeleting(undefined);
              setError(undefined);
            }
          }}
          onDelete={() => void remove()}
          title={deleting.title}
        >
          <p>Remove this shortcut from your private command library?</p>
        </LibraryDeleteDialog>
      ) : null}
      {running ? (
        <ShellSelectionDialog
          commandTitle={running.title}
          initialContent={running.content}
          key={running.id}
          onClose={() => {
            setRunning(undefined);
            trigger.current?.focus({ preventScroll: true });
          }}
          onSent={(id) => {
            setRunning(undefined);
            onOpenShell(id);
          }}
          sessionId={task.id}
          sessionTitle={task.title}
          token={token}
        />
      ) : null}
    </>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
