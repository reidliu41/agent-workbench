import type { NativeCliSession, SessionGraphState, SessionStack } from "@agent-workbench/protocol";
import { stackUsesStepOrder } from "@agent-workbench/protocol";
import { X } from "@madronis/icons";
import { Alert, Badge, Button, Card, IconButton, Input } from "@madronis/react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type React from "react";
import { useId, useState } from "react";
import { GraphDialog } from "./GraphDialog";

export interface StackEditorIntent {
  stackId?: string;
  sessionId?: string;
  chooseStack?: boolean;
}

export function StackEditor({
  graph,
  sessions,
  intent,
  busy,
  error,
  onSave,
  onDelete,
  onClose,
}: {
  graph: SessionGraphState;
  sessions: NativeCliSession[];
  intent: StackEditorIntent;
  busy: boolean;
  error?: string;
  onSave: (stackId: string | undefined, name: string, ids: string[]) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const nameInputId = useId();
  const initial = graph.stacks.find((stack) => stack.id === intent.stackId);
  const [stackId, setStackId] = useState(initial?.id ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [ids, setIds] = useState(() => [
    ...(initial?.sessionIds ?? []),
    ...(intent.sessionId && !initial?.sessionIds.includes(intent.sessionId)
      ? [intent.sessionId]
      : []),
  ]);
  const [query, setQuery] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [dragging, setDragging] = useState<string>();
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const current = graph.stacks.find((stack) => stack.id === stackId);
  const search = query.trim().toLocaleLowerCase();
  const matches = sessions.filter((session) =>
    `${session.displayName}\n${session.cwd}\n${session.id}`.toLocaleLowerCase().includes(search),
  );
  const moved = graph.stacks
    .filter((stack) => stack.id !== stackId)
    .flatMap((stack) => stack.sessionIds)
    .filter((id) => ids.includes(id));

  function choose(id: string): void {
    const stack = graph.stacks.find((item) => item.id === id);
    setStackId(id);
    setName(stack?.name ?? "");
    setIds([
      ...(stack?.sessionIds ?? []),
      ...(intent.sessionId && !stack?.sessionIds.includes(intent.sessionId)
        ? [intent.sessionId]
        : []),
    ]);
    setDeleting(false);
  }

  function reorder(id: string, before?: string): void {
    if (id === before) return;
    setIds((currentIds) => {
      const next = currentIds.filter((item) => item !== id);
      const at = before ? next.indexOf(before) : next.length;
      next.splice(at < 0 ? next.length : at, 0, id);
      return next;
    });
  }

  if (deleting && current) {
    return (
      <DeleteStackDialog
        busy={busy}
        error={error}
        onClose={() => setDeleting(false)}
        onDelete={() => onDelete(current.id)}
        stack={current}
      />
    );
  }

  return (
    <GraphDialog
      busy={busy}
      onClose={onClose}
      title={intent.chooseStack ? "Add to Stack" : stackId ? "Edit Stack" : "New Stack"}
    >
      <form
        className="stack-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave(stackId || undefined, name, ids);
        }}
      >
        {intent.chooseStack ? (
          <label>
            Stack
            <select
              aria-label="Destination Stack"
              disabled={busy}
              onChange={(event) => choose(event.target.value)}
              value={stackId}
            >
              <option value="">+ New Stack</option>
              {graph.stacks.map((stack) => (
                <option key={stack.id} value={stack.id}>
                  {stack.name} · {stack.sessionIds.length} steps
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label htmlFor={nameInputId}>
          Name
          <Input
            autoComplete="off"
            className="min-h-0 border-0 p-0"
            disabled={busy}
            id={nameInputId}
            maxLength={100}
            name="stack-name"
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Model registry refactor"
            required
            size="sm"
            value={name}
          />
        </label>
        <div className="stack-step-heading">
          <strong>Step order</strong>
          <small>{ids.length} sessions · drag or use arrows</small>
        </div>
        <ol
          aria-label="Stack step order"
          className="stack-step-list"
          onDragOver={(event) => {
            if (dragging) event.preventDefault();
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (dragging) reorder(dragging);
            setDragging(undefined);
          }}
        >
          {ids.map((id, index) => (
            <li
              className={dragging === id ? "dragging" : ""}
              draggable={!busy}
              key={id}
              onDragEnd={() => setDragging(undefined)}
              onDragOver={(event) => {
                if (dragging) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              }}
              onDragStart={(event) => {
                setDragging(id);
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", id);
              }}
              onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (dragging) reorder(dragging, id);
                setDragging(undefined);
              }}
            >
              <Badge
                className="stack-step-number min-w-[24px] justify-center rounded-[var(--ux-radius-sm)] border-0 px-1 py-0.5 text-[11px]"
                tone="accent"
              >
                {String(index + 1).padStart(2, "0")}
              </Badge>
              <span className="stack-step-name" title={byId.get(id)?.cwd ?? id}>
                {byId.get(id)?.displayName ?? `Unavailable session · ${id.slice(0, 8)}`}
              </span>
              <IconButton
                aria-label={`Move step ${index + 1} up`}
                className="secondary compact-button size-[28px] min-h-[28px] p-0"
                disabled={busy || index === 0}
                onClick={() => reorder(id, ids[index - 1])}
                size="sm"
                variant="secondary"
              >
                <ArrowUp aria-hidden="true" size={13} />
              </IconButton>
              <IconButton
                aria-label={`Move step ${index + 1} down`}
                className="secondary compact-button size-[28px] min-h-[28px] p-0"
                disabled={busy || index === ids.length - 1}
                onClick={() => reorder(id, ids[index + 2])}
                size="sm"
                variant="secondary"
              >
                <ArrowDown aria-hidden="true" size={13} />
              </IconButton>
              <IconButton
                aria-label={`Remove step ${index + 1}`}
                className="secondary compact-button size-[28px] min-h-[28px] p-0"
                disabled={busy}
                onClick={() => setIds((currentIds) => currentIds.filter((item) => item !== id))}
                size="sm"
                variant="secondary"
              >
                <X aria-hidden="true" size={13} />
              </IconButton>
            </li>
          ))}
          {!ids.length ? (
            <li className="graph-muted">Select sessions below to add steps.</li>
          ) : null}
        </ol>
        <p className="graph-muted">
          {!current || stackUsesStepOrder(graph, current)
            ? "Steps are linked in this order. Reordering updates the chain; dependencies can also be edited in Graph."
            : "Numbering follows this order. Your custom dependencies are kept."}
        </p>
        <Input
          aria-label="Search sessions for Stack"
          className="min-h-0 border-0 p-0"
          disabled={busy}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search sessions, folders, or IDs…"
          size="sm"
          type="search"
          value={query}
        />
        <section aria-label="Available sessions for Stack" className="stack-session-picker">
          {matches.map((session) => {
            const owner = graph.stacks.find((stack) => stack.sessionIds.includes(session.id));
            return (
              <label
                className="stack-session-choice"
                data-stack-session={session.id}
                key={session.id}
              >
                <input
                  checked={ids.includes(session.id)}
                  disabled={busy}
                  onChange={(event) =>
                    setIds((currentIds) =>
                      event.target.checked
                        ? [...currentIds, session.id]
                        : currentIds.filter((id) => id !== session.id),
                    )
                  }
                  type="checkbox"
                />
                <span>
                  <strong>{session.displayName}</strong>
                  <small title={session.cwd}>{session.cwd}</small>
                  {owner && owner.id !== stackId ? (
                    <Badge className="stack-membership px-1.5 py-0 text-[10px]" tone="accent">
                      In {owner.name}
                    </Badge>
                  ) : null}
                </span>
              </label>
            );
          })}
          {!matches.length ? <p className="graph-muted">No matching sessions.</p> : null}
        </section>
        {moved.length ? (
          <p className="graph-muted">
            {moved.length} selected {moved.length === 1 ? "session will" : "sessions will"} move
            here from another Stack.
          </p>
        ) : null}
        {error ? (
          <Alert className="graph-error px-3 py-2 text-xs" description={error} tone="danger" />
        ) : null}
        <footer>
          {stackId ? (
            <Button
              className="danger compact-button mr-auto h-auto min-h-[30px] px-[9px] py-1 text-xs"
              disabled={busy}
              onClick={() => setDeleting(true)}
              size="sm"
              variant="danger"
            >
              Delete Stack
            </Button>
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
            disabled={busy || !name.trim()}
            size="sm"
            type="submit"
            variant="primary"
          >
            {busy ? "Saving…" : "Save Stack"}
          </Button>
        </footer>
      </form>
    </GraphDialog>
  );
}

export function DeleteStackDialog({
  stack,
  busy,
  error,
  onClose,
  onDelete,
}: {
  stack: SessionStack;
  busy: boolean;
  error?: string;
  onClose: () => void;
  onDelete: () => Promise<void>;
}): React.JSX.Element {
  return (
    <GraphDialog busy={busy} onClose={onClose} title="Delete Stack">
      <Card className="stack-delete-confirm" surface="surface">
        <p>
          Delete <strong>“{stack.name}”</strong> and its dependency links and saved layout?
        </p>
        <p>
          Its {stack.sessionIds.length} {stack.sessionIds.length === 1 ? "session" : "sessions"},
          conversation history, tags and Board positions are kept.
        </p>
        {error ? (
          <Alert className="graph-error px-3 py-2 text-xs" description={error} tone="danger" />
        ) : null}
        <Button
          className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
          disabled={busy}
          onClick={onClose}
          size="sm"
          variant="secondary"
        >
          Keep Stack
        </Button>
        <Button
          className="danger compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
          disabled={busy}
          onClick={() => void onDelete()}
          size="sm"
          variant="danger"
        >
          {busy ? "Deleting…" : "Delete Stack"}
        </Button>
      </Card>
    </GraphDialog>
  );
}
