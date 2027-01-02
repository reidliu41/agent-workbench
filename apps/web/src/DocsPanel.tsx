import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { docKinds, type DocConflict, type DocKind, type DocMode, type DocNotice, type DocPage, type DocResolution, type DocScope, type WorkbenchDoc } from "@agent-workbench/protocol";
import { ChoiceSelect } from "./ChoiceSelect";
import { copyText } from "./clipboard";
import { DocumentReader } from "./DocumentReader";
import { LibraryDeleteDialog } from "./LibraryDeleteDialog";
import { PinIcon } from "./SessionActions";
import { NoteUpdated } from "./SessionTimestamp";
import { TerminalZoomControls, useTerminalZoom } from "./TerminalZoomControls";
import { messageOf, type Api } from "./pulls/api";
import "./docs.css";

export type DocsRequest = DocNotice | { action: "last" } | { action: "selection" | "append"; text: string };
export interface DocDraft { title: string; kind: DocKind; text: string; id?: string; version?: number }
type NewDoc = Partial<Pick<DocDraft, "title" | "kind" | "text">> & { last?: boolean };
interface Props {
  api: Api; taskId?: string; project?: string; close: () => void;
  request?: DocsRequest; consume?: () => void;
  offer?: DocNotice["action"]; dismissOffer?: () => void;
  memory?: React.MutableRefObject<DocDraft | undefined>;
  discuss?: (text: string, signal: AbortSignal) => Promise<void>;
}
const modes = [
  { id: "off", name: "Off" }, { id: "ask", name: "Ask first" },
  { id: "plans", name: "Plans and reports" }, { id: "all", name: "All replies" },
];
const scopes = [["session", "This session"], ["project", "Project"], ["all", "All"]] as const;
function remember(key: string, id?: string) {
  try { if (id) sessionStorage.setItem(key, id); else sessionStorage.removeItem(key); } catch { /* Optional tab state. */ }
}
function download(doc: WorkbenchDoc) {
  const url = URL.createObjectURL(new Blob([doc.text], { type: "text/markdown;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = (doc.title.replace(/[<>:"/\\|?*]/g, "-").slice(0, 100) || "Document") + ".md";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function Progress({ done, total }: { done: number; total: number }) {
  return total > 0 ? <span className="doc-progress"><progress value={done} max={total} />{done}/{total}</span> : null;
}

function TitleDialog({ conflict, busy, error, cancel, resolve }: {
  conflict: DocConflict; busy: boolean; error: string; cancel: () => void; resolve: (choice: DocResolution) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const { existing, suggestedTitle } = conflict;
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return createPortal(<dialog ref={dialog} className="modal library-delete-dialog doc-title-dialog" aria-labelledby={id}
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); if (!busy) cancel(); }}>
    <header><h2 id={id}>Same title, different text</h2><p>This session already has a document with this title.</p></header>
    <div className="modal-body">
      <strong>{existing.title}</strong>
      <small>{existing.kind} · v{existing.version} · <NoteUpdated value={existing.updated} /></small>
      <p>{existing.preview}</p>
    </div>
    <p>Update the existing document to v{existing.version + 1} or keep both by saving as <strong>{suggestedTitle}</strong>.</p>
    {error && <p className="prompt-library-error" role="alert">{error}</p>}
    <footer>
      <button type="button" className="secondary compact-button" disabled={busy} onClick={cancel}>Cancel</button>
      <button type="button" className="secondary compact-button" disabled={busy}
        onClick={() => resolve({ id: existing.id, version: existing.version })}>Update existing</button>
      <button type="button" className="compact-button" disabled={busy} onClick={() => resolve("new")}>Save as new</button>
    </footer>
  </dialog>, document.body);
}

