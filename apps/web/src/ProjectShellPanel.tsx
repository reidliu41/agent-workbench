import type { Task } from "@agent-workbench/protocol";
import { Alert, Badge, Button } from "@madronis/react";
import type React from "react";
import { TerminalClipboardNotice } from "./TerminalClipboardNotice";
import { useTerminalLinkPreview } from "./TerminalLinkPopover";
import { TerminalZoomControls, useTerminalZoom } from "./TerminalZoomControls";
import { useTerminalSession } from "./useTerminalSession";

const shellZoomKey = "agent-workbench.shell-zoom";

function terminalStatusTone(status: string): "ok" | "warning" | "danger" | "neutral" {
  if (status === "running" || status === "connected") return "ok";
  if (status === "connecting" || status === "reconnecting") return "warning";
  if (status === "error" || status === "exited" || status === "detached") return "danger";
  return "neutral";
}

export function ProjectShellPanel({
  task,
  token,
}: {
  task?: Task;
  token: string;
}): React.JSX.Element {
  return task ? (
    <ProjectShellSession task={task} token={token} />
  ) : (
    <p className="empty">Select a session to open a shell.</p>
  );
}

function ProjectShellSession({ task, token }: { task: Task; token: string }): React.JSX.Element {
  const [zoom, setZoom] = useTerminalZoom(shellZoomKey, 100);
  const { linkHandler, linkPreview } = useTerminalLinkPreview(task.id);
  const { containerRef, connectionRef, status, cwd, error, isAtBottom, clipboardState } =
    useTerminalSession({
      task,
      token,
      channel: "shell",
      fontSize: (13 * zoom) / 100,
      linkHandler,
    });
  return (
    <div className="native-project-shell">
      <header className="native-project-shell-heading">
        <h3>Shell</h3>
        <small title={cwd}>{cwd}</small>
        <div className="native-shell-controls">
          <Badge
            className={`terminal-status ${status} px-2 py-[3px] text-[11px] font-semibold`}
            tone={terminalStatusTone(status)}
          >
            {status}
          </Badge>
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
            onClick={() => connectionRef.current?.reconnect()}
            size="sm"
            variant="secondary"
          >
            {status === "exited" ? "Start" : "Reconnect"}
          </Button>
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
            onClick={() => connectionRef.current?.clear()}
            size="sm"
            variant="secondary"
          >
            Clear
          </Button>
          <Button
            className="danger compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
            disabled={status !== "running"}
            onClick={() => connectionRef.current?.stop()}
            size="sm"
            variant="danger"
          >
            Stop
          </Button>
        </div>
      </header>
      {error ? (
        <Alert className="mx-3 my-2 py-2.5 text-[13px]" description={error} tone="danger" />
      ) : null}
      <section aria-label="Project shell terminal" className="native-project-shell-terminal">
        <div className="native-terminal-surface" ref={containerRef} />
        {linkPreview}
        <div className="shell-terminal-actions">
          <TerminalZoomControls setZoom={setZoom} shell zoom={zoom} />
        </div>
        <TerminalClipboardNotice
          onCopy={() => connectionRef.current?.copyClipboard()}
          onDismiss={() => connectionRef.current?.dismissClipboard()}
          state={clipboardState}
        />
        {!isAtBottom ? (
          <Button
            aria-label="Back to bottom"
            className="native-terminal-scroll-bottom h-auto px-2.5 py-[5px] text-xs"
            onClick={() => connectionRef.current?.scrollToBottom()}
            size="sm"
            variant="secondary"
          >
            ↓ Back to bottom <kbd>Esc</kbd>
          </Button>
        ) : null}
      </section>
    </div>
  );
}

export default ProjectShellPanel;
