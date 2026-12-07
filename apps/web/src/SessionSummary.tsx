import React, { useEffect, useState } from "react";
import type { Task } from "@agent-workbench/protocol";

const summaryHint = "Write a brief summary of this session here (about 100–200 characters).";
const summaryExpandedKey = "agent-workbench.session-summary-expanded";

export function SessionSummary({ task, onSave }: { task: Task; onSave: (summary: string) => Promise<Task> }): React.JSX.Element {
  const [expanded, setExpanded] = useState(() => {
    try { return window.localStorage.getItem(summaryExpandedKey) === "true"; } catch { return false; }
  });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  // Existing longer notes remain editable without silently truncating them.
  const limit = Math.max(200, (task.notes ?? "").length);

  useEffect(() => {
    try { window.localStorage.setItem(summaryExpandedKey, String(expanded)); } catch { /* Keep the control usable without browser storage. */ }
  }, [expanded]);

  useEffect(() => {
    setDraft(task.notes ?? "");
    setEditing(false);
    setError(undefined);
  }, [task.id, task.notes]);

  function cancel(): void {
    setDraft(task.notes ?? "");
    setEditing(false);
    setError(undefined);
  }

  async function save(): Promise<void> {
    if (saving) return;
    setSaving(true);
    setError(undefined);
    try {
      const updated = await onSave(draft.trim());
      setDraft(updated.notes ?? "");
      setEditing(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setSaving(false); }
  }

  return (
    <section aria-label="Session summary" className={`session-summary ${expanded ? "expanded" : "collapsed"} ${editing ? "editing" : ""}`}>
      <header>
        <button aria-controls={`session-summary-body-${task.id}`} aria-expanded={expanded} className="session-summary-toggle" disabled={saving}
          onClick={() => setExpanded((current) => !current)} type="button"><span aria-hidden="true">{expanded ? "▾" : "▸"}</span>Session summary</button>
        {expanded ? editing ? <div className="session-summary-actions">
          <small aria-live="polite">{draft.length}/{limit}</small>
          <button className="secondary" disabled={saving} onClick={cancel} type="button">Cancel</button>
          <button disabled={saving} onClick={() => void save()} type="button">{saving ? "Saving…" : "Save"}</button>
        </div> : <button aria-label="Edit session summary" className="secondary" onClick={() => setEditing(true)} type="button">Edit</button> : null}
      </header>
      <div hidden={!expanded} id={`session-summary-body-${task.id}`}>
      {editing ? <textarea aria-label="Session summary text" autoFocus className="session-summary-editor" disabled={saving} maxLength={limit}
        onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing && !saving) { event.preventDefault(); cancel(); }
        }} placeholder={summaryHint} value={draft} />
        : <p className={`session-summary-text ${task.notes?.trim() ? "" : "placeholder"}`}>{task.notes?.trim() || summaryHint}</p>}
      {error ? <p className="session-summary-error" role="alert">{error}</p> : null}
      </div>
    </section>
  );
}
