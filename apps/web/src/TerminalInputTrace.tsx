import { Button, Textarea } from "@madronis/react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { copyText } from "./clipboard";
import { terminalInputTraceEnabled } from "./terminalInputDiagnostics";

export function TerminalInputTrace({
  read,
}: {
  read: () => string | undefined;
}): React.JSX.Element | null {
  const [report, setReport] = useState<string>();
  const [copied, setCopied] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!report) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setReport(undefined);
      triggerRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [report]);

  if (!terminalInputTraceEnabled()) return null;
  return (
    <>
      <Button
        className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
        onClick={() => {
          setReport(read());
          setCopied(false);
        }}
        ref={triggerRef}
        size="sm"
        variant="secondary"
      >
        Input trace
      </Button>
      {report ? (
        <div aria-label="Input event trace" className="terminal-input-trace" role="dialog">
          <strong>Input event trace</strong>
          <p>
            Event types, lengths and focus state only. No text, audio, URLs or session IDs. Kept in
            this tab until closed.
          </p>
          <Textarea
            aria-label="Input trace report"
            className="text-xs font-mono"
            readOnly
            rows={6}
            value={report}
          />
          <div>
            <Button
              className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
              onClick={() => {
                void copyText(report).then(
                  () => setCopied(true),
                  () => setCopied(false),
                );
              }}
              size="sm"
              variant="secondary"
            >
              {copied ? "Copied" : "Copy trace"}
            </Button>
            <Button
              className="secondary compact-button h-auto min-h-[30px] px-2.5 py-1 text-xs"
              onClick={() => {
                setReport(undefined);
                triggerRef.current?.focus();
              }}
              size="sm"
              variant="secondary"
            >
              Close
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
