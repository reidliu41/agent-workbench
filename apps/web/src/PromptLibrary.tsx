import type { SavedPrompt, SavePromptRequest } from "@agent-workbench/protocol";
import {
  matchesSearch,
  PROMPT_CONTENT_LIMIT,
  PROMPT_TITLE_LIMIT,
  pinnedFirst,
  SEARCH_QUERY_LIMIT,
  searchTerms,
} from "@agent-workbench/protocol";
import { Alert, Button, IconButton, Input, Textarea } from "@madronis/react";
import type React from "react";
import {
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { copyText } from "./clipboard";
import { LibraryContentPreview } from "./LibraryContentPreview";
import { LibraryDeleteDialog } from "./LibraryDeleteDialog";
import { LibraryPinButton } from "./LibraryPinButton";

type PromptDraft = SavePromptRequest & { id?: string };

export function PromptLibrary({
  token,
  canInsert,
  onInsert,
}: {
  token: string;
  canInsert: boolean;
  onInsert: (content: string, submit: boolean) => void;
}): React.JSX.Element {
  const panelId = useId();
  const temporaryId = useId();
  const previewId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const temporaryPanelRef = useRef<HTMLDivElement>(null);
  const temporaryTriggerRef = useRef<HTMLButtonElement | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const previewTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const openedOnHover = useRef(false);
  const busyRef = useRef(false);
  const copyingRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [submitPromptIds, setSubmitPromptIds] = useState<Set<string>>(() => new Set());
  const [temporaryContent, setTemporaryContent] = useState<Record<string, string>>({});
  const [temporaryPromptId, setTemporaryPromptId] = useState<string>();
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<PromptDraft>();
  const [deleting, setDeleting] = useState<SavedPrompt>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copying, setCopying] = useState<string>();
  const [copied, setCopied] = useState<{ id: string }>();
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 500 });
  const [preview, setPreview] = useState<{ prompt: SavedPrompt; anchor: HTMLElement }>();

  function keepOpen(): void {
    if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }
  function keepPreview(): void {
    if (previewTimer.current !== undefined) window.clearTimeout(previewTimer.current);
    previewTimer.current = undefined;
  }
  function hidePreview(): void {
    keepPreview();
    previewTimer.current = window.setTimeout(() => setPreview(undefined), 160);
  }
  function showPreview(prompt: SavedPrompt, anchor: HTMLElement): void {
    if (draft || temporaryPromptId || deleting) return;
    keepPreview();
    setPreview({ prompt, anchor });
  }

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    void fetch(`/api/prompts?token=${encodeURIComponent(token)}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load prompts. Close and reopen to retry.");
        const result = (await response.json()) as SavedPrompt[];
        if (!controller.signal.aborted) setPrompts(result);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(message(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, token]);

  useLayoutEffect(() => {
    if (!open) return;
    function positionPanel(): void {
      const anchor = triggerRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(420, window.innerWidth - 24);
      const top = Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - 260));
      setPosition({
        left: Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12)),
        top,
        maxHeight: window.innerHeight - top - 12,
      });
    }
    positionPanel();
    window.addEventListener("resize", positionPanel);
    window.addEventListener("scroll", positionPanel, true);
    return () => {
      window.removeEventListener("resize", positionPanel);
      window.removeEventListener("scroll", positionPanel, true);
    };
  }, [open]);

  const focusKey = !open ? "" : draft ? `draft:${draft.id ?? "new"}` : "search";
  useEffect(() => {
    if (!focusKey || (focusKey === "search" && openedOnHover.current)) return;
    panelRef.current
      ?.querySelector<HTMLInputElement>(
        focusKey === "search" ? 'input[type="search"]' : '[name="prompt-title"]',
      )
      ?.focus();
  }, [focusKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Dismiss previews whenever the library, editor, temporary panel, selection, or query changes.
  useEffect(() => {
    keepPreview();
    setPreview(undefined);
  }, [open, draft, temporaryPromptId, query, deleting]);
  useEffect(
    () => () => {
      if (previewTimer.current !== undefined) window.clearTimeout(previewTimer.current);
      if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: Timer helpers only access refs and must remain stable across renders.
  useEffect(() => {
    keepOpen();
    if (!open) {
      openedOnHover.current = false;
      return;
    }
    if (draft || busy || deleting) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      [triggerRef, panelRef, previewRef, temporaryPanelRef].some((ref) =>
        ref.current?.contains(target),
      );
    const collapse = () => {
      if (closeTimer.current === undefined) {
        closeTimer.current = window.setTimeout(() => {
          setTemporaryPromptId(undefined);
          setOpen(false);
        }, 160);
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
        !(event.target instanceof Element && event.target.closest(".prompt-library-row"))
      ) {
        hidePreview();
      }
    };
    const leave = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || !inside(event.target) || inside(event.relatedTarget)) {
        return;
      }
      keepOpen();
      collapse();
    };
    document.addEventListener("pointerover", enter);
    document.addEventListener("pointerout", leave);
    return () => {
      keepOpen();
      document.removeEventListener("pointerover", enter);
      document.removeEventListener("pointerout", leave);
    };
  }, [open, draft, busy, deleting]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!open || draft || deleting) return;
    const outside = (event: PointerEvent) => {
      if (
        !panelRef.current?.contains(event.target as Node) &&
        !temporaryPanelRef.current?.contains(event.target as Node) &&
        !previewRef.current?.contains(event.target as Node) &&
        !triggerRef.current?.contains(event.target as Node)
      ) {
        setTemporaryPromptId(undefined);
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, draft, deleting]);

  function close(): void {
    if (busyRef.current) return;
    setOpen(false);
    setTemporaryPromptId(undefined);
    triggerRef.current?.focus();
  }

  function edit(prompt?: SavedPrompt): void {
    openedOnHover.current = false;
    keepOpen();
    setTemporaryPromptId(undefined);
    setDraft(
      prompt
        ? { id: prompt.id, title: prompt.title, content: prompt.content }
        : { title: "", content: "" },
    );
    setError(undefined);
    setDeleting(undefined);
  }

  function contentFor(prompt: SavedPrompt): string {
    const extra = temporaryContent[prompt.id] ?? "";
    const content = extra.trim() ? `${extra}\n\n${prompt.content}` : prompt.content;
    if (content.length > PROMPT_CONTENT_LIMIT) {
      throw new Error(
        `Combined prompt exceeds ${PROMPT_CONTENT_LIMIT.toLocaleString("en-US")} characters. Shorten the temporary content.`,
      );
    }
    return content;
  }

  async function copy(prompt: SavedPrompt): Promise<void> {
    if (copyingRef.current) return;
    copyingRef.current = true;
    setCopying(prompt.id);
    setCopied(undefined);
    setError(undefined);
    try {
      await copyText(contentFor(prompt));
      setCopied({ id: prompt.id });
    } catch (failure) {
      setError(message(failure));
    } finally {
      copyingRef.current = false;
      setCopying(undefined);
    }
  }

  async function mutate(): Promise<void> {
    if (!draft || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/prompts${draft.id ? `/${encodeURIComponent(draft.id)}` : ""}?token=${encodeURIComponent(token)}`,
        {
          method: draft.id ? "PUT" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: draft.title.trim(), content: draft.content }),
        },
      );
      if (!response.ok) {
        const result = (await response.json()) as { message?: string };
        throw new Error(result.message ?? "Could not save the prompt. Please try again.");
      }
      const saved = (await response.json()) as SavedPrompt;
      setPrompts((current) =>
        current.some((prompt) => prompt.id === saved.id)
          ? current.map((prompt) => (prompt.id === saved.id ? saved : prompt))
          : [...current, saved],
      );
      setDraft(undefined);
      setQuery("");
    } catch (failure) {
      setError(message(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function togglePin(prompt: SavedPrompt): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    keepPreview();
    setPreview(undefined);
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/prompts/${encodeURIComponent(prompt.id)}/pin?token=${encodeURIComponent(token)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pinned: !prompt.pinned }),
        },
      );
      const saved = (await response.json()) as SavedPrompt & { message?: string };
      if (!response.ok)
        throw new Error(saved.message || "Could not pin this prompt. Please try again.");
      setPrompts((items) => items.map((item) => (item.id === saved.id ? saved : item)));
    } catch (failure) {
      setError(message(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    if (!deleting || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/prompts/${encodeURIComponent(deleting.id)}?token=${encodeURIComponent(token)}`,
        { method: "DELETE" },
      );
      if (!response.ok && response.status !== 404) {
        throw new Error("Could not delete the prompt. Please try again.");
      }
      setPrompts((current) => current.filter((prompt) => prompt.id !== deleting.id));
      setTemporaryContent((current) => {
        const next = { ...current };
        delete next[deleting.id];
        return next;
      });
      setSubmitPromptIds((current) => {
        const next = new Set(current);
        next.delete(deleting.id);
        return next;
      });
      setDeleting(undefined);
    } catch (failure) {
      setError(message(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const search = query.trim();
  const terms = useMemo(() => searchTerms(query), [query]);
  const deferredTerms = useDeferredValue(terms);
  const searchIndex = useMemo(
    () =>
      pinnedFirst(prompts).map((prompt) => ({
        prompt,
        text: `${prompt.title}\n${prompt.content}`.toLowerCase(),
      })),
    [prompts],
  );
  const filtered = searchIndex
    .filter((entry) => matchesSearch(entry.text, deferredTerms))
    .map((entry) => entry.prompt);
  const temporaryPrompt = filtered.find((prompt) => prompt.id === temporaryPromptId);

  return (
    <>
      <Button
        aria-controls={open ? panelId : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Prompt library"
        className="secondary compact-button prompt-library-toggle h-auto min-h-[30px] px-2.5 py-1 text-xs"
        disabled={busy}
        onClick={(event) => {
          keepOpen();
          const openingClick = openedOnHover.current && event.detail > 0;
          openedOnHover.current = false;
          setTemporaryPromptId(undefined);
          setOpen(openingClick || !open);
          if (openingClick) {
            panelRef.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
          }
        }}
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          keepOpen();
          if (!open) {
            openedOnHover.current = true;
            setOpen(true);
          }
        }}
        ref={triggerRef}
        size="sm"
        variant="secondary"
      >
        Prompts
      </Button>
      {open
        ? createPortal(
            <div
              aria-label="Prompt library"
              className="prompt-library-panel"
              id={panelId}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                }
              }}
              ref={panelRef}
              role="dialog"
              style={position}
            >
              <header>
                <h3>{draft ? (draft.id ? "Edit prompt" : "New prompt") : "Prompt library"}</h3>
                {!draft ? (
                  <Button
                    className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                    disabled={loading}
                    onClick={() => edit()}
                    size="sm"
                    variant="secondary"
                  >
                    + New prompt
                  </Button>
                ) : null}
                <IconButton
                  aria-label="Close prompt library"
                  className="secondary compact-button size-[30px] min-h-[30px] p-0 text-xs"
                  disabled={busy}
                  onClick={close}
                  size="sm"
                  variant="secondary"
                >
                  ×
                </IconButton>
              </header>
              {draft ? (
                <form
                  className="prompt-library-editor"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void mutate();
                  }}
                >
                  <label htmlFor={`${panelId}-title`}>
                    Title
                    <Input
                      autoComplete="off"
                      disabled={busy}
                      id={`${panelId}-title`}
                      maxLength={PROMPT_TITLE_LIMIT}
                      name="prompt-title"
                      onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                      placeholder="e.g. Review changes"
                      required
                      size="sm"
                      value={draft.title}
                    />
                  </label>
                  <label htmlFor={`${panelId}-content`}>
                    Prompt
                    <Textarea
                      className="min-h-[120px] whitespace-pre-wrap"
                      disabled={busy}
                      id={`${panelId}-content`}
                      maxLength={PROMPT_CONTENT_LIMIT}
                      name="prompt-content"
                      onChange={(event) => setDraft({ ...draft, content: event.target.value })}
                      placeholder="Write a reusable prompt…"
                      required
                      rows={9}
                      value={draft.content}
                      wrap="soft"
                    />
                  </label>
                  <p className="prompt-library-hint">
                    Shared across sessions and CLIs. Inserts with an extra newline before and after.
                    Select “Send with Enter” to submit after inserting.
                  </p>
                  {error ? (
                    <Alert
                      className="prompt-library-error mx-0 my-0 py-2 text-xs"
                      description={error}
                      tone="danger"
                    />
                  ) : null}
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
                      {busy ? "Saving…" : "Save prompt"}
                    </Button>
                  </footer>
                </form>
              ) : (
                <>
                  <Input
                    aria-label="Search prompts"
                    autoComplete="off"
                    maxLength={SEARCH_QUERY_LIMIT}
                    onChange={(event) => {
                      setTemporaryPromptId(undefined);
                      setQuery(event.target.value);
                    }}
                    placeholder="Search prompts and content…"
                    size="sm"
                    type="search"
                    value={query}
                    wrapperClassName="prompt-library-search w-[calc(100%-24px)]"
                  />
                  {error ? (
                    <Alert
                      className="prompt-library-error mx-3 my-2 w-auto py-2 text-xs"
                      description={error}
                      tone="danger"
                    />
                  ) : null}
                  <section
                    aria-busy={loading}
                    aria-label="Saved prompts"
                    className="prompt-library-list"
                    onScroll={() => setPreview(undefined)}
                  >
                    {loading ? (
                      <p className="prompt-library-hint">Loading prompts…</p>
                    ) : filtered.length ? (
                      filtered.map((prompt) => {
                        const hasTemporary = Boolean(temporaryContent[prompt.id]?.trim());
                        const temporaryExpanded = temporaryPromptId === prompt.id;
                        return (
                          <article
                            className="prompt-library-row"
                            key={prompt.id}
                            onBlur={(event) => {
                              if (
                                event.currentTarget.matches(":hover") ||
                                previewRef.current?.matches(":hover")
                              ) {
                                return;
                              }
                              if (
                                !(event.relatedTarget instanceof Node) ||
                                (!event.currentTarget.contains(event.relatedTarget) &&
                                  !previewRef.current?.contains(event.relatedTarget))
                              ) {
                                hidePreview();
                              }
                            }}
                            onFocus={(event) => showPreview(prompt, event.currentTarget)}
                            onMouseEnter={(event) => showPreview(prompt, event.currentTarget)}
                            onMouseLeave={hidePreview}
                          >
                            <div className="prompt-library-row-controls">
                              <label className="prompt-library-submit" title="Send with Enter">
                                <input
                                  aria-label={`Send with Enter for ${prompt.title}`}
                                  checked={submitPromptIds.has(prompt.id)}
                                  onChange={(event) => {
                                    const checked = event.currentTarget.checked;
                                    setSubmitPromptIds((current) => {
                                      const next = new Set(current);
                                      if (checked) next.add(prompt.id);
                                      else next.delete(prompt.id);
                                      return next;
                                    });
                                  }}
                                  type="checkbox"
                                />
                              </label>
                              <LibraryPinButton
                                disabled={busy}
                                onToggle={() => void togglePin(prompt)}
                                pinned={prompt.pinned}
                                title={prompt.title}
                              />
                              <IconButton
                                aria-controls={temporaryExpanded ? temporaryId : undefined}
                                aria-expanded={temporaryExpanded}
                                aria-haspopup="dialog"
                                aria-label={`Temporary content for ${prompt.title}`}
                                className={`prompt-library-temporary-toggle size-4 min-h-4 rounded-[4px] border p-0 ${
                                  hasTemporary || temporaryExpanded
                                    ? `${hasTemporary ? "has-content " : ""}border-[color:var(--aw-accent)] bg-[var(--aw-accent)] text-[color:var(--aw-accent-ink)] hover:bg-[var(--aw-accent-hover)]`
                                    : "border-[color:var(--aw-border)] bg-[var(--aw-field)] text-[color:var(--aw-text)]"
                                }`}
                                onClick={(event) => {
                                  temporaryTriggerRef.current = event.currentTarget;
                                  setTemporaryPromptId((current) =>
                                    current === prompt.id ? undefined : prompt.id,
                                  );
                                  setError(undefined);
                                }}
                                size="sm"
                                title={
                                  hasTemporary ? "Edit temporary content" : "Add temporary content"
                                }
                                variant="ghost"
                              >
                                <svg aria-hidden="true" viewBox="0 0 12 12">
                                  <path d="M4 2.5 8 6 4 9.5Z" fill="currentColor" />
                                </svg>
                              </IconButton>
                            </div>
                            <Button
                              aria-describedby={
                                preview?.prompt.id === prompt.id ? previewId : undefined
                              }
                              aria-label={`Insert ${prompt.title}`}
                              className="prompt-library-insert grid h-auto min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] items-start justify-start justify-items-stretch gap-[5px] whitespace-normal border-0 bg-transparent px-0.5 py-2.5 text-left text-[13px] font-normal text-[color:var(--aw-text)] hover:bg-transparent"
                              disabled={!canInsert}
                              onClick={() => {
                                try {
                                  onInsert(contentFor(prompt), submitPromptIds.has(prompt.id));
                                  setTemporaryPromptId(undefined);
                                  setOpen(false);
                                  setError(undefined);
                                } catch (failure) {
                                  setError(message(failure));
                                }
                              }}
                              size="sm"
                              variant="ghost"
                            >
                              <strong>{prompt.title}</strong>
                              <span>{prompt.content}</span>
                            </Button>
                            <div className="prompt-library-row-actions">
                              <Button
                                aria-label={`Copy ${prompt.title}`}
                                className="secondary compact-button prompt-library-copy h-auto min-h-[28px] px-2 py-[3px] text-[11px]"
                                disabled={Boolean(copying)}
                                onClick={() => void copy(prompt)}
                                size="sm"
                                title={
                                  hasTemporary
                                    ? "Copy temporary content and prompt"
                                    : "Copy prompt content"
                                }
                                variant="secondary"
                              >
                                {copying === prompt.id
                                  ? "Copying…"
                                  : copied?.id === prompt.id
                                    ? "Copied"
                                    : "Copy"}
                              </Button>
                              <Button
                                aria-label={`Edit ${prompt.title}`}
                                className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                                onClick={() => edit(prompt)}
                                size="sm"
                                variant="secondary"
                              >
                                Edit
                              </Button>
                              <Button
                                aria-label={`Delete prompt ${prompt.title}`}
                                className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                                disabled={busy}
                                onClick={() => {
                                  keepOpen();
                                  setTemporaryPromptId(undefined);
                                  setError(undefined);
                                  setDeleting(prompt);
                                }}
                                size="sm"
                                variant="secondary"
                              >
                                Del
                              </Button>
                            </div>
                          </article>
                        );
                      })
                    ) : (
                      <p className="prompt-library-hint">
                        {search
                          ? "No matching prompts."
                          : "No prompts yet. Add one to reuse it in any session."}
                      </p>
                    )}
                  </section>
                  <footer className="prompt-library-hint">
                    {canInsert
                      ? "Insert at the cursor with a newline before and after. Check “Send with Enter” to submit automatically."
                      : "Connect the terminal to insert a prompt."}
                  </footer>
                </>
              )}
            </div>,
            document.body,
          )
        : null}
      {open && !draft && !deleting && temporaryPrompt && temporaryTriggerRef.current ? (
        <PromptTemporaryContent
          anchor={temporaryTriggerRef.current}
          id={temporaryId}
          key={temporaryPrompt.id}
          onChange={(value) => {
            setTemporaryContent((current) => ({ ...current, [temporaryPrompt.id]: value }));
            setError(undefined);
          }}
          onClose={(restoreFocus = true) => {
            setTemporaryPromptId(undefined);
            if (restoreFocus) temporaryTriggerRef.current?.focus({ preventScroll: true });
          }}
          panelRef={temporaryPanelRef}
          prompt={temporaryPrompt}
          value={temporaryContent[temporaryPrompt.id] ?? ""}
        />
      ) : null}
      {open && !draft && !deleting && !temporaryPrompt && preview ? (
        <LibraryContentPreview
          anchor={preview.anchor}
          content={preview.prompt.content}
          heading="Full prompt"
          id={previewId}
          label={`Prompt preview: ${preview.prompt.title}`}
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
          kind="prompt"
          onCancel={() => {
            setDeleting(undefined);
            setError(undefined);
          }}
          onDelete={() => void remove()}
          title={deleting.title}
        >
          <p>Delete this prompt from the library? Your sessions and files will stay unchanged.</p>
        </LibraryDeleteDialog>
      ) : null}
    </>
  );
}

function PromptTemporaryContent({
  anchor,
  id,
  panelRef,
  prompt,
  value,
  onChange,
  onClose,
}: {
  anchor: HTMLButtonElement;
  id: string;
  panelRef: React.RefObject<HTMLDivElement | null>;
  prompt: SavedPrompt;
  value: string;
  onChange: (value: string) => void;
  onClose: (restoreFocus?: boolean) => void;
}): React.JSX.Element {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const closeRef = useRef(onClose);
  const panelRefLatest = useRef(panelRef);
  const [position, setPosition] = useState({ left: 12, top: 12, maxHeight: 300, ready: false });
  closeRef.current = onClose;
  panelRefLatest.current = panelRef;
  useLayoutEffect(() => {
    function positionPanel(): void {
      const bounds = anchor.getBoundingClientRect();
      const row = anchor.closest(".prompt-library-row")?.getBoundingClientRect() ?? bounds;
      const list = anchor.closest(".prompt-library-list")?.getBoundingClientRect();
      if (!anchor.isConnected || (list && (bounds.bottom < list.top || bounds.top > list.bottom))) {
        closeRef.current(false);
        return;
      }
      const width = Math.min(360, window.innerWidth - 24);
      const above = row.top - 20;
      const below = window.innerHeight - row.bottom - 20;
      const height = Math.min(258, Math.max(160, above >= 170 ? above : below));
      const top = above >= 170 ? row.top - height - 8 : row.bottom + 8;
      setPosition({
        left: Math.max(12, Math.min(bounds.left - 8, window.innerWidth - width - 12)),
        top: Math.max(12, Math.min(top, window.innerHeight - height - 12)),
        maxHeight: Math.min(height, window.innerHeight - 24),
        ready: true,
      });
    }
    positionPanel();
    window.addEventListener("resize", positionPanel);
    window.addEventListener("scroll", positionPanel, true);
    const outside = (event: PointerEvent) => {
      if (
        !panelRefLatest.current.current?.contains(event.target as Node) &&
        !anchor.contains(event.target as Node)
      ) {
        closeRef.current(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("resize", positionPanel);
      window.removeEventListener("scroll", positionPanel, true);
      document.removeEventListener("pointerdown", outside);
    };
  }, [anchor]);
  useLayoutEffect(() => {
    if (position.ready) editorRef.current?.focus({ preventScroll: true });
  }, [position.ready]);
  const combinedLength = value.trim()
    ? value.length + 2 + prompt.content.length
    : prompt.content.length;
  return createPortal(
    <div
      aria-labelledby={`${id}-title`}
      className="prompt-temporary-popover"
      id={id}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      ref={panelRef}
      role="dialog"
      style={{
        left: position.left,
        top: position.top,
        maxHeight: position.maxHeight,
        visibility: position.ready ? "visible" : "hidden",
      }}
    >
      <div>
        <div>
          <strong id={`${id}-title`}>Temporary content</strong>
          <small title={prompt.title}>{prompt.title}</small>
        </div>
        <IconButton
          aria-label="Close temporary content"
          className="secondary compact-button size-[30px] min-h-[30px] p-0 text-xs"
          onClick={() => onClose()}
          size="sm"
          variant="secondary"
        >
          ×
        </IconButton>
      </div>
      <label htmlFor={`${id}-textarea`}>
        Optional text
        <Textarea
          aria-label={`Temporary content for ${prompt.title}`}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          className="min-h-[88px] whitespace-pre-wrap"
          id={`${id}-textarea`}
          maxLength={PROMPT_CONTENT_LIMIT}
          onChange={(event) => onChange(event.target.value)}
          placeholder="Add a PR URL, context, or other text for this use…"
          ref={editorRef}
          rows={4}
          spellCheck={false}
          value={value}
          wrap="soft"
        />
      </label>
      <p
        className={
          combinedLength > PROMPT_CONTENT_LIMIT ? "prompt-library-error" : "prompt-library-hint"
        }
      >
        {combinedLength > PROMPT_CONTENT_LIMIT
          ? "Combined prompt is too long. Shorten this text before inserting or copying."
          : "Added above the saved prompt with a blank line. Used by Insert and Copy."}
      </p>
      <div>
        <Button
          className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
          disabled={!value}
          onClick={() => onChange("")}
          size="sm"
          variant="secondary"
        >
          Clear
        </Button>
        <small>Temporary · saved prompt stays unchanged</small>
        <Button
          className="compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
          onClick={() => onClose()}
          size="sm"
          variant="primary"
        >
          Done
        </Button>
      </div>
    </div>,
    document.body,
  );
}

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
