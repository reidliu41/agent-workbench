import type { NativeCliSession, Task } from "@agent-workbench/protocol";
import { X } from "@madronis/icons";
import { Button, IconButton } from "@madronis/react";
import type React from "react";
import { useRef, useState } from "react";
import { PaneIcon } from "./SessionActions";
import "./sessionPanes.css";

const dragType = "application/x-aw-session-pane";

const sessionKey = (session: Pick<NativeCliSession, "backendId" | "id">) =>
  `${session.backendId}:${session.id}`;

// Sidebar rows use this to offer dragging a session into the split workspace.
// The payload is just a marker; only this tab can resolve the dragged session.
export function usePaneDrag(
  enabled: boolean,
  ids: string[],
  open: (session: NativeCliSession) => void,
) {
  const source = useRef<NativeCliSession | undefined>(undefined);
  const [over, setOver] = useState<NativeCliSession>();
  const end = () => {
    source.current = undefined;
    setOver(undefined);
  };
  const start = (event: React.DragEvent, session: NativeCliSession) => {
    if (!enabled || (event.target as Element).closest("[data-session-action]")) {
      event.preventDefault();
      return;
    }
    source.current = session;
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(dragType, "split");
  };
  const accepts = (event: React.DragEvent) =>
    enabled && source.current && event.dataTransfer.types.includes(dragType);
  const target: React.HTMLAttributes<HTMLDivElement> = {
    onDragOver(event) {
      if (!accepts(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      if (over !== source.current) setOver(source.current);
    },
    onDragLeave(event) {
      if (
        !(event.relatedTarget instanceof Node) ||
        !event.currentTarget.contains(event.relatedTarget)
      )
        setOver(undefined);
    },
    onDrop(event) {
      const session = source.current;
      if (!session || !accepts(event)) return;
      event.preventDefault();
      end();
      open(session);
    },
  };
  const existing = over && ids.includes(sessionKey(over));
  const preview = enabled && over && (
    <div className="session-drop-preview" aria-hidden="true">
      <div style={{ width: existing ? "100%" : `${100 / (ids.length + 1)}%` }}>
        <strong>
          <PaneIcon />
          {existing ? "Show open session" : "Open to the right"}
        </strong>
        <span>{over.displayName}</span>
      </div>
    </div>
  );
  return { start, end, target, preview };
}

export function SessionPane({
  task,
  active,
  split,
  onFocus,
  onClose,
  children,
}: {
  task: Task;
  active: boolean;
  split: boolean;
  onFocus: () => void;
  onClose?: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section
      aria-label={`Session pane: ${task.title}`}
      className="session-pane"
      data-active={active}
      data-agent={task.backendId}
      data-profile={task.agentSessionProfile ?? ""}
      data-session-id={task.agentSessionId ?? task.id}
      onFocusCapture={() => {
        if (split && !active) onFocus();
      }}
      onPointerDownCapture={(event) => {
        if (split && !active && !(event.target as Element).closest(".pane-close")) onFocus();
      }}
    >
      {split ? (
        <header className="session-pane-heading">
          <Button
            className="pane-title"
            onClick={onFocus}
            size="sm"
            title={`${task.title}\n${task.worktreePath ?? ""}`}
            variant="ghost"
          >
            <strong>{task.title}</strong>
            <small>{task.backendId === "hermes" ? "Mad Hermes" : task.backendId}</small>
          </Button>
          {onClose ? (
            <IconButton
              aria-label={`Close pane: ${task.title}`}
              className="pane-close"
              onClick={onClose}
              size="sm"
              title="Close pane. Keep the session running."
              variant="ghost"
            >
              <X aria-hidden="true" size={14} />
            </IconButton>
          ) : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}
