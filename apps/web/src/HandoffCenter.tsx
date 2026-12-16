import type { HandoffFields, HandoffSummary, SessionHandoff } from "@agent-workbench/protocol";
import {
  DEFAULT_HANDOFF_INSTRUCTIONS,
  formatHandoff,
  HANDOFF_SECTIONS,
  supportsSessionHandoffs,
} from "@agent-workbench/protocol";
import type { BadgeTone } from "@madronis/react";
import { Alert, Badge, Button, Card, Textarea } from "@madronis/react";
import type React from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { apiFetch, isAuthError } from "./auth";
import { GraphDialog } from "./GraphDialog";

function handoffStatusTone(status: string): BadgeTone {
  if (status === "failed") return "danger";
  if (status === "replied" || status === "received") return "ok";
  if (status === "queued") return "info";
  if (status === "cancelled") return "neutral";
  return "accent";
}

export function HandoffCenter({
  backendId,
  token,
}: {
  backendId: string;
  token: string;
}): React.JSX.Element | null {
  const idPrefix = useId();
  const [records, setRecords] = useState<HandoffSummary[]>([]);
  const [active, setActive] = useState<SessionHandoff>();
  const [fields, setFields] = useState<HandoffFields>();
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [conflict, setConflict] = useState(false);
  const [instructionsEditing, setInstructionsEditing] = useState(false);
  const [instructionDraft, setInstructionDraft] = useState("");
  const [notice, setNotice] = useState<string>();
  const submitting = useRef(false);
  const seen = useRef(new Set<string>());
  const generation = useRef(0);
  const current = useRef(active);
  current.current = active;

  const show = useCallback((record: SessionHandoff): void => {
    seen.current.add(record.id);
    current.current = record;
    setActive(record);
    setFields(
      record.status === "draft"
        ? {
            ...record.fields,
            instructions: record.fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS,
          }
        : { ...record.fields },
    );
    setInstructionsEditing(false);
    setInstructionDraft(record.fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS);
    setNotice(undefined);
    setError(undefined);
    setConflict(false);
    setVisible(true);
  }, []);

  const close = useCallback((): void => {
    setVisible(false);
    current.current = undefined;
    setActive(undefined);
    setConflict(false);
    setInstructionsEditing(false);
    setNotice(undefined);
  }, []);

  const request = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const response = await apiFetch(path, init, token);
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw Object.assign(new Error(body.message ?? "Could not update handoff."), {
          status: response.status,
          statusCode: response.status,
        });
      }
      return response.json() as Promise<T>;
    },
    [token],
  );

  useEffect(() => {
    const version = ++generation.current;
    setRecords([]);
    close();
    setBusy(false);
    setError(undefined);
    seen.current.clear();
    if (!supportsSessionHandoffs(backendId)) return;
    const controller = new AbortController();
    let pending = false;
    let initialized = false;
    let pollingStopped = false;
    let timer: number | undefined;
    async function load(): Promise<void> {
      if (pending || pollingStopped || controller.signal.aborted) return;
      pending = true;
      try {
        const data = await request<HandoffSummary[]>(
          `/api/handoffs?backendId=${backendId}&summary=true`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted || version !== generation.current) return;
        if (!initialized) {
          // Loading history must never behave like a new review request.
          // Only future Done-triggered drafts may open without an explicit click.
          for (const item of data) seen.current.add(item.id);
          initialized = true;
        }
        setRecords((previous) => {
          const byId = new Map(previous.map((item) => [item.id, item]));
          const merged = data.map((item) => {
            const existing = byId.get(item.id);
            return existing && existing.revision > item.revision ? existing : item;
          });
          return previous.length === merged.length &&
            previous.every(
              (item, n) => item.id === merged[n]?.id && item.revision === merged[n]?.revision,
            )
            ? previous
            : merged;
        });
        const next = data
          .filter(
            (item) =>
              item.status === "draft" &&
              item.mode === "review" &&
              item.trigger === "done" &&
              !seen.current.has(item.id),
          )
          .at(-1);
        if (next && !current.current) {
          const record = await request<SessionHandoff>(`/api/handoffs/${next.id}`, {
            signal: controller.signal,
          });
          if (!controller.signal.aborted && version === generation.current && !current.current) {
            show(record);
          }
        }
        const updated = data.find((item) => item.id === current.current?.id);
        if (
          updated &&
          current.current?.status === "draft" &&
          updated.revision > current.current.revision
        ) {
          setConflict(true);
          setError(
            "This handoff changed in another window. Reload latest before saving or sending.",
          );
        }
        if (
          updated &&
          current.current?.status !== "draft" &&
          updated.revision > (current.current?.revision ?? -1)
        ) {
          const record = await request<SessionHandoff>(`/api/handoffs/${updated.id}`, {
            signal: controller.signal,
          });
          if (
            !controller.signal.aborted &&
            version === generation.current &&
            current.current?.id === record.id
          ) {
            setActive(record);
            setFields(record.fields);
          }
        }
      } catch (failure) {
        if (isAuthError(failure)) {
          pollingStopped = true;
          if (timer !== undefined) window.clearInterval(timer);
        }
        if (!controller.signal.aborted) setError(errorMessage(failure));
      } finally {
        pending = false;
      }
    }
    const open = (event: Event) => {
      const record = (event as CustomEvent<SessionHandoff>).detail;
      if (record.backendId === backendId) {
        show(record);
        void load();
      }
    };
    void load();
    timer = window.setInterval(() => {
      if (!pollingStopped && document.visibilityState === "visible") void load();
    }, 2500);
    window.addEventListener("workbench:handoff", open);
    window.addEventListener("focus", load);
    return () => {
      generation.current++;
      controller.abort();
      if (timer !== undefined) window.clearInterval(timer);
      window.removeEventListener("workbench:handoff", open);
      window.removeEventListener("focus", load);
    };
  }, [backendId, close, request, show]);

  async function update(
    action: "save" | "send" | "instructions" | "regenerate",
    nextFields = fields,
  ): Promise<boolean> {
    const base = current.current;
    if (!base || !nextFields || busy || submitting.current) return false;
    const version = generation.current;
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(action === "regenerate" ? "Refreshing the draft from local source data…" : undefined);
    try {
      const record = await request<SessionHandoff>(`/api/handoffs/${base.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          revision: base.revision,
          action,
          ...(action === "save" || action === "send" ? { fields: nextFields } : {}),
          ...(action === "instructions" ? { instructions: instructionDraft } : {}),
          ...(action === "send" ? { reviewedText: formatHandoff(nextFields, base) } : {}),
        }),
      });
      if (version !== generation.current) return false;
      current.current = record;
      setActive(record);
      setFields((previous) =>
        action === "instructions" && previous
          ? { ...previous, instructions: record.fields.instructions }
          : record.fields,
      );
      setInstructionDraft(record.fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS);
      setInstructionsEditing(false);
      setNotice(
        action === "regenerate"
          ? "Draft refreshed from local source data. Review it before sending."
          : action === "instructions"
            ? "Message instructions saved."
            : action === "save"
              ? "Draft saved."
              : undefined,
      );
      setRecords((items) =>
        items.some((item) => item.id === record.id)
          ? items.map((item) => (item.id === record.id ? record : item))
          : [record, ...items],
      );
      if (action === "send" && ["queued", "received", "replied"].includes(record.status)) close();
      return true;
    } catch (failure) {
      if (version === generation.current) {
        setNotice(undefined);
        setError(errorMessage(failure));
        if ((failure as { statusCode?: number }).statusCode === 409) setConflict(true);
      }
      return false;
    } finally {
      submitting.current = false;
      if (version === generation.current) setBusy(false);
    }
  }

  async function dismiss(): Promise<void> {
    if (busy) return;
    const nextFields =
      fields && instructionsEditing ? { ...fields, instructions: instructionDraft } : fields;
    if (
      !conflict &&
      active?.status === "draft" &&
      JSON.stringify(nextFields) !== JSON.stringify(active.fields) &&
      !(await update("save", nextFields))
    ) {
      return;
    }
    close();
  }

  async function select(summary: HandoffSummary): Promise<void> {
    const nextFields =
      fields && instructionsEditing ? { ...fields, instructions: instructionDraft } : fields;
    if (
      !conflict &&
      active?.status === "draft" &&
      JSON.stringify(nextFields) !== JSON.stringify(active.fields) &&
      !(await update("save", nextFields))
    ) {
      return;
    }
    const version = generation.current;
    setBusy(true);
    try {
      const record = await request<SessionHandoff>(`/api/handoffs/${summary.id}`);
      if (version === generation.current) show(record);
    } catch (failure) {
      if (version === generation.current) setError(errorMessage(failure));
    } finally {
      if (version === generation.current) setBusy(false);
    }
  }

  if (!supportsSessionHandoffs(backendId)) return null;
  const pending = records.filter((item) => item.status === "draft").length;
  const editable = active?.status === "draft";

  return (
    <>
      {visible ? (
        <GraphDialog
          busy={busy}
          className="handoff-dialog"
          onClose={() => void dismiss()}
          title={editable ? "Review handoff" : "Handoff history"}
        >
          <div className="handoff-layout">
            <aside aria-label="Handoff history" className="handoff-history">
              <strong>Recent handoffs</strong>
              <small>{pending} awaiting review</small>
              {records.map((item) => (
                <Button
                  className={`${active?.id === item.id ? "selected" : ""} flex h-auto min-h-[82px] w-full min-w-0 flex-none flex-col items-stretch justify-start gap-[5px] p-2.5 text-left font-normal whitespace-normal`}
                  disabled={busy}
                  key={item.id}
                  onClick={() => void select(item)}
                  size="sm"
                  title={`${item.sourceName} → ${item.targetName}`}
                  variant="secondary"
                >
                  <strong>{item.sourceName}</strong>
                  <span>→ {item.targetName}</span>
                  <small>
                    {item.status} · {item.mode === "auto" ? "Auto" : "Review"}
                  </small>
                </Button>
              ))}
              {!records.length ? <p>No handoffs yet.</p> : null}
            </aside>
            <div className="handoff-main">
              {active && fields ? (
                <>
                  <Card className="handoff-route" surface="surface">
                    <div>
                      <small>SOURCE · WORK REPORTED BY</small>
                      <strong>{active.sourceName}</strong>
                      <code>{active.source.slice(0, 8)}</code>
                    </div>
                    <span aria-hidden="true">→</span>
                    <div>
                      <small>TARGET · RECEIVES SUMMARY</small>
                      <strong>{active.targetName}</strong>
                      <code>{active.target.slice(0, 8)}</code>
                    </div>
                    <Badge
                      className={`handoff-state ${active.status} px-2 py-1 text-[11px]`}
                      tone={handoffStatusTone(active.status)}
                    >
                      {active.status === "draft" ? "Awaiting review" : active.status}
                    </Badge>
                  </Card>
                  <p className="handoff-description">
                    {editable
                      ? `Summarize what ${active.sourceName} did: actions, results, verification and remaining work. Review and edit every section before sharing this context with ${active.targetName}. Nothing is sent until you click Send handoff.`
                      : `The recorded message is shown exactly as submitted to ${active.backendId === "claude" ? "Claude Code" : "Codex"}. Queued does not mean the target has processed it.`}
                  </p>
                  {editable || fields.instructions !== undefined ? (
                    <section className="handoff-instructions">
                      <label htmlFor={`${idPrefix}-instructions`}>
                        <span>Message instructions</span>
                        <small>
                          {editable
                            ? "Use Edit to customize this message preface, then Save. Saving here changes only the instructions."
                            : "These are the instructions saved with this handoff."}
                        </small>
                        <Textarea
                          aria-label="Message instructions"
                          className="min-h-0 p-2.5 text-xs leading-[1.65]"
                          disabled={busy}
                          id={`${idPrefix}-instructions`}
                          maxLength={12000}
                          onChange={(event) => setInstructionDraft(event.target.value)}
                          readOnly={!editable || !instructionsEditing}
                          rows={5}
                          value={
                            instructionsEditing
                              ? instructionDraft
                              : (fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS)
                          }
                        />
                      </label>
                      {editable ? (
                        <>
                          <div className="handoff-instruction-actions">
                            <Button
                              className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                              disabled={busy || conflict}
                              onClick={() => {
                                if (instructionsEditing) void update("instructions");
                                else {
                                  setInstructionDraft(
                                    fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS,
                                  );
                                  setInstructionsEditing(true);
                                  setNotice(undefined);
                                }
                              }}
                              size="sm"
                              variant="secondary"
                            >
                              {instructionsEditing ? "Save" : "Edit"}
                            </Button>
                            <Button
                              className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                              disabled={busy || conflict || instructionsEditing}
                              onClick={() => void update("regenerate")}
                              size="sm"
                              variant="secondary"
                            >
                              Regenerate
                            </Button>
                          </div>
                          <small className="handoff-regenerate-hint">
                            Regenerate reloads the source summary and workspace data, replacing the
                            six report sections, including manual edits. It keeps your saved
                            instructions. No model API is called.
                          </small>
                          {instructionsEditing ? (
                            <small>Save the instructions before regenerating or sending.</small>
                          ) : null}
                        </>
                      ) : null}
                    </section>
                  ) : null}
                  <div className="handoff-content">
                    <div className="handoff-fields">
                      {HANDOFF_SECTIONS.map(([key, label], index) => (
                        <label htmlFor={`${idPrefix}-field-${key}`} key={key}>
                          <span>
                            <i>{String(index + 1).padStart(2, "0")}</i>
                            {label}
                          </span>
                          <Textarea
                            aria-label={label}
                            className="min-h-0 p-2.5 text-xs leading-[1.65]"
                            disabled={busy}
                            id={`${idPrefix}-field-${key}`}
                            maxLength={12000}
                            onChange={(event) =>
                              setFields({ ...fields, [key]: event.target.value })
                            }
                            readOnly={!editable}
                            rows={key === "conclusions" ? 5 : 3}
                            value={fields[key]}
                          />
                        </label>
                      ))}
                    </div>
                    <section className="handoff-preview">
                      <h3>Exact message to target</h3>
                      <p>
                        Your message instructions and the source work report appear below exactly as
                        they will be sent.
                      </p>
                      <Textarea
                        aria-label="Exact message to target"
                        className="h-[min(470px,52dvh)] min-h-0 p-2.5 font-mono text-xs leading-[1.65]"
                        readOnly
                        value={
                          editable
                            ? formatHandoff(fields, active)
                            : (active.sentText ?? formatHandoff(fields, active))
                        }
                      />
                    </section>
                  </div>
                  {active.warning ? (
                    <Alert
                      className="handoff-warning mt-3 px-3 py-2 text-xs"
                      description={active.warning}
                      role="status"
                      tone="warning"
                    />
                  ) : null}
                  {active.reply ? (
                    <section className="handoff-reply">
                      <h3>Target reply</h3>
                      <pre>{active.reply}</pre>
                      <small>
                        A reply is recorded here. Task acceptance remains your decision.
                      </small>
                    </section>
                  ) : null}
                </>
              ) : (
                <p>Select a handoff to inspect its content.</p>
              )}
              {error ? (
                <Alert
                  className="graph-error mt-3 px-3 py-2 text-xs"
                  description={error}
                  tone="danger"
                >
                  {conflict && active ? (
                    <Button
                      className="secondary compact-button mt-1.5 h-auto min-h-[30px] px-[9px] py-1 text-xs"
                      disabled={busy}
                      onClick={() => void select(active)}
                      size="sm"
                      variant="secondary"
                    >
                      Reload latest
                    </Button>
                  ) : null}
                </Alert>
              ) : null}
            </div>
          </div>
          <footer className="handoff-footer">
            <small role="status">
              {notice ??
                (active?.mode === "auto"
                  ? "Auto was enabled on this connection."
                  : "Review mode · human approval required for every handoff")}
            </small>
            <Button
              className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
              disabled={busy}
              onClick={() => void dismiss()}
              size="sm"
              variant="secondary"
            >
              Close
            </Button>
            {editable ? (
              <>
                <Button
                  className="secondary compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                  disabled={busy || conflict || instructionsEditing}
                  onClick={() => void update("save")}
                  size="sm"
                  variant="secondary"
                >
                  Save draft
                </Button>
                <Button
                  className="compact-button h-auto min-h-[30px] px-[9px] py-1 text-xs"
                  disabled={
                    busy ||
                    conflict ||
                    instructionsEditing ||
                    !fields?.goal.trim() ||
                    !fields.conclusions.trim()
                  }
                  onClick={() => void update("send")}
                  size="sm"
                  variant="primary"
                >
                  Send handoff
                </Button>
              </>
            ) : null}
          </footer>
        </GraphDialog>
      ) : null}
    </>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
