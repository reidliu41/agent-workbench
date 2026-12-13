import type { Task } from "@agent-workbench/protocol";
import { ChevronDown, ChevronRight } from "@madronis/icons";
import { Alert, Badge, Button, Textarea } from "@madronis/react";
import type React from "react";
import { useEffect, useRef, useState } from "react";

const summaryHint = "Write a brief summary of this session here (about 100–200 characters).";
const summaryExpandedKey = "agent-workbench.session-summary-expanded";

export function SessionSummary({
  task,
  onSave,
}: {
  task: Task;
  onSave: (summary: string) => Promise<Task>;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(() => {
    try {
      return window.localStorage.getItem(summaryExpandedKey) === "true";
    } catch {
      return false;
    }
  });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const syncedTaskRef = useRef(task.id);
  // Existing longer notes remain editable without silently truncating them.
  const limit = Math.max(200, (task.notes ?? "").length);

  useEffect(() => {
    try {
      window.localStorage.setItem(summaryExpandedKey, String(expanded));
    } catch {
      /* Keep the control usable without browser storage. */
    }
  }, [expanded]);

  useEffect(() => {
    syncedTaskRef.current = task.id;
    setDraft(task.notes ?? "");
    setEditing(false);
    setError(undefined);
  }, [task.id, task.notes]);

  useEffect(() => {
    if (editing) {
      editorRef.current?.focus();
    }
  }, [editing]);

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
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-label="Session summary"
      className={`session-summary ${expanded ? "expanded" : "collapsed"} ${editing ? "editing" : ""}`}
    >
      <header>
        <Button
          aria-controls={`session-summary-body-${task.id}`}
          aria-expanded={expanded}
          className="session-summary-toggle h-auto min-h-0 gap-1.5 border-0 bg-transparent p-0 font-semibold text-inherit hover:bg-transparent"
          disabled={saving}
          onClick={() => setExpanded((current) => !current)}
          size="sm"
          variant="ghost"
        >
          {expanded ? (
            <ChevronDown aria-hidden="true" size={14} />
          ) : (
            <ChevronRight aria-hidden="true" size={14} />
          )}
          Session summary
        </Button>
        {expanded ? (
          editing ? (
            <div className="session-summary-actions">
              <Badge aria-live="polite" className="px-1.5 py-0 text-[11px]" tone="neutral">
                {draft.length}/{limit}
              </Badge>
              <Button
                className="secondary h-auto min-h-[28px] px-2.5 py-1 text-xs"
                disabled={saving}
                onClick={cancel}
                size="sm"
                variant="secondary"
              >
                Cancel
              </Button>
              <Button
                className="h-auto min-h-[28px] px-2.5 py-1 text-xs"
                disabled={saving}
                onClick={() => void save()}
                size="sm"
                variant="primary"
              >
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          ) : (
            <Button
              aria-label="Edit session summary"
              className="secondary h-auto min-h-[28px] px-2.5 py-1 text-xs"
              onClick={() => setEditing(true)}
              size="sm"
              variant="secondary"
            >
              Edit
            </Button>
          )
        ) : null}
      </header>
      <div hidden={!expanded} id={`session-summary-body-${task.id}`}>
        {editing ? (
          <Textarea
            aria-label="Session summary text"
            className="session-summary-editor"
            disabled={saving}
            maxLength={limit}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing && !saving) {
                event.preventDefault();
                cancel();
              }
            }}
            placeholder={summaryHint}
            ref={editorRef}
            value={draft}
          />
        ) : (
          <p className={`session-summary-text ${task.notes?.trim() ? "" : "placeholder"}`}>
            {task.notes?.trim() || summaryHint}
          </p>
        )}
        {error ? (
          <Alert
            className="session-summary-error mt-2 px-3 py-2 text-xs"
            description={error}
            tone="danger"
          />
        ) : null}
      </div>
    </section>
  );
}
