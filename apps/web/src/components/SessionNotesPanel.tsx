import type { Task } from "@agent-workbench/protocol";
import { Pencil, Save, X } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { NoteUpdated } from "../SessionTimestamp";
import { RichMessage } from "./RichMessage";

export interface SessionNotesPanelProps {
  onSave: (notes: string) => Promise<Task>;
  task?: Task;
}

export function SessionNotesPanel({ onSave, task }: SessionNotesPanelProps): React.JSX.Element {
  const [draft, setDraft] = useState(task?.notes ?? "");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const taskId = task?.id;
  const taskNotes = task?.notes ?? "";
  useEffect(() => {
    void taskId;
    setDraft(taskNotes);
    setEditing(false);
    setError(undefined);
  }, [taskId, taskNotes]);

  async function saveNotes(): Promise<void> {
    if (!task || saving) {
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const updated = await onSave(draft);
      setDraft(updated.notes ?? "");
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="session-notes-panel">
      <header>
        <div>
          <div className="note-heading">
            <h3>Session Notes</h3>
            <NoteUpdated value={task?.notesUpdatedAt} />
          </div>
          <p>Keep discussion notes, plans, and follow-up context with this session.</p>
        </div>
        <div className="session-notes-actions">
          {editing ? (
            <>
              <button
                className="secondary compact-button"
                disabled={saving}
                onClick={() => {
                  setDraft(task?.notes ?? "");
                  setEditing(false);
                  setError(undefined);
                }}
                type="button"
              >
                <X aria-hidden="true" size={14} />
                <span>Cancel</span>
              </button>
              <button
                className="compact-button"
                disabled={!task || saving}
                onClick={() => void saveNotes()}
                type="button"
              >
                <Save aria-hidden="true" size={14} />
                <span>{saving ? "Saving" : "Save"}</span>
              </button>
            </>
          ) : (
            <button
              className="secondary compact-button"
              disabled={!task}
              onClick={() => setEditing(true)}
              type="button"
            >
              <Pencil aria-hidden="true" size={14} />
              <span>Edit</span>
            </button>
          )}
        </div>
      </header>
      {error ? (
        <div className="changes-feedback error" role="alert">
          {error}
        </div>
      ) : null}
      {editing ? (
        <textarea
          aria-label="Session notes"
          className="session-notes-editor"
          onChange={(event) => setDraft(event.currentTarget.value)}
          placeholder="Discussion notes, plans, questions, or things to remember for next time."
          value={draft}
        />
      ) : (
        <div className={`session-notes-view ${draft.trim() ? "" : "empty-notes"}`}>
          {draft.trim() ? (
            <RichMessage className="session-notes-markdown" text={draft} />
          ) : (
            "No notes yet."
          )}
        </div>
      )}
    </section>
  );
}
