import React from "react";
import type { TerminalClipboardState } from "./terminalClipboard";

export function TerminalClipboardNotice({ state, onCopy, onDismiss }: {
  state?: TerminalClipboardState;
  onCopy: () => void;
  onDismiss: () => void;
}): React.JSX.Element | null {
  if (!state || state.status === "copied") return null;
  const needsCopy = state.status === "pending" || state.status === "blocked";
  return <div aria-label="Terminal clipboard" className="terminal-copy-notice">
    <div className="terminal-copy-notice-actions">
      <span role="status">{state.status === "copying" ? "Copying…"
        : state.status === "blocked" ? "Browser copy was blocked. Click Copy to retry." : "Text is ready to copy."}</span>
      {needsCopy ? <button className="secondary compact-button" onClick={onCopy} type="button">Copy</button> : null}
      <button aria-label="Dismiss clipboard notice" className="secondary compact-button" onClick={onDismiss} type="button">×</button>
    </div>
    {state.status === "blocked" ? <>
      <small>Or select the text below and use your browser’s Copy command.</small>
      <textarea aria-label="Text to copy" readOnly onFocus={(event) => event.currentTarget.select()} value={state.text} />
    </> : null}
  </div>;
}
