import React, { useEffect, useState } from "react";
import type { NativeCliSession, SessionGraphState } from "@agent-workbench/protocol";
import { GraphDialog } from "./GraphDialog";
import type { SessionOrganization } from "./useSessionOrganization";

export function TagEditor({ organization, session, onClose }: { organization: SessionOrganization; session?: NativeCliSession; onClose: () => void }): React.JSX.Element {
  const { graph, loaded, error, mutate, holdRefresh } = organization;
  const [selected, setSelected] = useState<string[]>(() => session ? graph.sessionTags[session.id] ?? [] : []);
  const [initialized, setInitialized] = useState(loaded);
  const [name, setName] = useState(""), [color, setColor] = useState("#9dbd84");
  const [editing, setEditing] = useState<{ id: string; name: string; color: string }>();
  const [deleting, setDeleting] = useState<string>();
  const [working, setWorking] = useState(false);
  const busy = organization.busy || working;
  useEffect(() => holdRefresh(), [holdRefresh]);
  useEffect(() => {
    if (loaded && !initialized) { setSelected(session ? graph.sessionTags[session.id] ?? [] : []); setInitialized(true); }
  }, [loaded, initialized, session?.id, graph.sessionTags]);
  useEffect(() => { if (loaded) setSelected((current) => current.filter((id) => graph.tags.some((tag) => tag.id === id))); }, [loaded, graph.tags]);

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    setWorking(true);
    try { await action(); } finally { setWorking(false); }
  }

  async function createTag(current: SessionGraphState, reuseExisting = false): Promise<{ graph: SessionGraphState; tagId: string } | undefined> {
    const existing = reuseExisting && session ? current.tags.find((tag) => tag.name.normalize("NFKC").toLocaleLowerCase() === name.trim().normalize("NFKC").toLocaleLowerCase()) : undefined;
    const result = existing ? current : await mutate({ type: "tag.create", name, color });
    if (!result) return;
    const added = existing ?? result.tags.find((tag) => !current.tags.some((previous) => previous.id === tag.id));
    if (!added) return;
    if (session) setSelected((ids) => [...new Set([...ids, added.id])]);
    setName("");
    return { graph: result, tagId: added.id };
  }

  async function save(): Promise<void> {
    let current = graph;
    let tagIds = selected;
    // The primary action must also save text still being edited in this dialog.
    if (editing) {
      const result = await mutate({ type: "tag.update", tagId: editing.id, name: editing.name, color: editing.color });
      if (!result) return;
      current = result; setEditing(undefined);
    }
    if (name.trim()) {
      const result = await createTag(current, true);
      if (!result) return;
      tagIds = [...new Set([...tagIds, result.tagId])];
    }
    if (session && !await mutate({ type: "tags.assign", sessionIds: [session.id], tagIds })) return;
    onClose();
  }

  return <GraphDialog title={session ? `Tags · ${session.displayName}` : "Manage tags"} busy={busy} onClose={onClose}>
    <div className="tag-editor-body">
      <p className="graph-muted">{session ? "Choose existing tags or enter a new one, then Save tags to apply them to this session." : "Tags categorize sessions independently of their Stack and Board status."}</p>
      {session ? <section aria-label="Selected tags" className="tag-editor-selected">
        <small>{selected.length ? `${selected.length} selected` : "No tags selected"}</small>
        <div>{graph.tags.filter((tag) => selected.includes(tag.id)).map((tag) => <button aria-label={`Remove tag ${tag.name}`} className="secondary compact-button" disabled={busy} key={tag.id} onClick={() => setSelected((ids) => ids.filter((id) => id !== tag.id))} type="button"><span className="tag-color-dot" style={{ backgroundColor: tag.color }} />{tag.name}<span aria-hidden="true">×</span></button>)}</div>
      </section> : null}
      <div aria-label="Tags" className="tag-editor-list">
        {graph.tags.map((tag) => <div className="tag-editor-entry" key={tag.id}>
          <label>{session ? <input checked={selected.includes(tag.id)} disabled={busy} onChange={(event) => setSelected((current) => event.target.checked ? [...new Set([...current, tag.id])] : current.filter((id) => id !== tag.id))} type="checkbox" /> : null}<span className="tag-color-dot" style={{ backgroundColor: tag.color }} /><span>{tag.name}</span></label>
          <button aria-label={`Edit tag ${tag.name}`} className="secondary compact-button" disabled={busy} onClick={() => { setEditing({ ...tag }); setDeleting(undefined); organization.clearError(); }} type="button">Edit</button>
          {editing?.id === tag.id ? <div className="tag-inline-editor">
            <small className="graph-muted">Name and color changes apply wherever this tag is used.</small>
            <input aria-label="Tag name" disabled={busy} maxLength={40} onChange={(event) => setEditing({ ...editing, name: event.target.value })} value={editing.name} />
            <input aria-label="Tag color" disabled={busy} onChange={(event) => setEditing({ ...editing, color: event.target.value })} type="color" value={editing.color} />
            <button className="secondary compact-button" disabled={busy || !editing.name.trim()} onClick={() => { void run(async () => { if (await mutate({ type: "tag.update", tagId: editing.id, name: editing.name, color: editing.color })) setEditing(undefined); }); }} type="button">Save</button>
            <button className="danger compact-button" disabled={busy} onClick={() => setDeleting(tag.id)} type="button">Delete</button>
            <button aria-label="Cancel tag edit" className="secondary compact-button" disabled={busy} onClick={() => { setEditing(undefined); setDeleting(undefined); }} type="button">×</button>
          </div> : null}
          {deleting === tag.id ? <div className="tag-delete-confirm"><span>Delete “{tag.name}” from every session?</span><button className="secondary compact-button" disabled={busy} onClick={() => setDeleting(undefined)} type="button">Keep</button><button className="danger compact-button" disabled={busy} onClick={() => {
            void run(async () => {
              if (await mutate({ type: "tag.delete", tagId: tag.id })) { setSelected((current) => current.filter((id) => id !== tag.id)); setEditing(undefined); setDeleting(undefined); }
            });
          }} type="button">Delete tag</button></div> : null}
        </div>)}
        {!graph.tags.length ? <p className="graph-muted">{loaded ? "No tags yet. Create your first tag below." : "Loading tags…"}</p> : null}
      </div>
      <form className="tag-create-form" onSubmit={(event) => { event.preventDefault(); void run(async () => { await createTag(graph); }); }}>
        <label>New tag<input autoComplete="off" disabled={!loaded || busy} maxLength={40} onChange={(event) => setName(event.target.value)} placeholder="e.g. gRPC or Message queue" required value={name} /></label>
        <input aria-label="New tag color" disabled={!loaded || busy} onChange={(event) => setColor(event.target.value)} type="color" value={color} />
        <button className="secondary compact-button" disabled={!loaded || busy || !name.trim()} type="submit">+ Create tag</button>
      </form>
      {error ? <p className="graph-error" role="alert">{error}</p> : null}
      {!loaded && error ? <button className="secondary compact-button" onClick={() => void organization.refresh()} type="button">Retry</button> : null}
      <footer>
        {session ? <small className="graph-muted">Save applies your selection and any new tag.</small> : null}
        <button className="secondary compact-button" disabled={busy} onClick={onClose} type="button">Cancel</button>
        <button className="compact-button" disabled={!loaded || busy || Boolean(editing && !editing.name.trim())} onClick={() => { void run(save); }} type="button">{working ? "Saving…" : session ? "Save tags" : "Done"}</button>
      </footer>
    </div>
  </GraphDialog>;
}