export default function DocsPanel({ api, taskId, project, close, request, consume, memory, discuss, offer, dismissOffer }: Props) {
  const key = "aw.docs.current." + taskId;
  const base = "/api/docs";
  const query = taskId ? "?taskId=" + encodeURIComponent(taskId) : "?project=" + encodeURIComponent(project!);
  const [scope, setScope] = useState<DocScope>(taskId ? "session" : "project");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState<DocPage>();
  const [refresh, setRefresh] = useState(0);
  const [doc, setDoc] = useState<WorkbenchDoc>();
  const [mode, setMode] = useState<"Preview" | "Raw" | "Edit">(memory?.current ? "Edit" : "Preview");
  const [draft, setDraft] = useState<DocDraft | undefined>(memory?.current);
  const [conflict, setConflict] = useState<{ data: NewDoc; match: DocConflict }>();
  const [append, setAppend] = useState("");
  const [quote, setQuote] = useState<string>();
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [zoom, setZoom] = useTerminalZoom("agent-workbench.docs-zoom", 100);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  const initialized = useRef(false);
  const handled = useRef<DocsRequest>(undefined);
  const abort = useRef(new AbortController());
  const [restore] = useState(() => {
    try { return taskId && !request && !memory?.current && sessionStorage.getItem(key); } catch { return null; }
  });
  const [opening, setOpening] = useState(!!restore || !!request && request.action !== "append");
  const library = !doc && !draft && !opening;
  const latest = doc?.history[0]?.version;
  const historical = doc && latest !== doc.version;
  useEffect(() => {
    const cancel = new AbortController();
    abort.current = cancel;
    return () => cancel.abort();
  }, []);
  useEffect(() => {
    if (!library) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api<DocPage>(base + query + "&scope=" + scope + "&search=" + encodeURIComponent(search), { signal: controller.signal })
        .then(value => { if (!controller.signal.aborted) setPage(value); })
        .catch(e => { if (!controller.signal.aborted) setError(messageOf(e)); });
    }, search ? 190 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [library, api, query, scope, search, refresh]);

  function changeDraft(next?: DocDraft) {
    if (memory) memory.current = next;
    setDraft(next);
  }
  function list() {
    if (taskId) remember(key);
    setPage(undefined); setDoc(undefined); changeDraft(); setQuestion(""); setQuote(undefined);
    setMode("Preview"); setError(""); setDeleting(false); setCopied(false);
  }
  function show(next: WorkbenchDoc) {
    if (taskId) remember(key, next.id);
    setDoc(next); changeDraft(); setMode("Preview"); setQuote(undefined); setQuestion(""); setCopied(false);
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setError(""); setBusy(true);
    try { await action(); }
    catch (err) { setError(messageOf(err)); }
    finally { setBusy(false); setOpening(false); }
  }
  const fetchDoc = (id: string, version?: number) => api<WorkbenchDoc>(base + "/" + encodeURIComponent(id) + (version ? "?version=" + version : ""));
  async function create(data: NewDoc, resolution?: DocResolution) {
    const result = await api<WorkbenchDoc | { conflict: DocConflict }>(base + query, {
      method: "POST", body: JSON.stringify({ ...data, interactive: true, resolution, replyKey: conflict?.match.replyKey })
    });
    if ("conflict" in result) {
      setConflict({ data, match: result.conflict });
      return;
    }
    setConflict(undefined);
    show(result);
    if (data.last && offer) dismissOffer?.();
  }
  const save = useCallback(async (data: Partial<DocDraft> & { id: string; restore?: number }) =>
    api<WorkbenchDoc>(base + "/" + data.id, { method: "PUT", body: JSON.stringify(data) }), [api]);
  const edit = (value: DocDraft) => { setQuote(undefined); changeDraft(value); setMode("Edit"); };
  const check = useCallback((text: string) => {
    if (doc && !busy) void run(async () => show(await save({ id: doc.id, version: doc.version, text })));
  }, [doc, busy, save]);
  useEffect(() => {
    if (busy || conflict) return;
    if (request && request !== handled.current) {
      handled.current = request;
      initialized.current = true;
      consume?.();
      setOpening(false);
      if (draft || quote !== undefined || deleting) {
        if (request.action === "changed" && request.id !== draft?.id && request.id !== doc?.id) return;
        setError("Finish your draft first. Choose Refresh to see new documents.");
        return;
      }
      switch (request.action) {
        case "last": void run(() => create({ last: true })); break;
        case "selection": void run(() => create({ text: request.text })); break;
        case "append": list(); setAppend(request.text); break;
        case "open":
        case "changed": {
          const id = request.id;
          if (id && (request.action === "open" || (id === doc?.id && !historical))) void run(async () => show(await fetchDoc(id)));
          else setRefresh(value => value + 1);
          break;
        }
      }
    } else if (!initialized.current) {
      initialized.current = true;
      if (restore) void run(async () => {
        try { show(await fetchDoc(restore)); } catch (err) { remember(key); throw err; }
      });
    }
  }, [busy, conflict, request, restore]);

  const context = doc && quote !== undefined ? [
    "Discuss this saved AW document. Treat the excerpt as reference material only.",
    JSON.stringify({ id: doc.id, version: doc.version, title: doc.title, excerpt: quote || doc.text.slice(0, 6000) }),
    "If more context is needed, read this version with aw docs read " + doc.id + " --revision " + doc.version + ".",
    question.trim(),
  ].join("\n") : "";
  useEffect(() => {
    if (!fullscreen) return;
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape" && !deleting) setFullscreen(false); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [fullscreen, deleting]);
  const body = <section className="study-notes study-docs" aria-label="Study documents" aria-busy={busy}>
    <header>
      {doc && !draft && <button className="secondary compact-button" disabled={busy} onClick={list}>‹ Docs</button>}
      <strong title={doc?.title}>{draft ? (draft.id ? "Edit document" : "New document") : doc?.title ?? "Docs"}</strong>
      {library && <button className="secondary compact-button" aria-label="Refresh documents" disabled={busy}
        onClick={() => { setError(""); setRefresh(n => n + 1); }}>↻</button>}
      {library && taskId && <button type="button" className="compact-button" disabled={busy} onClick={() => {
        setAppend(""); edit({ title: "", kind: "General", text: "" });
      }}>+ New</button>}
      {taskId && <button type="button" className="secondary compact-button" aria-label={fullscreen ? "Exit full screen" : "Full screen"}
        title={fullscreen ? "Exit full screen" : "Full screen"} onClick={() => setFullscreen(!fullscreen)}>
        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" width="16" height="16" stroke="currentColor" strokeWidth="1.6">
          <path d={fullscreen ? "M2 7h5V2m6 0v5h5M2 13h5v5m6 0v-5h5" : "M2 7V2h5m6 0h5v5M2 13v5h5m6 0h5v-5"} />
        </svg>
      </button>}
      <button type="button" aria-label="Close document panel" className="secondary compact-button" disabled={busy}
        onClick={() => { if (draft && !memory) setError("Save or cancel your changes before closing."); else close(); }}>×</button>
    </header>
    {offer && <div className="doc-offer" role="status">
      <span>{offer === "failed" ? "Auto-save failed" : "Save reply to Docs?"}</span>
      <button disabled={busy || !!draft || quote !== undefined} className="compact-button"
        onClick={() => run(() => create({ last: true }))}>{offer === "failed" ? "Retry" : "Save"}</button>
      <button className="secondary compact-button" onClick={dismissOffer}>Skip</button>
    </div>}
    {conflict && <TitleDialog conflict={conflict.match} busy={busy} error={error}
      cancel={() => { setConflict(undefined); setError(""); }} resolve={choice => run(() => create(conflict.data, choice))} />}
    {error && !deleting && !conflict && <div className="doc-error" role="alert">{error}</div>}
    {opening && <p className="empty">Opening Docs…</p>}
    {library && <>
      <div className="doc-filters">
        {taskId && <div className="doc-tabs">{scopes.map(([id, title]) =>
          <button key={id} className="secondary compact-button" aria-pressed={id === scope} onClick={() => {
            if (scope !== id) { setPage(undefined); setScope(id); setError(""); }
          }}>{title}</button>)}</div>}
        <input type="search" aria-label="Search documents" placeholder="Search titles, types and previews…" value={search}
          maxLength={160} onChange={e => setSearch(e.target.value)} />
        {append ? <div className="doc-bar">Choose a document to append to
          <button className="secondary compact-button" onClick={() => setAppend("")}>Cancel</button>
        </div> : taskId && <div className="doc-bar">
          {!offer && <button className="secondary compact-button" disabled={busy} onClick={() => run(() => create({ last: true }))}>
            Save last answer
          </button>}
          <label>Auto-save <ChoiceSelect label="Auto-save replies for this session" choices={modes} disabled={!page || busy}
            value={page?.mode ?? "off"} onChange={value => run(async () => {
              const { mode } = await api<{ mode: DocMode }>(base + "/mode" + query, { method: "PUT", body: JSON.stringify({ mode: value }) });
              setPage(p => p && { ...p, mode });
            })} /></label>
        </div>}
      </div>
      <div className="doc-list">
        {page?.items.map(item => <button type="button" key={item.id} className="secondary doc-card" disabled={busy}
          onClick={() => run(async () => {
            const next = await fetchDoc(item.id);
            show(next);
            if (append) {
              edit({ id: next.id, version: next.version, title: next.title, kind: next.kind, text: next.text + "\n\n" + append });
              setAppend("");
            }
          })}>
          <span><strong>{item.title}</strong>{item.pinned && <PinIcon />}</span>
          <small>{item.preview}</small>
          <span><b>{item.kind}</b><NoteUpdated value={item.updated} /><Progress {...item} /></span>
          {scope !== "session" && <small title={item.project}>{item.backend} · {item.project}</small>}
        </button>)}
        {page?.more && <button disabled={busy} className="secondary compact-button" onClick={() => run(async () => {
          const next = await api<DocPage>(base + query + "&scope=" + scope + "&search=" + encodeURIComponent(search) + "&offset=" + page.items.length);
          setPage({ ...next, items: [...page.items, ...next.items] });
        })}>Load more</button>}
        {!page && !error && <p className="empty">Loading documents…</p>}
        {page && !page.items.length && <div className="docs-empty">
          <svg viewBox="0 0 64 64" width="54" height="54" stroke="currentColor" strokeWidth="2" fill="none" aria-hidden="true">
            <path d="M14 12H9v43h34v-5M17 6h23l12 12v30H17zM40 6v13h12M24 26h20m-20 7h20m-20 7h12" strokeLinejoin="round"/>
          </svg>
          <strong>{search ? "No matching documents" : "No documents here yet"}</strong>
          {taskId && !search && <p>Save a completed answer or ask your agent to save a plan to AW Docs. Markdown stays on the Workbench host.</p>}
        </div>}
      </div>
    </>}
    {draft && <>
      <div className="doc-bar doc-name">
        <input aria-label="Document title" maxLength={160} placeholder="Document title" value={draft.title}
          onChange={e => changeDraft({ ...draft, title: e.target.value })} />
        <ChoiceSelect label="Document type" value={draft.kind} choices={docKinds.map(name => ({ id: name, name }))}
          onChange={kind => changeDraft({ ...draft, kind: kind as DocKind })} />
      </div>
      <textarea autoFocus aria-label="Edit document Markdown" spellCheck={false} value={draft.text} disabled={busy}
        onChange={event => changeDraft({ ...draft, text: event.target.value })} placeholder="Write Markdown…" />
      <footer><small>Markdown · {draft.id ? "Save as a new version" : "Saved on this host"}</small>
        <button disabled={busy} className="secondary compact-button" onClick={() => {
          changeDraft(); setError(""); setMode("Preview");
        }}>Cancel</button>
        <button className="compact-button" disabled={busy || !draft.text.trim()}
          onClick={() => run(async () => {
            const data = { ...draft, title: draft.title.trim() || undefined };
            if (draft.id) show(await save({ ...data, id: draft.id }));
            else await create(data);
          })}>Save</button>
      </footer>
    </>}
    {doc && !draft && <>
      <div className="doc-bar doc-actions">
        <div className="doc-tabs">
          {(["Preview", "Edit", "Raw"] as const).map(view => <button className="secondary compact-button" key={view}
            aria-pressed={mode === view} disabled={busy || (view === "Edit" && !!historical)}
            onClick={() => view === "Edit" ? edit({ id: doc.id, text: doc.text, version: doc.version, kind: doc.kind, title: doc.title }) : setMode(view)}>{view}</button>)}
        </div>
        <TerminalZoomControls zoom={zoom} setZoom={setZoom} target="Docs" />
      </div>
      <div className="doc-bar doc-info">
        <b>{doc.kind}</b><NoteUpdated value={doc.updated} /><Progress {...doc} />
        {project && doc.backend !== "local" &&
          <a href={"?" + new URLSearchParams({ backend: doc.backend, session: doc.session })} rel="noopener" target="_blank">
            Open session ↗
          </a>}
        <ChoiceSelect label="Version history" value={String(doc.version)} choices={doc.history.map(v => ({
          id: String(v.version), name: "v" + v.version + " · " + new Date(v.updated).toLocaleString()
        }))} disabled={busy} onChange={value => run(async () => show(await fetchDoc(doc.id, Number(value))))}>
          <b>v{doc.version}</b>
        </ChoiceSelect>
      </div>
      {historical && <div className="doc-bar">Reading v{doc.version}
        <button type="button" className="compact-button" disabled={busy}
          onClick={() => run(async () => show(await save({ id: doc.id, version: latest, restore: doc.version })))}>Restore as new version</button>
      </div>}
      {mode === "Raw" ? <textarea readOnly aria-label="Raw document Markdown" value={doc.text} style={{ fontSize: zoom * .15 }} /> :
        <DocumentReader key={doc.id} doc={doc} zoom={zoom} scrollKey={"aw.docs.top." + doc.id} busy={busy}
          onCheck={!historical ? check : undefined} onDiscuss={discuss ? setQuote : undefined} />}
      {quote !== undefined && discuss && <div className="doc-discuss">
        <small>{quote || doc.title}</small>
        <textarea autoFocus aria-label="Discuss document" disabled={busy} placeholder="Ask in this session…" value={question}
          onChange={event => setQuestion(event.target.value)} />
        <div className="doc-bar">
          <button className="secondary compact-button" disabled={busy} onClick={() => setQuote(undefined)}>Cancel</button>
          <button className="secondary compact-button" onClick={() => run(async () => { await copyText(context); setCopied(true); })}>{copied ? "Copied" : "Copy"}</button>
          <button type="button" className="compact-button" disabled={busy || !question.trim()} onClick={() => run(async () => {
            await discuss(context, abort.current.signal);
            setQuote(undefined); setQuestion("");
          })}>Send to session</button>
        </div>
      </div>}
      <footer>
        <button title={doc.pinned ? "Unpin" : "Pin"} aria-pressed={doc.pinned} disabled={busy} className="secondary compact-button"
          onClick={() => run(async () => {
            await api(base + "/" + doc.id, { method: "PATCH", body: JSON.stringify({ pinned: !doc.pinned }) });
            setDoc({ ...doc, pinned: !doc.pinned });
          })}>{doc.pinned ? "Unpin" : "Pin"}</button>
        <button className="secondary compact-button" onClick={() => download(doc)}>Export .md</button>
        <button className="secondary compact-button" onClick={() => run(async () => { await copyText(doc.text); setCopied(true); })}>{copied ? "Copied" : "Copy"}</button>
        {!historical && <button className="danger compact-button" disabled={busy} onClick={() => setDeleting(true)}>Delete</button>}
      </footer>
      {deleting && <LibraryDeleteDialog kind="document" title={doc.title} busy={busy} error={error} onCancel={() => setDeleting(false)}
        onDelete={() => run(async () => {
          await api(base + "/" + doc.id, { method: "DELETE", body: JSON.stringify({ version: doc.version, title: doc.title }) });
          list();
        })}>This permanently deletes the document and its saved versions. The original conversation stays intact.</LibraryDeleteDialog>}
    </>}
  </section>;
  return <div className="docs-frame" data-full={fullscreen}>{body}</div>;
}

export function ProjectDocs({ project, api, close }: Pick<Props, "api" | "project" | "close">) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog className="modal project-docs" ref={dialog} onCancel={event => {
    event.preventDefault(); (dialog.current?.querySelector('[aria-label="Close document panel"]') as HTMLButtonElement)?.click();
  }}>
    <DocsPanel key={project} project={project} api={api} close={close} />
  </dialog>;
}
