import React, { useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SKILL_CONTENT_LIMIT, SKILL_NAME_PATTERN, skillDocument, skillTemplate, skillTitle, withSkillTitle, isFullSkillDocument } from "@agent-workbench/protocol";
import { matchesSearch, SEARCH_QUERY_LIMIT, searchTerms } from "@agent-workbench/protocol";
import type { NativeSkill, SkillDeletionPreview, SkillLibraryResponse, Task } from "@agent-workbench/protocol";
import { LibraryContentPreview } from "./LibraryContentPreview";
import { LibraryDeleteDialog } from "./LibraryDeleteDialog";

interface Draft { locationId: string; name: string; title: string; description: string; instructions: string; source: string; advanced: boolean; revision?: string }

export function SkillLibrary({ task, token }: { task: Task; token: string }): React.JSX.Element {
  const id = useId(), trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const previewId = useId(), previewRef = useRef<HTMLDivElement>(null), previewTimer = useRef<number | undefined>(undefined);
  const hoverOpened = useRef(false), closeTimer = useRef<number | undefined>(undefined), busyRef = useRef(false), alive = useRef(true), version = useRef(0);
  const [open, setOpen] = useState(false), [catalog, setCatalog] = useState<SkillLibraryResponse>(), [draft, setDraft] = useState<Draft>();
  const [query, setQuery] = useState(""), [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  const [available, setAvailable] = useState(false);
  const [canDelete, setCanDelete] = useState(false), [deleting, setDeleting] = useState<NativeSkill>();
  const [deletion, setDeletion] = useState<SkillDeletionPreview>(), [checkingDeletion, setCheckingDeletion] = useState(false);
  const deletionController = useRef<AbortController | undefined>(undefined);
  const [preview, setPreview] = useState<{ skill: NativeSkill; anchor: HTMLElement }>();
  const [position, setPosition] = useState({ left: 12, top: 12, maxHeight: 500 });
  const url = `/api/sessions/${encodeURIComponent(task.id)}/skills`;
  const request = useCallback(async <T,>(suffix = "", method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> => {
    const response = await fetch(`${url}${suffix}?token=${encodeURIComponent(token)}`, { method, signal, cache: "no-store",
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
    if (!response.ok) {
      if (response.status === 404 && !suffix) throw new Error("Native Skills need the updated Workbench gateway. Restart Workbench when running CLI and Shell work can be interrupted.");
      const result = await response.json().catch(() => ({})) as { message?: string };
      throw new Error(result.message || "Could not access the native skill files.");
    }
    return response.json() as Promise<T>;
  }, [url, token]);
  const load = useCallback(async (signal?: AbortSignal) => {
    const current = ++version.current; setLoading(true); setError(undefined);
    try {
      const result = await request<SkillLibraryResponse>("", "GET", undefined, signal);
      // Older gateways also return project/shared directories. Keep the quick
      // editor personal-only even before that gateway is restarted.
      const locations = result.locations.filter((item) => item.scope === "personal" && (task.backendId !== "codex" || !/[\\/]\.agents[\\/]skills[\\/]?$/.test(item.directory)));
      const ids = new Set(locations.map((item) => item.id));
      if (alive.current && current === version.current) setCatalog({ ...result, locations, skills: result.skills.filter((skill) => ids.has(skill.locationId)).map((skill) => ({ ...skill, title: skillTitle(skill.content, skill.title || skill.name) })) });
    }
    catch (failure) { if (alive.current && !signal?.aborted && current === version.current) setError(message(failure)); }
    finally { if (alive.current && !signal?.aborted && current === version.current) setLoading(false); }
  }, [request, task.backendId]);
  function keepOpen(): void { if (closeTimer.current !== undefined) clearTimeout(closeTimer.current); closeTimer.current = undefined; }
  function keepPreview(): void { if (previewTimer.current !== undefined) clearTimeout(previewTimer.current); previewTimer.current = undefined; }
  function hidePreview(): void { keepPreview(); previewTimer.current = window.setTimeout(() => setPreview(undefined), 160); }
  function showPreview(skill: NativeSkill, anchor: HTMLElement): void { if (!deleting) { keepPreview(); setPreview({ skill, anchor }); } }
  useEffect(() => { keepPreview(); setPreview(undefined); }, [open, Boolean(draft), query, catalog, deleting]);
  useEffect(() => () => keepPreview(), []);
  useEffect(() => { alive.current = true; return () => { alive.current = false; version.current++; keepOpen(); deletionController.current?.abort(); }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/health', { signal: controller.signal, cache: 'no-store' }).then((response) => response.json()).then((health: { features?: { nativeSkills?: number; nativeSkillDeletion?: number } }) => {
      if (!controller.signal.aborted) { setAvailable(health.features?.nativeSkills === 1); setCanDelete(health.features?.nativeSkillDeletion === 1); }
    }).catch(() => undefined);
    return () => controller.abort();
  }, []);
  useEffect(() => { if (!open) return; const controller = new AbortController(); void load(controller.signal); return () => { controller.abort(); version.current++; }; }, [open, load]);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => { const anchor = trigger.current?.getBoundingClientRect(); if (!anchor) return;
      const width = Math.min(580, innerWidth - 24), top = Math.max(12, Math.min(anchor.bottom + 8, innerHeight - 260));
      setPosition({ left: Math.max(12, Math.min(anchor.right - width, innerWidth - width - 12)), top, maxHeight: innerHeight - top - 12 }); };
    place(); window.addEventListener("resize", place); window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open]);
  useEffect(() => {
    if (open && (draft || !hoverOpened.current)) panel.current?.querySelector<HTMLInputElement>(draft ? '[name="skill-title"]' : '[aria-label="Search skills"]')?.focus();
  }, [open, Boolean(draft), draft?.revision]);
  useEffect(() => {
    keepOpen(); if (!open) { hoverOpened.current = false; return; } if (draft || busy || deleting) return;
    const inside = (target: EventTarget | null) => target instanceof Node && [trigger, panel, previewRef].some((ref) => ref.current?.contains(target));
    const collapse = () => { if (closeTimer.current === undefined) closeTimer.current = window.setTimeout(() => setOpen(false), 160); };
    const enter = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      if (!inside(event.target)) { collapse(); return; }
      keepOpen();
      if (!previewRef.current?.contains(event.target as Node) && !(event.target instanceof Element && event.target.closest('.native-skill-row'))) hidePreview();
    };
    const leave = (event: PointerEvent) => { if (event.pointerType !== "mouse" || !inside(event.target) || inside(event.relatedTarget)) return;
      keepOpen(); collapse(); };
    const outside = (event: PointerEvent) => { if (!inside(event.target)) setOpen(false); };
    document.addEventListener("pointerover", enter); document.addEventListener("pointerout", leave); document.addEventListener("pointerdown", outside);
    return () => { keepOpen(); document.removeEventListener("pointerover", enter); document.removeEventListener("pointerout", leave); document.removeEventListener("pointerdown", outside); };
  }, [open, Boolean(draft), busy, deleting]);
  function close(): void { if (!busyRef.current) { setOpen(false); trigger.current?.focus({ preventScroll: true }); } }
  function preferredLocation() {
    return catalog?.locations.find((item) => item.primary) ?? catalog?.locations[0];
  }
  function edit(skill?: NativeSkill): void {
    hoverOpened.current = false; keepOpen(); setError(undefined);
    setDraft(skill ? { locationId: skill.locationId, name: skill.name, title: skill.title, description: skill.description, source: skill.content, instructions: "", advanced: true, revision: skill.revision }
      : { locationId: preferredLocation()?.id ?? "", name: "", title: "", description: "", instructions: skillTemplate(), source: "", advanced: false });
  }
  async function save(): Promise<void> {
    if (!draft || busyRef.current) return; busyRef.current = true; setBusy(true); setError(undefined);
    try {
      await request<NativeSkill>("", draft.revision ? "PUT" : "POST", { locationId: draft.locationId, name: draft.name, content: draft.advanced ? draft.source : skillDocument(draft.name, draft.description, draft.instructions, draft.title), ...(draft.revision ? { revision: draft.revision } : {}) });
      if (alive.current) { setDraft(undefined); setQuery(""); await load(); }
    } catch (failure) {
      if (alive.current) {
        const detail = message(failure);
        setError(/\bdescription\b/i.test(detail) ? "Add a non-empty description of 1–1024 characters in the YAML header, between the --- lines. Put detailed instructions below the closing ---." : detail);
        if (/\bdescription\b/i.test(detail)) requestAnimationFrame(() => {
          const input = panel.current?.querySelector<HTMLTextAreaElement>('[aria-label="Skill source"], [name="skill-description"], [aria-label="Skill instructions"]');
          input?.focus();
          const match = input && /(?:^|\n)description:[^\r\n]*/.exec(input.value);
          if (input && match) input.setSelectionRange(match.index + match[0].indexOf("description:"), match.index + match[0].length);
        });
      }
    }
    finally { busyRef.current = false; if (alive.current) setBusy(false); }
  }
  async function reviewDeletion(skill: NativeSkill): Promise<void> {
    keepOpen(); hoverOpened.current = false;
    deletionController.current?.abort();
    const controller = new AbortController(); deletionController.current = controller;
    setDeleting(skill); setDeletion(undefined); setCheckingDeletion(true); setError(undefined);
    try {
      const result = await request<SkillDeletionPreview>(`/${encodeURIComponent(skill.locationId)}/${encodeURIComponent(skill.name)}/deletion`, "GET", undefined, controller.signal);
      if (alive.current && !controller.signal.aborted) setDeletion(result);
    } catch (failure) { if (alive.current && !controller.signal.aborted) setError(message(failure)); }
    finally { if (alive.current && !controller.signal.aborted) setCheckingDeletion(false); }
  }
  function cancelDeletion(): void {
    if (busyRef.current) return;
    deletionController.current?.abort(); setDeleting(undefined); setDeletion(undefined); setCheckingDeletion(false); setError(undefined);
  }
  async function remove(): Promise<void> {
    if (!deleting || !deletion || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(undefined);
    try {
      await request(`/${encodeURIComponent(deleting.locationId)}/${encodeURIComponent(deleting.name)}`, "DELETE", { confirmedDirectory: deletion.directory, revision: deletion.revision });
      if (alive.current) { setDeleting(undefined); setDeletion(undefined); await load(); }
    } catch (failure) { if (alive.current) setError(message(failure)); }
    finally { busyRef.current = false; if (alive.current) setBusy(false); }
  }
  const location = catalog?.locations.find((item) => item.id === draft?.locationId);
  const imported = Boolean(draft && !draft.advanced && isFullSkillDocument(draft.instructions));
  const sourceText = draft ? draft.advanced ? draft.source : skillDocument(draft.name, draft.description, draft.instructions, draft.title) : "";
  const terms = useMemo(() => searchTerms(query), [query]), deferredTerms = useDeferredValue(terms);
  const searchIndex = useMemo(() => catalog?.skills.map((skill) => ({ skill, text: `${skill.title}\n${skill.name}\n${skill.description}\n${skill.content}`.toLowerCase() })) ?? [], [catalog]);
  const filtered = searchIndex.filter((entry) => matchesSearch(entry.text, deferredTerms)).map((entry) => entry.skill);
  return <>
    <button aria-label="Skill library" aria-controls={open ? id : undefined} aria-expanded={open} aria-haspopup="dialog" className="secondary compact-button" disabled={busy || !available}
      title={available ? 'Manage native SKILL.md files' : 'Restart the Workbench gateway to enable native Skills'}
      ref={trigger} onPointerEnter={(event) => { if (available && event.pointerType === "mouse") { keepOpen(); if (!open) { hoverOpened.current = true; setOpen(true); } } }}
      onClick={(event) => { keepOpen(); const opening = hoverOpened.current && event.detail > 0; hoverOpened.current = false; setOpen(opening || !open);
        if (opening) panel.current?.querySelector<HTMLInputElement>('[aria-label="Search skills"]')?.focus(); }} type="button">Skills</button>
    {open ? createPortal(<div aria-label="Skill library" className="prompt-library-panel native-skill-library" id={id} ref={panel} role="dialog" style={position}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <header><h3>{draft ? draft.revision ? "Edit skill" : "New skill" : "Skill library"}</h3>
        {!draft ? <><button className="secondary compact-button" disabled={loading || !catalog} onClick={() => edit()} type="button">+ New skill</button>
          <button className="secondary compact-button" disabled={loading} onClick={() => void load()} type="button">Refresh</button></> : null}
        <button aria-label="Close skill library" className="secondary compact-button" disabled={busy} onClick={close} type="button">×</button></header>
      {error ? <p className="prompt-library-error" role="alert">{error}</p> : null}
      {draft ? <form className="prompt-library-editor native-skill-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label>Title<input autoComplete="off" disabled={busy} maxLength={160} name="skill-title" onChange={(event) => setDraft({ ...draft, title: event.target.value,
          ...(draft.advanced ? { source: withSkillTitle(draft.source, event.target.value) } : {}) })} placeholder="Display title" required={!imported} value={draft.title} /></label>
        <label>Skill name · directory<input autoComplete="off" disabled={busy} maxLength={64} name="skill-name" onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          pattern={SKILL_NAME_PATTERN} placeholder="skill-name" readOnly={Boolean(draft.revision)} required value={draft.name} /></label>
        <p className="skill-destination">SKILL.md location<code>{location?.directory}/{draft.name || "skill-name"}/SKILL.md</code>
          <small>Personal skill · available to this CLI across your projects.</small></p>
        {draft.advanced ? <><label>SKILL.md<textarea aria-label="Skill source" className="skill-source" disabled={busy} maxLength={SKILL_CONTENT_LIMIT} onChange={(event) => { setError(undefined); setDraft({ ...draft, source: event.target.value, title: skillTitle(event.target.value, draft.name) }); }} rows={13} spellCheck={false} value={draft.source} wrap="soft" /></label>
          <small>The YAML header must include name and a description of 1–1024 characters. Write longer instructions below the closing ---.</small></> : <>
          {!imported ? <><label>Description · required<textarea autoComplete="off" disabled={busy} name="skill-description" onChange={(event) => { setError(undefined); setDraft({ ...draft, description: event.target.value }); }} placeholder="What it does and when the agent should use it" required rows={2} value={draft.description} wrap="soft" /></label>
          <small aria-live="polite" className={draft.description.length > 1024 ? "prompt-library-error" : undefined}>{draft.description.length} / 1024 characters · Describe when to use this skill. Put detailed steps in Instructions.</small></> : <small role="status">Complete SKILL.md detected. Your Title replaces its Markdown heading; leave Title empty to keep the original. Its YAML and other content stay unchanged. Skill name must match the name in that file.</small>}
          <label>Instructions<textarea aria-label="Skill instructions" disabled={busy} maxLength={SKILL_CONTENT_LIMIT} onChange={(event) => setDraft({ ...draft, instructions: event.target.value })} rows={11} value={draft.instructions} wrap="soft" /></label>
          <button className="secondary compact-button" disabled={busy || !imported && draft.description.length > 1024} onClick={(event) => {
            if (!event.currentTarget.form?.reportValidity()) return;
            if (!imported && !draft.description.trim()) {
              setError("Description is required (1–1024 characters). Put detailed steps in Instructions.");
              panel.current?.querySelector<HTMLTextAreaElement>('[name="skill-description"]')?.focus();
              return;
            }
            setDraft({ ...draft, source: sourceText, advanced: true });
          }} type="button">Edit generated SKILL.md</button>
        </>}
        <small>Title becomes the Markdown # heading; skill name becomes the directory and YAML name. Your description and instructions are saved as written, in any language. Custom frontmatter and supporting files stay intact when editing.</small>
        {!draft.advanced ? <details className="skill-source-preview"><summary>Preview SKILL.md</summary><pre>{sourceText}</pre></details> : null}
        <footer><button className="secondary compact-button" disabled={busy} onClick={() => { setDraft(undefined); setError(undefined); }} type="button">Cancel</button>
          <button className="compact-button" disabled={busy || !draft.locationId || !draft.name || !draft.advanced && !imported && (!draft.description.trim() || draft.description.length > 1024 || !draft.title.trim()) || sourceText.length > SKILL_CONTENT_LIMIT} type="submit">{busy ? "Saving…" : "Save skill"}</button></footer>
      </form> : <>
        <input aria-label="Search skills" className="prompt-library-search" maxLength={SEARCH_QUERY_LIMIT} onChange={(event) => setQuery(event.target.value)} placeholder="Search skills and content…" type="search" value={query} />
        <div aria-label="Native skills" aria-busy={loading} className="prompt-library-list" onScroll={() => setPreview(undefined)}>
          {loading ? <p className="prompt-library-hint">Loading native skills…</p> : filtered.length ? filtered.map((skill) => <article className="native-skill-row" key={skill.id}
            aria-describedby={preview?.skill.id === skill.id ? previewId : undefined}
            onMouseEnter={(event) => showPreview(skill, event.currentTarget)} onMouseLeave={hidePreview}
            onFocus={(event) => showPreview(skill, event.currentTarget)} onBlur={(event) => {
              if (event.currentTarget.matches(':hover') || previewRef.current?.matches(':hover')) return;
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget) && !previewRef.current?.contains(event.relatedTarget)) hidePreview();
            }}>
            <div><strong>{skill.title}</strong><span className="skill-scope">{skill.scope === "personal" ? "Personal" : "Project"}</span><p>{skill.description}</p><code title={skill.path}>{skill.path}</code></div>
            <div className="prompt-library-row-actions">
              <button aria-label={`Edit skill ${skill.name}`} className="secondary compact-button" disabled={busy} onClick={() => edit(skill)} type="button">Edit</button>
              <button aria-label={`Delete skill ${skill.name}`} className="secondary compact-button" disabled={busy || !canDelete}
                title={canDelete ? "Delete this skill directory" : "Restart the Workbench gateway to enable Skill deletion"} onClick={() => void reviewDeletion(skill)} type="button">Del</button></div>
          </article>) : <p className="prompt-library-hint">{query.trim() ? "No matching skills." : "No native skills found. Add one to make it available to this CLI."}</p>}
        </div>
        <footer className="prompt-library-hint">Saves standard SKILL.md files in native loading directories. The CLI discovers skills and chooses relevant ones from their descriptions. {task.backendId === "claude" ? "If a new skill is missing, run /reload-skills." : "If autocomplete is stale, open /skills → Enable/Disable Skills, then close the menu with Esc to reload. No skill needs toggling."}
          {catalog?.skipped ? <span>{catalog.skipped} linked or unsupported entries are managed outside this editor.</span> : null}</footer>
      </>}
    </div>, document.body) : null}
    {open && !draft && !deleting && preview ? <LibraryContentPreview anchor={preview.anchor} id={previewId} layout={position} panelRef={previewRef}
      label={`Skill preview: ${preview.skill.title}`} heading="Full skill" content={preview.skill.content}
      onEnter={keepPreview} onLeave={hidePreview} onDismiss={() => setPreview(undefined)} /> : null}
    {deleting ? <LibraryDeleteDialog kind="skill" title={deleting.title} busy={busy} ready={Boolean(deletion) && !checkingDeletion} error={error}
      onCancel={cancelDeletion} onDelete={() => void remove()}>
      <p>{task.backendId === "codex" ? "Codex CLI" : "Claude Code"} · {deleting.scope === "personal" ? "Personal" : "Project"} · {deleting.name}</p>
      <strong>Location</strong><code>{deletion?.directory ?? deleting.path.replace(/[\\/]SKILL\.md$/, "")}</code>
      <p>Delete this entire directory, including SKILL.md and all supporting files? This cannot be undone.</p>
      {deleting.scope === "project" ? <p>Files tracked by Git will appear as deletions in the working tree.</p> : null}
      <p aria-live="polite">{checkingDeletion ? "Checking the skill directory…" : deletion ? `${deletion.files} files · ${deletion.directories} subfolders` : "Directory verification did not complete. Cancel and try again."}</p>
    </LibraryDeleteDialog> : null}
  </>;
}
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
