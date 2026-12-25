import type { Task } from "@agent-workbench/protocol";
import { X } from "@madronis/icons";
import { Button, IconButton } from "@madronis/react";
import type React from "react";
import "./sessionPanes.css";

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
