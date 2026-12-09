import React, { useEffect, useRef, useState } from "react";
import { DEFAULT_HANDOFF_INSTRUCTIONS, HANDOFF_SECTIONS, formatHandoff, supportsSessionHandoffs, type HandoffFields, type HandoffSummary, type SessionHandoff } from "@agent-workbench/protocol";
import { GraphDialog } from "./GraphDialog";

export function HandoffCenter({ backendId, token }: { backendId: string; token: string }): React.JSX.Element | null {
  const [records, setRecords] = useState<HandoffSummary[]>([]);
  const [active, setActive] = useState<SessionHandoff>();
  const [fields, setFields] = useState<HandoffFields>();
  const [visible, setVisible] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [conflict, setConflict] = useState(false);
  const [instructionsEditing, setInstructionsEditing] = useState(false), [instructionDraft, setInstructionDraft] = useState("");
  const [notice, setNotice] = useState<string>();
  const submitting = useRef(false);
  const seen = useRef(new Set<string>()), generation = useRef(0);
  const current = useRef(active); current.current = active;
  function show(record: SessionHandoff): void {
    seen.current.add(record.id); current.current = record; setActive(record); setFields(record.status === "draft" ? { ...record.fields, instructions: record.fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS } : { ...record.fields }); setInstructionsEditing(false); setInstructionDraft(record.fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS); setNotice(undefined); setError(undefined); setConflict(false); setVisible(true);
  }
  function close(): void { setVisible(false); current.current = undefined; setActive(undefined); setConflict(false); setInstructionsEditing(false); setNotice(undefined); }
  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`, init);
    if (!response.ok) { const body = await response.json() as { message?: string }; throw Object.assign(new Error(body.message ?? "Could not update handoff."), { statusCode: response.status }); }
    return response.json() as Promise<T>;
  }
  useEffect(() => {
    const version = ++generation.current;
    setRecords([]); close(); setBusy(false); setError(undefined); seen.current.clear();
    if (!supportsSessionHandoffs(backendId)) return;
    const controller = new AbortController(); let pending = false, initialized = false;
    async function load(): Promise<void> {
      if (pending || controller.signal.aborted) return; pending = true;
      try {
        const data = await request<HandoffSummary[]>(`/api/handoffs?backendId=${backendId}&summary=true`, { signal: controller.signal });
        if (controller.signal.aborted || version !== generation.current) return;
        if (!initialized) {
          // Loading history must never behave like a new review request.
          // Only future Done-triggered drafts may open without an explicit click.
          for (const item of data) seen.current.add(item.id);
          initialized = true;
        }
        setRecords((previous) => {
          const byId = new Map(previous.map((item) => [item.id, item]));
          const merged = data.map((item) => (byId.get(item.id)?.revision ?? -1) > item.revision ? byId.get(item.id)! : item);
          return previous.length === merged.length && previous.every((item, n) => item.id === merged[n]?.id && item.revision === merged[n]?.revision) ? previous : merged;
        });
        const next = data.filter((item) => item.status === "draft" && item.mode === "review" && item.trigger === "done" && !seen.current.has(item.id)).at(-1);
        if (next && !current.current) {
          const record = await request<SessionHandoff>(`/api/handoffs/${next.id}`, { signal: controller.signal });
          if (!controller.signal.aborted && version === generation.current && !current.current) show(record);
        }
        const updated = data.find((item) => item.id === current.current?.id);
        if (updated && current.current?.status === "draft" && updated.revision > current.current.revision) {
          setConflict(true); setError("This handoff changed in another window. Reload latest before saving or sending.");
        }
        if (updated && current.current?.status !== "draft" && updated.revision > (current.current?.revision ?? -1)) {
          const record = await request<SessionHandoff>(`/api/handoffs/${updated.id}`, { signal: controller.signal });
          if (!controller.signal.aborted && version === generation.current && current.current?.id === record.id) { setActive(record); setFields(record.fields); }
        }
      } catch (failure) { if (!controller.signal.aborted) setError(errorMessage(failure)); }
      finally { pending = false; }
    }
    const open = (event: Event) => { const record = (event as CustomEvent<SessionHandoff>).detail; if (record.backendId === backendId) { show(record); void load(); } };
    void load(); const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 2500);
    window.addEventListener("workbench:handoff", open); window.addEventListener("focus", load);
    return () => { generation.current++; controller.abort(); clearInterval(timer); window.removeEventListener("workbench:handoff", open); window.removeEventListener("focus", load); };
  }, [backendId, token]);
  async function update(action: "save" | "send" | "instructions" | "regenerate", nextFields = fields): Promise<boolean> {
    const base = current.current;
    if (!base || !nextFields || busy || submitting.current) return false;
    const version = generation.current; submitting.current = true; setBusy(true); setError(undefined); setNotice(action === "regenerate" ? "Refreshing the draft from local source data…" : undefined);
    try {
      const record = await request<SessionHandoff>(`/api/handoffs/${base.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: base.revision, action, ...(action === "save" || action === "send" ? { fields: nextFields } : {}), ...(action === "instructions" ? { instructions: instructionDraft } : {}), ...(action === "send" ? { reviewedText: formatHandoff(nextFields, base) } : {}) }) });
      if (version !== generation.current) return false;
      current.current = record; setActive(record);
      setFields((previous) => action === "instructions" && previous ? { ...previous, instructions: record.fields.instructions } : record.fields);
      setInstructionDraft(record.fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS); setInstructionsEditing(false);
      setNotice(action === "regenerate" ? "Draft refreshed from local source data. Review it before sending." : action === "instructions" ? "Message instructions saved." : action === "save" ? "Draft saved." : undefined);
      setRecords((items) => items.some((item) => item.id === record.id) ? items.map((item) => item.id === record.id ? record : item) : [record, ...items]);
      if (action === "send" && ["queued", "received", "replied"].includes(record.status)) close();
      return true;
    } catch (failure) {
      if (version === generation.current) { setNotice(undefined); setError(errorMessage(failure)); if ((failure as { statusCode?: number }).statusCode === 409) setConflict(true); }
      return false;
    }
    finally { submitting.current = false; if (version === generation.current) setBusy(false); }
  }
  async function dismiss(): Promise<void> {
    if (busy) return;
    const nextFields = fields && instructionsEditing ? { ...fields, instructions: instructionDraft } : fields;
    if (!conflict && active?.status === "draft" && JSON.stringify(nextFields) !== JSON.stringify(active.fields) && !await update("save", nextFields)) return;
    close();
  }
  async function select(summary: HandoffSummary): Promise<void> {
    const nextFields = fields && instructionsEditing ? { ...fields, instructions: instructionDraft } : fields;
    if (!conflict && active?.status === "draft" && JSON.stringify(nextFields) !== JSON.stringify(active.fields) && !await update("save", nextFields)) return;
    const version = generation.current; setBusy(true);
    try {
      const record = await request<SessionHandoff>(`/api/handoffs/${summary.id}`);
      if (version === generation.current) show(record);
    } catch (failure) { if (version === generation.current) setError(errorMessage(failure)); }
    finally { if (version === generation.current) setBusy(false); }
  }
  if (!supportsSessionHandoffs(backendId)) return null;
  const pending = records.filter((item) => item.status === "draft").length, editable = active?.status === "draft";
  return <>
    {records.length || error ? <button aria-label="Open handoff history" className="handoff-inbox secondary" onClick={() => { setVisible(true); if (!active && records[0]) void select(records.find((item) => item.status === "draft") ?? records[0]); }} type="button">↗ Handoffs{pending ? <span>{pending}</span> : null}{error && !visible ? " · !" : ""}</button> : null}
    {visible ? <GraphDialog title={editable ? "Review handoff" : "Handoff history"} className="handoff-dialog" busy={busy} onClose={() => void dismiss()}>
      <div className="handoff-layout"><aside className="handoff-history" aria-label="Handoff history"><strong>Recent handoffs</strong><small>{pending} awaiting review</small>
        {records.map((item) => <button className={active?.id === item.id ? "selected" : ""} disabled={busy} key={item.id} onClick={() => void select(item)} type="button"><strong>{item.sourceName}</strong><span>→ {item.targetName}</span><small>{item.status} · {item.mode === "auto" ? "Auto" : "Review"}</small></button>)}
        {!records.length ? <p>No handoffs yet.</p> : null}</aside>
        <div className="handoff-main">{active && fields ? <>
          <div className="handoff-route"><div><small>SOURCE · WORK REPORTED BY</small><strong>{active.sourceName}</strong><code>{active.source.slice(0, 8)}</code></div><span aria-hidden="true">→</span><div><small>TARGET · RECEIVES SUMMARY</small><strong>{active.targetName}</strong><code>{active.target.slice(0, 8)}</code></div><span className={`handoff-state ${active.status}`}>{active.status === "draft" ? "Awaiting review" : active.status}</span></div>
          <p className="handoff-description">{editable ? `Summarize what ${active.sourceName} did: actions, results, verification and remaining work. Review and edit every section before sharing this context with ${active.targetName}. Nothing is sent until you click Send handoff.` : `The recorded message is shown exactly as submitted to ${active.backendId === "claude" ? "Claude Code" : "Codex"}. Queued does not mean the target has processed it.`}</p>
          {editable || fields.instructions !== undefined ? <section className="handoff-instructions"><label><span>Message instructions</span><small>{editable ? "Use Edit to customize this message preface, then Save. Saving here changes only the instructions." : "These are the instructions saved with this handoff."}</small><textarea aria-label="Message instructions" disabled={busy} maxLength={12000} readOnly={!editable || !instructionsEditing} rows={5} value={instructionsEditing ? instructionDraft : fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS} onChange={(event) => setInstructionDraft(event.target.value)} /></label>{editable ? <><div className="handoff-instruction-actions"><button className="secondary compact-button" disabled={busy || conflict} onClick={() => { if (instructionsEditing) void update("instructions"); else { setInstructionDraft(fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS); setInstructionsEditing(true); setNotice(undefined); } }} type="button">{instructionsEditing ? "Save" : "Edit"}</button><button className="secondary compact-button" disabled={busy || conflict || instructionsEditing} onClick={() => void update("regenerate")} type="button">Regenerate</button></div><small className="handoff-regenerate-hint">Regenerate reloads the source summary and workspace data, replacing the six report sections, including manual edits. It keeps your saved instructions. No model API is called.</small>{instructionsEditing ? <small>Save the instructions before regenerating or sending.</small> : null}</> : null}</section> : null}
          <div className="handoff-content"><div className="handoff-fields">{HANDOFF_SECTIONS.map(([key, label], index) => <label key={key}><span><i>{String(index + 1).padStart(2, "0")}</i>{label}</span><textarea aria-label={label} disabled={busy} maxLength={12000} readOnly={!editable} rows={key === "conclusions" ? 5 : 3} value={fields[key]} onChange={(event) => setFields({ ...fields, [key]: event.target.value })} /></label>)}</div>
            <section className="handoff-preview"><h3>Exact message to target</h3><p>Your message instructions and the source work report appear below exactly as they will be sent.</p><textarea aria-label="Exact message to target" readOnly value={editable ? formatHandoff(fields, active) : active.sentText ?? formatHandoff(fields, active)} /></section></div>
          {active.warning ? <p className="handoff-warning" role="status">{active.warning}</p> : null}
          {active.reply ? <section className="handoff-reply"><h3>Target reply</h3><pre>{active.reply}</pre><small>A reply is recorded here. Task acceptance remains your decision.</small></section> : null}
        </> : <p>Select a handoff to inspect its content.</p>}{error ? <p className="graph-error" role="alert">{error} {conflict && active ? <button className="secondary compact-button" disabled={busy} onClick={() => void select(active)} type="button">Reload latest</button> : null}</p> : null}</div></div>
      <footer className="handoff-footer"><small role="status">{notice ?? (active?.mode === "auto" ? "Auto was enabled on this connection." : "Review mode · human approval required for every handoff")}</small><button className="secondary compact-button" disabled={busy} onClick={() => void dismiss()} type="button">Close</button>{editable ? <><button className="secondary compact-button" disabled={busy || conflict || instructionsEditing} onClick={() => void update("save")} type="button">Save draft</button><button className="compact-button" disabled={busy || conflict || instructionsEditing || !fields?.goal.trim() || !fields.conclusions.trim()} onClick={() => void update("send")} type="button">Send handoff</button></> : null}</footer>
    </GraphDialog> : null}
  </>;
}
function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
