import React from "react";
import type { Task } from "@agent-workbench/protocol";
import { useTerminalSession } from "./useTerminalSession";
import { TerminalClipboardNotice } from "./TerminalClipboardNotice";
import { useTerminalLinkPreview } from "./TerminalLinkPopover";
import { TerminalZoomControls, useTerminalZoom } from "./TerminalZoomControls";
import { mobile } from "./mobile";
import { MobileTerminalKeys } from "./MobileControls";

const shellZoomKey = "agent-workbench.shell-zoom";

export function ProjectShellPanel({ task, token }: { task?: Task; token: string }): React.JSX.Element {
  return task ? <ProjectShellSession task={task} token={token} /> : <p className="empty">Select a session to open a shell.</p>;
}

function ProjectShellSession({ task, token }: { task: Task; token: string }): React.JSX.Element {
  const [zoom, setZoom] = useTerminalZoom(mobile ? shellZoomKey + ".mobile" : shellZoomKey, 100);
  const zoomControls = <TerminalZoomControls zoom={zoom} setZoom={setZoom} shell />;
  const { linkHandler, linkPreview } = useTerminalLinkPreview(task.id);
  const { containerRef, connectionRef, status, cwd, error, isAtBottom, clipboardState } = useTerminalSession({ task, token, channel: "shell", fontSize: 13 * zoom / 100, linkHandler });
  return (
    <div className="native-project-shell">
      <header className="native-project-shell-heading">
        <h3>Shell{mobile && zoomControls}</h3>
        <small title={cwd}>{cwd}</small>
        <div className="native-shell-controls">
          <span className={`terminal-status ${status}`}>{status}</span>
          <button className="secondary compact-button" onClick={() => connectionRef.current?.reconnect()} type="button">{status === "exited" ? "Start" : "Reconnect"}</button>
          <button className="secondary compact-button" onClick={() => connectionRef.current?.clear()} type="button">Clear</button>
          <button className="danger compact-button" disabled={status !== "running"} onClick={() => connectionRef.current?.stop()} type="button">Stop</button>
        </div>
      </header>
      {error ? <div className="error" role="alert">{error}</div> : null}
      <div aria-label="Project shell terminal" className="native-project-shell-terminal">
        <div className="native-terminal-surface" ref={containerRef} />
        {linkPreview}
        {!mobile && <div className="shell-terminal-actions">{zoomControls}</div>}
        <TerminalClipboardNotice state={clipboardState} onCopy={() => connectionRef.current?.copyClipboard()} onDismiss={() => connectionRef.current?.dismissClipboard()} />
        {!isAtBottom ? <button aria-label="Back to bottom" className="native-terminal-scroll-bottom" onClick={() => connectionRef.current?.scrollToBottom()} type="button">↓ Back to bottom <kbd>Esc</kbd></button> : null}
      </div>
      {mobile && <MobileTerminalKeys disabled={status !== "running"} send={key => connectionRef.current?.sendKey(key)} />}
    </div>
  );
}

export default ProjectShellPanel;
