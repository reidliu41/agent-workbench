import type { NativeCliSession, SessionGraphState } from "@agent-workbench/protocol";
import { X } from "@madronis/icons";
import { Alert, Button, IconButton, Input } from "@madronis/react";
import type React from "react";
import { useEffect, useId, useState } from "react";
import { GraphDialog } from "./GraphDialog";
import type { SessionOrganization } from "./useSessionOrganization";

export function TagEditor({
  organization,
  session,
  onClose,
}: {
  organization: SessionOrganization;
  session?: NativeCliSession;
  onClose: () => void;
}): React.JSX.Element {
  const newTagInputId = useId();
  const { graph, loaded, error, mutate, holdRefresh } = organization;
  const sessionId = session?.id;
  const [selected, setSelected] = useState<string[]>(() =>
    sessionId ? (graph.sessionTags[sessionId] ?? []) : [],
  );
  const [initialized, setInitialized] = useState(loaded);
  const [name, setName] = useState("");
  const [color, setColor] = useState("#8b5cf6");
  const [editing, setEditing] = useState<{ id: string; name: string; color: string }>();
  const [deleting, setDeleting] = useState<string>();
  const [working, setWorking] = useState(false);
  const busy = organization.busy || working;

  useEffect(() => holdRefresh(), [holdRefresh]);
  useEffect(() => {
    if (loaded && !initialized) {
      setSelected(sessionId ? (graph.sessionTags[sessionId] ?? []) : []);
      setInitialized(true);
    }
  }, [loaded, initialized, sessionId, graph.sessionTags]);
  useEffect(() => {
    if (loaded) {
      setSelected((current) => current.filter((id) => graph.tags.some((tag) => tag.id === id)));
    }
  }, [loaded, graph.tags]);

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    setWorking(true);
    try {
      await action();
    } finally {
      setWorking(false);
    }
  }

  async function createTag(
    current: SessionGraphState,
    reuseExisting = false,
  ): Promise<{ graph: SessionGraphState; tagId: string } | undefined> {
    const existing =
      reuseExisting && session
        ? current.tags.find(
            (tag) =>
              tag.name.normalize("NFKC").toLocaleLowerCase() ===
              name.trim().normalize("NFKC").toLocaleLowerCase(),
          )
        : undefined;
    const result = existing ? current : await mutate({ type: "tag.create", name, color });
    if (!result) return;
    const added =
      existing ??
      result.tags.find((tag) => !current.tags.some((previous) => previous.id === tag.id));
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
      const result = await mutate({
        type: "tag.update",
        tagId: editing.id,
        name: editing.name,
        color: editing.color,
      });
      if (!result) return;
      current = result;
      setEditing(undefined);
    }
    if (name.trim()) {
      const result = await createTag(current, true);
      if (!result) return;
      tagIds = [...new Set([...tagIds, result.tagId])];
    }
    if (session && !(await mutate({ type: "tags.assign", sessionIds: [session.id], tagIds }))) {
      return;
    }
    onClose();
  }

  return (
    <GraphDialog
      busy={busy}
      onClose={onClose}
      title={session ? `Tags · ${session.displayName}` : "Manage tags"}
    >
      <div className="tag-editor-body">
        <p className="graph-muted">
          {session
            ? "Choose existing tags or enter a new one, then Save tags to apply them to this session."
            : "Tags categorize sessions independently of their Stack and Board status."}
        </p>
        {session ? (
          <section aria-label="Selected tags" className="tag-editor-selected">
            <small>{selected.length ? `${selected.length} selected` : "No tags selected"}</small>
            <div>
              {graph.tags
                .filter((tag) => selected.includes(tag.id))
                .map((tag) => (
                  <Button
                    aria-label={`Remove tag ${tag.name}`}
                    className="secondary compact-button h-auto min-h-[30px] gap-1.5 px-[9px] py-1 text-xs"
                    disabled={busy}
                    key={tag.id}
                    onClick={() => setSelected((ids) => ids.filter((id) => id !== tag.id))}
                    size="sm"
                    variant="secondary"
                  >
                    <span className="tag-color-dot" style={{ backgroundColor: tag.color }} />
                    {tag.name}
                    <X aria-hidden="true" size={12} />
                  </Button>
                ))}
            </div>
          </section>
        ) : null}
        <section aria-label="Tags" className="tag-editor-list">
          {graph.tags.map((tag) => (
            <div className="tag-editor-entry" key={tag.id}>
              {session ? (
                <label>
                  <input
                    checked={selected.includes(tag.id)}
                    disabled={busy}
                    onChange={(event) =>
                      setSelected((current) =>
                        event.target.checked
                          ? [...new Set([...current, tag.id])]
                          : current.filter((id) => id !== tag.id),
                      )
                    }
                    type="checkbox"
                  />
                  <span className="tag-color-dot" style={{ backgroundColor: tag.color }} />
                  <span>{tag.name}</span>
                </label>
              ) : (
                <div className="flex min-w-0 flex-1 items-center gap-2 break-words">
                  <span className="tag-color-dot" style={{ backgroundColor: tag.color }} />
                  <span>{tag.name}</span>
                </div>
              )}
              <Button
                aria-label={`Edit tag ${tag.name}`}
                className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                disabled={busy}
                onClick={() => {
                  setEditing({ ...tag });
                  setDeleting(undefined);
                  organization.clearError();
                }}
                size="sm"
                variant="secondary"
              >
                Edit
              </Button>
              {editing?.id === tag.id ? (
                <div className="tag-inline-editor">
                  <small className="graph-muted">
                    Name and color changes apply wherever this tag is used.
                  </small>
                  <Input
                    aria-label="Tag name"
                    className="min-h-0 border-0 p-0"
                    disabled={busy}
                    maxLength={40}
                    onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                    size="sm"
                    value={editing.name}
                    wrapperClassName="min-w-[100px] flex-1"
                  />
                  <input
                    aria-label="Tag color"
                    className="w-11 shrink-0"
                    disabled={busy}
                    onChange={(event) => setEditing({ ...editing, color: event.target.value })}
                    type="color"
                    value={editing.color}
                  />
                  <Button
                    className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                    disabled={busy || !editing.name.trim()}
                    onClick={() => {
                      void run(async () => {
                        if (
                          await mutate({
                            type: "tag.update",
                            tagId: editing.id,
                            name: editing.name,
                            color: editing.color,
                          })
                        ) {
                          setEditing(undefined);
                        }
                      });
                    }}
                    size="sm"
                    variant="secondary"
                  >
                    Save
                  </Button>
                  <Button
                    className="danger compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                    disabled={busy}
                    onClick={() => setDeleting(tag.id)}
                    size="sm"
                    variant="danger"
                  >
                    Delete
                  </Button>
                  <IconButton
                    aria-label="Cancel tag edit"
                    className="secondary compact-button size-[30px] min-h-[30px] p-0"
                    disabled={busy}
                    onClick={() => {
                      setEditing(undefined);
                      setDeleting(undefined);
                    }}
                    size="sm"
                    variant="secondary"
                  >
                    <X aria-hidden="true" size={14} />
                  </IconButton>
                </div>
              ) : null}
              {deleting === tag.id ? (
                <div className="tag-delete-confirm">
                  <span>Delete “{tag.name}” from every session?</span>
                  <Button
                    className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                    disabled={busy}
                    onClick={() => setDeleting(undefined)}
                    size="sm"
                    variant="secondary"
                  >
                    Keep
                  </Button>
                  <Button
                    className="danger compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                    disabled={busy}
                    onClick={() => {
                      void run(async () => {
                        if (await mutate({ type: "tag.delete", tagId: tag.id })) {
                          setSelected((current) => current.filter((id) => id !== tag.id));
                          setEditing(undefined);
                          setDeleting(undefined);
                        }
                      });
                    }}
                    size="sm"
                    variant="danger"
                  >
                    Delete tag
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
          {!graph.tags.length ? (
            <p className="graph-muted">
              {loaded ? "No tags yet. Create your first tag below." : "Loading tags…"}
            </p>
          ) : null}
        </section>
        <form
          className="tag-create-form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              await createTag(graph);
            });
          }}
        >
          <label htmlFor={newTagInputId}>
            New tag
            <Input
              autoComplete="off"
              className="min-h-0 border-0 p-0"
              disabled={!loaded || busy}
              id={newTagInputId}
              maxLength={40}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. gRPC or Message queue"
              required
              size="sm"
              value={name}
            />
          </label>
          <input
            aria-label="New tag color"
            className="w-11 shrink-0"
            disabled={!loaded || busy}
            onChange={(event) => setColor(event.target.value)}
            type="color"
            value={color}
          />
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
            disabled={!loaded || busy || !name.trim()}
            size="sm"
            type="submit"
            variant="secondary"
          >
            + Create tag
          </Button>
        </form>
        {error ? (
          <Alert className="graph-error px-3 py-2 text-xs" description={error} tone="danger" />
        ) : null}
        {!loaded && error ? (
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
            onClick={() => void organization.refresh()}
            size="sm"
            variant="secondary"
          >
            Retry
          </Button>
        ) : null}
        <footer>
          {session ? (
            <small className="graph-muted">Save applies your selection and any new tag.</small>
          ) : null}
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
            disabled={busy}
            onClick={onClose}
            size="sm"
            variant="secondary"
          >
            Cancel
          </Button>
          <Button
            className="compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
            disabled={!loaded || busy || Boolean(editing && !editing.name.trim())}
            onClick={() => {
              void run(save);
            }}
            size="sm"
            variant="primary"
          >
            {working ? "Saving…" : session ? "Save tags" : "Done"}
          </Button>
        </footer>
      </div>
    </GraphDialog>
  );
}
