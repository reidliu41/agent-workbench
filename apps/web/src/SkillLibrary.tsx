import type {
  NativeSkill,
  SkillDeletionPreview,
  SkillLibraryResponse,
  Task,
} from "@agent-workbench/protocol";
import {
  isFullSkillDocument,
  matchesSearch,
  SEARCH_QUERY_LIMIT,
  SKILL_CONTENT_LIMIT,
  SKILL_NAME_PATTERN,
  searchTerms,
  skillDocument,
  skillTemplate,
  skillTitle,
  withSkillTitle,
} from "@agent-workbench/protocol";
import { RefreshCw, X } from "@madronis/icons";
import { Alert, Badge, Button, IconButton, Input, Textarea } from "@madronis/react";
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

interface Draft {
  locationId: string;
  name: string;
  title: string;
  description: string;
  instructions: string;
  source: string;
  advanced: boolean;
  revision?: string;
}

export function SkillLibrary({ task, token }: { task: Task; token: string }): React.JSX.Element {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const previewId = useId();
  const previewRef = useRef<HTMLDivElement>(null);
  const previewTimer = useRef<number | undefined>(undefined);
  const hoverOpened = useRef(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const busyRef = useRef(false);
  const alive = useRef(true);
  const version = useRef(0);
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<SkillLibraryResponse>();
  const [draft, setDraft] = useState<Draft>();
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [available, setAvailable] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [deleting, setDeleting] = useState<NativeSkill>();
  const [deletion, setDeletion] = useState<SkillDeletionPreview>();
  const [checkingDeletion, setCheckingDeletion] = useState(false);
  const deletionController = useRef<AbortController | undefined>(undefined);
  const [preview, setPreview] = useState<{ skill: NativeSkill; anchor: HTMLElement }>();
  const [position, setPosition] = useState({ left: 12, top: 12, maxHeight: 500 });
  const url = `/api/sessions/${encodeURIComponent(task.id)}/skills`;

  const request = useCallback(
    async <T,>(suffix = "", method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> => {
      const response = await apiFetch(
        `${url}${suffix}`,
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
      if (!response.ok) {
        if (response.status === 404 && !suffix) {
          throw new Error(
            "Native Skills need the updated Workbench gateway. Restart Workbench when running CLI and Shell work can be interrupted.",
          );
        }
        const result = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(result.message || "Could not access the native skill files.");
      }
      return response.json() as Promise<T>;
    },
    [url, token],
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const current = ++version.current;
      setLoading(true);
      setError(undefined);
      try {
        const result = await request<SkillLibraryResponse>("", "GET", undefined, signal);
        const locations = result.locations.filter(
          (item) =>
            (item.scope === "personal" ||
              (task.backendId === "hermes" && item.scope === "project")) &&
            (task.backendId !== "codex" || !/[\\/]\.agents[\\/]skills[\\/]?$/.test(item.directory)),
        );
        const ids = new Set(locations.map((item) => item.id));
        if (alive.current && current === version.current) {
          setCatalog({
            ...result,
            locations,
            skills: result.skills
              .filter((skill) => ids.has(skill.locationId))
              .map((skill) => ({
                ...skill,
                title: skillTitle(skill.content, skill.title || skill.name),
              })),
          });
        }
      } catch (failure) {
        if (alive.current && !signal?.aborted && current === version.current) {
          setError(message(failure));
        }
      } finally {
        if (alive.current && !signal?.aborted && current === version.current) setLoading(false);
      }
    },
    [request, task.backendId],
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

  function showPreview(skill: NativeSkill, anchor: HTMLElement): void {
    if (!deleting) {
      keepPreview();
      setPreview({ skill, anchor });
    }
  }

  const editing = Boolean(draft);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Dismiss previews whenever the library, editor, catalog, selection, or query changes.
  useEffect(() => {
    keepPreview();
    setPreview(undefined);
  }, [open, editing, query, catalog, deleting, keepPreview]);
  useEffect(() => () => keepPreview(), [keepPreview]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      version.current++;
      keepOpen();
      deletionController.current?.abort();
    };
  }, [keepOpen]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/health", { signal: controller.signal, cache: "no-store" })
      .then((response) => response.json())
      .then((health: { features?: { nativeSkills?: number; nativeSkillDeletion?: number } }) => {
        if (!controller.signal.aborted) {
          setAvailable(health.features?.nativeSkills === 1);
          setCanDelete(health.features?.nativeSkillDeletion === 1);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      controller.abort();
      version.current++;
    };
  }, [open, load]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(580, window.innerWidth - 24);
      const top = Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - 260));
      setPosition({
        left: Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12)),
        top,
        maxHeight: window.innerHeight - top - 12,
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  const focusKey = !open ? "" : draft ? `draft:${draft.revision ?? "new"}` : "search";
  useEffect(() => {
    if (!focusKey || (focusKey === "search" && hoverOpened.current)) return;
    panel.current
      ?.querySelector<HTMLInputElement>(
        focusKey === "search" ? '[aria-label="Search skills"]' : '[name="skill-title"]',
      )
      ?.focus();
  }, [focusKey]);

  useEffect(() => {
    keepOpen();
    if (!open) {
      hoverOpened.current = false;
      return;
    }
    if (editing || busy || deleting) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      [trigger, panel, previewRef].some((ref) => ref.current?.contains(target));
    const collapse = () => {
      if (closeTimer.current === undefined) {
        closeTimer.current = window.setTimeout(() => setOpen(false), 160);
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
        !(event.target instanceof Element && event.target.closest(".native-skill-row"))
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
    const outside = (event: PointerEvent) => {
      if (!inside(event.target)) setOpen(false);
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
  }, [open, editing, busy, deleting, hidePreview, keepOpen]);

  const close = useCallback(() => {
    if (busyRef.current) return;
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);

  function preferredLocation() {
    return catalog?.locations.find((item) => item.primary) ?? catalog?.locations[0];
  }

  function edit(skill?: NativeSkill): void {
    hoverOpened.current = false;
    keepOpen();
    setError(undefined);
    setDraft(
      skill
        ? {
            locationId: skill.locationId,
            name: skill.name,
            title: skill.title,
            description: skill.description,
            source: skill.content,
            instructions: "",
            advanced: true,
            revision: skill.revision,
          }
        : {
            locationId: preferredLocation()?.id ?? "",
            name: "",
            title: "",
            description: "",
            instructions: skillTemplate(),
            source: "",
            advanced: false,
          },
    );
  }

  async function save(): Promise<void> {
    if (!draft || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await request<NativeSkill>("", draft.revision ? "PUT" : "POST", {
        locationId: draft.locationId,
        name: draft.name,
        content: draft.advanced
          ? draft.source
          : skillDocument(draft.name, draft.description, draft.instructions, draft.title),
        ...(draft.revision ? { revision: draft.revision } : {}),
      });
      if (alive.current) {
        setDraft(undefined);
        setQuery("");
        await load();
      }
    } catch (failure) {
      if (alive.current) {
        const detail = message(failure);
        setError(
          /\bdescription\b/i.test(detail)
            ? "Add a non-empty description of 1–1024 characters in the YAML header, between the --- lines. Put detailed instructions below the closing ---."
            : detail,
        );
        if (/\bdescription\b/i.test(detail)) {
          requestAnimationFrame(() => {
            const input = panel.current?.querySelector<HTMLTextAreaElement>(
              '[aria-label="Skill source"], [name="skill-description"], [aria-label="Skill instructions"]',
            );
            input?.focus();
            const match = input && /(?:^|\n)description:[^\r\n]*/.exec(input.value);
            if (input && match) {
              input.setSelectionRange(
                match.index + match[0].indexOf("description:"),
                match.index + match[0].length,
              );
            }
          });
        }
      }
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function reviewDeletion(skill: NativeSkill): Promise<void> {
    keepOpen();
    hoverOpened.current = false;
    deletionController.current?.abort();
    const controller = new AbortController();
    deletionController.current = controller;
    setDeleting(skill);
    setDeletion(undefined);
    setCheckingDeletion(true);
    setError(undefined);
    try {
      const result = await request<SkillDeletionPreview>(
        `/${encodeURIComponent(skill.locationId)}/${encodeURIComponent(skill.name)}/deletion`,
        "GET",
        undefined,
        controller.signal,
      );
      if (alive.current && !controller.signal.aborted) setDeletion(result);
    } catch (failure) {
      if (alive.current && !controller.signal.aborted) setError(message(failure));
    } finally {
      if (alive.current && !controller.signal.aborted) setCheckingDeletion(false);
    }
  }

  function cancelDeletion(): void {
    if (busyRef.current) return;
    deletionController.current?.abort();
    setDeleting(undefined);
    setDeletion(undefined);
    setCheckingDeletion(false);
    setError(undefined);
  }

  async function remove(): Promise<void> {
    if (!deleting || !deletion || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await request(
        `/${encodeURIComponent(deleting.locationId)}/${encodeURIComponent(deleting.name)}`,
        "DELETE",
        {
          confirmedDirectory: deletion.directory,
          revision: deletion.revision,
        },
      );
      if (alive.current) {
        setDeleting(undefined);
        setDeletion(undefined);
        await load();
      }
    } catch (failure) {
      if (alive.current) setError(message(failure));
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const location = catalog?.locations.find((item) => item.id === draft?.locationId);
  const imported = Boolean(draft && !draft.advanced && isFullSkillDocument(draft.instructions));
  const sourceText = draft
    ? draft.advanced
      ? draft.source
      : skillDocument(draft.name, draft.description, draft.instructions, draft.title)
    : "";
  const terms = useMemo(() => searchTerms(query), [query]);
  const deferredTerms = useDeferredValue(terms);
  const searchIndex = useMemo(
    () =>
      catalog?.skills.map((skill) => ({
        skill,
        text: `${skill.title}\n${skill.name}\n${skill.description}\n${skill.content}`.toLowerCase(),
      })) ?? [],
    [catalog],
  );
  const filtered = searchIndex
    .filter((entry) => matchesSearch(entry.text, deferredTerms))
    .map((entry) => entry.skill);

  return (
    <>
      <Button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Skill library"
        className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
        disabled={busy || !available}
        onClick={(event) => {
          keepOpen();
          const opening = hoverOpened.current && event.detail > 0;
          hoverOpened.current = false;
          setOpen(opening || !open);
          if (opening) {
            panel.current?.querySelector<HTMLInputElement>('[aria-label="Search skills"]')?.focus();
          }
        }}
        onPointerEnter={(event) => {
          if (available && event.pointerType === "mouse") {
            keepOpen();
            if (!open) {
              hoverOpened.current = true;
              setOpen(true);
            }
          }
        }}
        ref={trigger}
        size="sm"
        title={
          available
            ? "Manage native SKILL.md files"
            : "Restart the Workbench gateway to enable native Skills"
        }
        variant="secondary"
      >
        Skills
      </Button>
      {open
        ? createPortal(
            <div
              aria-label="Skill library"
              className="prompt-library-panel native-skill-library"
              id={id}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                }
              }}
              ref={panel}
              role="dialog"
              style={position}
            >
              <header>
                <h3>{draft ? (draft.revision ? "Edit skill" : "New skill") : "Skill library"}</h3>
                {!draft ? (
                  <>
                    <Button
                      className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                      disabled={loading || !catalog}
                      onClick={() => edit()}
                      size="sm"
                      variant="secondary"
                    >
                      + New skill
                    </Button>
                    <Button
                      className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                      disabled={loading}
                      onClick={() => void load()}
                      size="sm"
                      variant="secondary"
                    >
                      <RefreshCw aria-hidden="true" size={14} />
                      Refresh
                    </Button>
                  </>
                ) : null}
                <IconButton
                  aria-label="Close skill library"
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
                  className="prompt-library-editor native-skill-editor"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                  }}
                >
                  <label htmlFor={`${id}-title`}>
                    Title
                    <Input
                      autoComplete="off"
                      disabled={busy}
                      id={`${id}-title`}
                      maxLength={160}
                      name="skill-title"
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          title: event.target.value,
                          ...(draft.advanced
                            ? { source: withSkillTitle(draft.source, event.target.value) }
                            : {}),
                        })
                      }
                      placeholder="Display title"
                      required={!imported}
                      size="sm"
                      value={draft.title}
                    />
                  </label>
                  <label htmlFor={`${id}-name`}>
                    Skill name · directory
                    <Input
                      autoComplete="off"
                      disabled={busy}
                      id={`${id}-name`}
                      maxLength={64}
                      name="skill-name"
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                      pattern={SKILL_NAME_PATTERN}
                      placeholder="skill-name"
                      readOnly={Boolean(draft.revision)}
                      required
                      size="sm"
                      value={draft.name}
                    />
                  </label>
                  <p className="skill-destination">
                    SKILL.md location
                    <code>
                      {location?.directory}/{draft.name || "skill-name"}/SKILL.md
                    </code>
                    <small>
                      {location?.scope === "project"
                        ? "Project skill · available to this CLI in this workspace."
                        : "Personal skill · available to this CLI across your projects."}
                    </small>
                  </p>
                  {draft.advanced ? (
                    <>
                      <label htmlFor={`${id}-source`}>
                        SKILL.md
                        <Textarea
                          aria-label="Skill source"
                          className="skill-source"
                          disabled={busy}
                          id={`${id}-source`}
                          maxLength={SKILL_CONTENT_LIMIT}
                          onChange={(event) => {
                            setError(undefined);
                            setDraft({
                              ...draft,
                              source: event.target.value,
                              title: skillTitle(event.target.value, draft.name),
                            });
                          }}
                          rows={13}
                          spellCheck={false}
                          value={draft.source}
                          wrap="soft"
                        />
                      </label>
                      <small>
                        The YAML header must include name and a description of 1–1024 characters.
                        Write longer instructions below the closing ---.
                      </small>
                    </>
                  ) : (
                    <>
                      {!imported ? (
                        <>
                          <label htmlFor={`${id}-description`}>
                            Description · required
                            <Textarea
                              autoComplete="off"
                              disabled={busy}
                              id={`${id}-description`}
                              name="skill-description"
                              onChange={(event) => {
                                setError(undefined);
                                setDraft({ ...draft, description: event.target.value });
                              }}
                              placeholder="What it does and when the agent should use it"
                              required
                              rows={2}
                              value={draft.description}
                              wrap="soft"
                            />
                          </label>
                          <small
                            aria-live="polite"
                            className={
                              draft.description.length > 1024 ? "prompt-library-error" : undefined
                            }
                          >
                            {draft.description.length} / 1024 characters · Describe when to use this
                            skill. Put detailed steps in Instructions.
                          </small>
                        </>
                      ) : (
                        <small role="status">
                          Complete SKILL.md detected. Your Title replaces its Markdown heading;
                          leave Title empty to keep the original. Its YAML and other content stay
                          unchanged. Skill name must match the name in that file.
                        </small>
                      )}
                      <label htmlFor={`${id}-instructions`}>
                        Instructions
                        <Textarea
                          aria-label="Skill instructions"
                          disabled={busy}
                          id={`${id}-instructions`}
                          maxLength={SKILL_CONTENT_LIMIT}
                          onChange={(event) =>
                            setDraft({ ...draft, instructions: event.target.value })
                          }
                          rows={11}
                          value={draft.instructions}
                          wrap="soft"
                        />
                      </label>
                      <Button
                        className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                        disabled={busy || (!imported && draft.description.length > 1024)}
                        onClick={(event) => {
                          if (!event.currentTarget.form?.reportValidity()) return;
                          if (!imported && !draft.description.trim()) {
                            setError(
                              "Description is required (1–1024 characters). Put detailed steps in Instructions.",
                            );
                            panel.current
                              ?.querySelector<HTMLTextAreaElement>('[name="skill-description"]')
                              ?.focus();
                            return;
                          }
                          setDraft({ ...draft, source: sourceText, advanced: true });
                        }}
                        size="sm"
                        type="button"
                        variant="secondary"
                      >
                        Edit generated SKILL.md
                      </Button>
                    </>
                  )}
                  <small>
                    Title becomes the Markdown # heading; skill name becomes the directory and YAML
                    name. Your description and instructions are saved as written, in any language.
                    Custom frontmatter and supporting files stay intact when editing.
                  </small>
                  {!draft.advanced ? (
                    <details className="skill-source-preview">
                      <summary>Preview SKILL.md</summary>
                      <pre>{sourceText}</pre>
                    </details>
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
                      disabled={
                        busy ||
                        !draft.locationId ||
                        !draft.name ||
                        (!draft.advanced &&
                          !imported &&
                          (!draft.description.trim() ||
                            draft.description.length > 1024 ||
                            !draft.title.trim())) ||
                        sourceText.length > SKILL_CONTENT_LIMIT
                      }
                      size="sm"
                      type="submit"
                      variant="primary"
                    >
                      {busy ? "Saving…" : "Save skill"}
                    </Button>
                  </footer>
                </form>
              ) : (
                <>
                  <Input
                    aria-label="Search skills"
                    maxLength={SEARCH_QUERY_LIMIT}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search skills and content…"
                    size="sm"
                    type="search"
                    value={query}
                    wrapperClassName="prompt-library-search w-[calc(100%-24px)]"
                  />
                  <section
                    aria-busy={loading}
                    aria-label="Native skills"
                    className="prompt-library-list"
                    onScroll={() => setPreview(undefined)}
                  >
                    {loading ? (
                      <p className="prompt-library-hint">Loading native skills…</p>
                    ) : filtered.length ? (
                      filtered.map((skill) => (
                        <article
                          aria-describedby={preview?.skill.id === skill.id ? previewId : undefined}
                          className="native-skill-row"
                          key={skill.id}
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
                          onFocus={(event) => showPreview(skill, event.currentTarget)}
                          onMouseEnter={(event) => showPreview(skill, event.currentTarget)}
                          onMouseLeave={hidePreview}
                        >
                          <div>
                            <strong>{skill.title}</strong>
                            <Badge
                              className="skill-scope px-[5px] py-px text-[10px]"
                              tone="neutral"
                            >
                              {skill.scope === "personal" ? "Personal" : "Project"}
                            </Badge>
                            <p>{skill.description}</p>
                            <code title={skill.path}>{skill.path}</code>
                          </div>
                          <div className="prompt-library-row-actions">
                            <Button
                              aria-label={`Edit skill ${skill.name}`}
                              className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                              disabled={busy}
                              onClick={() => edit(skill)}
                              size="sm"
                              variant="secondary"
                            >
                              Edit
                            </Button>
                            <Button
                              aria-label={`Delete skill ${skill.name}`}
                              className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
                              disabled={busy || !canDelete}
                              onClick={() => void reviewDeletion(skill)}
                              size="sm"
                              title={
                                canDelete
                                  ? "Delete this skill directory"
                                  : "Restart the Workbench gateway to enable Skill deletion"
                              }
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
                          ? "No matching skills."
                          : "No native skills found. Add one to make it available to this CLI."}
                      </p>
                    )}
                  </section>
                  <footer className="prompt-library-hint">
                    Saves standard SKILL.md files in native loading directories. The CLI discovers
                    skills and chooses relevant ones from their descriptions.{" "}
                    {task.backendId === "claude"
                      ? "If a new skill is missing, run /reload-skills."
                      : task.backendId === "opencode"
                        ? "OpenCode discovers personal skills automatically for new turns."
                        : task.backendId === "hermes"
                          ? "Mad Hermes discovers personal and workspace skills for new turns."
                          : "If autocomplete is stale, open /skills → Enable/Disable Skills, then close the menu with Esc to reload. No skill needs toggling."}
                    {catalog?.skipped ? (
                      <span>
                        {catalog.skipped} linked or unsupported entries are managed outside this
                        editor.
                      </span>
                    ) : null}
                  </footer>
                </>
              )}
            </div>,
            document.body,
          )
        : null}
      {open && !draft && !deleting && preview ? (
        <LibraryContentPreview
          anchor={preview.anchor}
          content={preview.skill.content}
          heading="Full skill"
          id={previewId}
          label={`Skill preview: ${preview.skill.title}`}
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
          kind="skill"
          onCancel={cancelDeletion}
          onDelete={() => void remove()}
          ready={Boolean(deletion) && !checkingDeletion}
          title={deleting.title}
        >
          <p>
            {task.backendId === "codex"
              ? "Codex CLI"
              : task.backendId === "opencode"
                ? "OpenCode"
                : task.backendId === "hermes"
                  ? "Mad Hermes"
                  : "Claude Code"}{" "}
            · {deleting.scope === "personal" ? "Personal" : "Project"} · {deleting.name}
          </p>
          <strong>Location</strong>
          <code>{deletion?.directory ?? deleting.path.replace(/[\\/]SKILL\.md$/, "")}</code>
          <p>
            Delete this entire directory, including SKILL.md and all supporting files? This cannot
            be undone.
          </p>
          {deleting.scope === "project" ? (
            <p>Files tracked by Git will appear as deletions in the working tree.</p>
          ) : null}
          <p aria-live="polite">
            {checkingDeletion
              ? "Checking the skill directory…"
              : deletion
                ? `${deletion.files} files · ${deletion.directories} subfolders`
                : "Directory verification did not complete. Cancel and try again."}
          </p>
        </LibraryDeleteDialog>
      ) : null}
    </>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
