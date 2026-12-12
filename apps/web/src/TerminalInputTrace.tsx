import React, { useState } from "react";
import { copyText } from "./clipboard";
import { terminalInputTraceEnabled } from "./terminalInputDiagnostics";

export function TerminalInputTrace({ read }: { read: () => string | undefined }): React.JSX.Element | null {
  const [report, setReport] = useState<string>();
  const [copied, setCopied] = useState(false);
  if (!terminalInputTraceEnabled()) return null;
  return <>
    <button className="secondary compact-button" type="button" onClick={() => { setReport(read()); setCopied(false); }}>Input trace</button>
    {report ? <div className="terminal-input-trace" role="dialog" aria-label="Input event trace">
      <strong>Input event trace</strong>
      <p>Event types, lengths and focus state only. No text, audio, URLs or session IDs. Kept in this tab until closed.</p>
      <textarea aria-label="Input trace report" readOnly rows={6} value={report} />
      <div>
        <button className="secondary compact-button" type="button" onClick={() => { void copyText(report).then(() => setCopied(true), () => setCopied(false)); }}>{copied ? "Copied" : "Copy trace"}</button>
        <button className="secondary compact-button" type="button" onClick={() => setReport(undefined)}>Close</button>
      </div>
    </div> : null}
  </>;
}
