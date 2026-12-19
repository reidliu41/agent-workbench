import React, { useEffect, useState } from "react";
import { parseLesson, type Request, type Lesson } from "./lesson";

export default function LessonWait({ request, token, taskId, enabled, finish }: {
  request: Request; token: string; taskId: string; enabled: boolean; finish: (lesson?: Lesson) => void;
}) {
  const [attempt, retry] = useState(0);
  const [error, report] = useState("");
  const [text, setText] = useState("");
  const [manualImport, edit] = useState(false);
  const manual = manualImport || !enabled;

  useEffect(() => {
    if (!enabled || manual) return;
    const controller = new AbortController();
    let timer: number, version = "", failures = 0;
    const until = Date.now() + 5 * 60_000;
    async function poll() {
      if (controller.signal.aborted) return;
      if (Date.now() > until || failures >= 3) {
        report("Reply not available yet. Check the CLI or paste its JSON here.");
        edit(true);
        return;
      }
      if (!document.hidden) {
        try {
          const response = await fetch(`/api/sessions/${encodeURIComponent(taskId)}/learn/${request.id}?version=${encodeURIComponent(version)}`, {
            headers: { Authorization: "Bearer " + token }, signal: controller.signal, cache: "no-store"
          });
          if (!response.ok) throw new Error();
          const reply = await response.json();
          if (controller.signal.aborted) return;
          version = reply.version ?? "";
          failures = 0;
          if (reply.text) {
            try { finish(parseLesson(reply.text, request)); }
            catch {
              report("The reply needs a correction. Review the JSON before importing.");
              setText(reply.text);
              edit(true);
            }
            return;
          }
        } catch { failures++; }
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, Date.now() > until - 270_000 ? 4000 : 1600);
    }
    void poll();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [token, taskId, request, enabled, manual, attempt]);

  return <div className="learn-wait">
    <strong>{manual ? "Import the CLI reply" : "Waiting for this session…"}</strong>
    <small>{!enabled ? "Automatic replies need the updated gateway. " : ""}Closing Learn never stops the CLI. Reopen it to check for the same reply.</small>
    {error && <p role="status">{error}</p>}
    {manual && <textarea aria-label="Lesson JSON" value={text} maxLength={65536} rows={5} onChange={e => { edit(true); setText(e.target.value); }}/>}
    <div className="learn-bar">
      {manual && <button disabled={!text.trim()} onClick={() => {
        try { finish(parseLesson(text, request)); }
        catch { report("Invalid lesson. Use the exact request id, valid JSON and matching arrow endpoints."); }
      }}>Import</button>}
      {manual && enabled && <button className="secondary" onClick={() => { report(""); edit(false); retry(attempt + 1); }}>Check again</button>}
      {!manual && <button className="secondary" onClick={() => edit(true)}>Paste reply</button>}
      <button className="secondary" onClick={() => finish()}>Stop waiting</button>
    </div>
    <details><summary>View request</summary><textarea aria-label="Sent request" rows={6} readOnly value={request.prompt} onFocus={e => e.currentTarget.select()}/></details>
  </div>;
}
