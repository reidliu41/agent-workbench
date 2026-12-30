import { Button, IconButton, Textarea } from "@madronis/react";
import type React from "react";
import type { TerminalClipboardState } from "./terminalClipboard";

export function TerminalClipboardNotice({
  state,
  onCopy,
  onDismiss,
}: {
  state?: TerminalClipboardState;
  onCopy: () => void;
  onDismiss: () => void;
}): React.JSX.Element | null {
  if (!state || state.status === "copied") return null;
  const needsCopy = state.status === "pending" || state.status === "blocked";
  return (
    <section aria-label="Terminal clipboard" className="terminal-copy-notice">
      <div className="terminal-copy-notice-actions">
        <span role="status">
          {state.status === "copying"
            ? "Copying…"
            : state.status === "blocked"
              ? "Browser copy was blocked. Click Copy to retry."
              : "Text is ready to copy."}
        </span>
        {needsCopy ? (
          <Button
            className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
            onClick={onCopy}
            size="sm"
            variant="secondary"
          >
            Copy
          </Button>
        ) : null}
        <IconButton
          aria-label="Dismiss clipboard notice"
          className="secondary compact-button size-[30px] min-h-[30px] p-0 text-xs"
          onClick={onDismiss}
          size="sm"
          variant="secondary"
        >
          ×
        </IconButton>
      </div>
      {state.status === "blocked" ? (
        <>
          <small>Or select the text below and use your browser’s Copy command.</small>
          <Textarea
            aria-label="Text to copy"
            className="mt-2 min-h-[88px] text-xs"
            onFocus={(event) => event.currentTarget.select()}
            readOnly
            value={state.text}
          />
        </>
      ) : null}
    </section>
  );
}
