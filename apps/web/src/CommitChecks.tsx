import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { commitCommand, validCommitMessage, type CommitReport } from "@agent-workbench/protocol";
import type { CheckNotice } from "./useTerminalSession";
import { copyText } from "./clipboard";
import { messageOf, type Api } from "./pulls/api";
import "./notes.css";
import "./commitChecks.css";

const CheckSettings = React.lazy(() => import("./CheckSettings"));
type Result = { report: CommitReport | null };
const elapsed = (ms: number) => ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s";
const labels = { running:"Checking", blocked:"Needs attention", ready:"Ready for review", committing:"Committing", committed:"Committed", pushed:"Pushed" };
const icons = { running:"", waiting:"", failed:"×", passed:"✓", skipped:"–", warning:"!" };

function Summary({ report }: { report: CommitReport }) {
  const [showFiles, setShowFiles] = useState(false);
  const finished = report.steps.filter(step => step.state !== "waiting" && step.state !== "running").length;
  const active = report.steps.find(step => step.state === "running");
  const warnings = report.steps.filter(step => step.state === "warning").length;
  const skipped = report.steps.filter(step => step.state === "skipped").length;
  return <>
    <div className="check-summary" data-state={report.state}>
      <div role="status"><strong>{labels[report.state]}</strong><span>{finished} / {report.steps.length}</span></div>
      <div className="check-progress"><i style={{ width: (finished * 100 / report.steps.length) + "%" }} /></div>
      <div><span>{report.branch || "Reading repository…"} {report.head && " · " + report.head.slice(0,8)}</span>
        {report.finished && <span>{elapsed(report.finished - report.started)}</span>}</div>
      {active && <small className="active-check">{active.name}…</small>}
      {report.state === "ready" && <button className="secondary compact-button" onClick={e =>
        e.currentTarget.closest(".check-scroll")?.querySelector(".check-review")?.scrollIntoView({ block: "start" })}>Review files & command ↓</button>}
      {!!(warnings || skipped) && <small>{warnings} to review · {skipped} skipped</small>}
    </div>
    {report.files.length > 0 && report.state !== "ready" && <details className="check-files"
      onToggle={e => setShowFiles(e.currentTarget.open)}>
      <summary>{report.files.length} {report.scope === "staged" ? "staged" : "working tree"} files</summary>
      <small>{report.root}</small>
      {showFiles && <ul className="check-changes" aria-label="Changed files">
        {report.files.map((path, i) => fileRow(path, report.fileKinds?.[i]))}
      </ul>}
    </details>}
    {report.scope === "staged" && (report.unstaged > 0 || report.untracked > 0) &&
      <small>Excluded · {report.unstaged} unstaged · {report.untracked} untracked</small>}
    <ol className="check-list">
      {report.steps.map((step, index) => <li key={index} data-state={step.state}>
        <i aria-hidden="true">{icons[step.state]}</i>
        <div><strong>{step.name}</strong><small>{step.detail}</small></div>
        <span>{step.state}{step.ms !== undefined && <small>{elapsed(step.ms)}</small>}</span>
      </li>)}
    </ol>
    {report.error && <p role="alert">{report.error}</p>}
    {report.commit && <p role="status">{report.state === "pushed" && report.pushTarget
      ? "Pushed to " + report.pushTarget.remote + "/" + report.pushTarget.branch : "Local commit"} · <code>{report.commit.slice(0,12)}</code></p>}
  </>;
}

const changeNames: Record<string,string> = { A:"Added", M:"Modified", D:"Deleted", T:"Type changed", "?":"Untracked" };
function fileRow(path: string, kind?: string, partial?: boolean) {
  const name = path.lastIndexOf("/") + 1;
  return <li key={path}>
    <b data-kind={kind} title={kind && changeNames[kind]}>{kind ?? "·"}</b>
    <code>{path.slice(0, name)}<strong>{path.slice(name)}</strong></code>
    {partial && <small>Staged part only</small>}
  </li>;
}

const ReviewFiles = React.memo(function ReviewFiles({ report }: { report: CommitReport }) {
  const excluded = report.excluded ?? [];
  const other = new Set(excluded.map(item => item.path));
  return <div className="check-plan">
    <strong>To commit · {report.files.length}</strong>
    <small>{report.root} · {report.branch}</small>
    <ul className="check-changes" aria-label="Files to commit">
      {report.files.map((path, i) => fileRow(path, report.fileKinds?.[i], other.has(path)))}
    </ul>
    {!!excluded.length && <>
      <strong>Not included · {excluded.length}</strong>
      <ul className="check-changes" aria-label="Excluded changes">
        {excluded.map(row => fileRow(row.path, row.kind))}
      </ul>
    </>}
  </div>;
});

function Review({ report, approve, busy }: { report: CommitReport; approve: (text: string) => void; busy: boolean }) {
  const [message, setMessage] = useState(report.message);
  const [copy, setCopy] = useState("");
  const valid = validCommitMessage(message);
  const command = valid ? commitCommand(report, message) : "";
  const push = report.pushTarget;
  return <section className="check-review">
    <ReviewFiles report={report}/>
    {push === undefined ? <small>Choose Run again to review the full file list and push destination.</small> : <>
    <label>Commit message<textarea value={message} rows={5} maxLength={4000} disabled={busy}
      onChange={e => { setMessage(e.target.value); setCopy(""); }} /></label>
    {valid ? <pre>{command}</pre> : <small role="alert">Use plain text without model names or attribution.</small>}
    <small>After approval · {report.scope === "staged" ? "Commit staged files" : "Stage listed files → Commit"}
      {push ? <> → Push to <strong>{push.remote}/{push.branch}</strong></> : " locally · No remote configured"}</small>
    {push && push.ahead !== 0 && <small className="check-push-warning">{push.ahead === null
      ? "No local tracking history. This may publish earlier commits too."
      : `Also includes ${push.ahead} earlier local commit(s) based on the last fetch.`}</small>}
    <div className="check-actions">
      <button className="secondary compact-button" disabled={!valid || busy} onClick={() => {
        void copyText(command).then(() => setCopy("Copied"), () => setCopy("Copy failed"));
      }}>{copy || "Copy command"}</button>
      <button className="compact-button" disabled={!valid || busy} onClick={() => approve(message)}>
        {push ? busy ? "Committing and pushing…" : "Approve & push" : busy ? "Committing…" : "Approve & commit"}
      </button>
    </div>
    </>}
  </section>;
}

export default function CommitChecks({ taskId, api, close, notice, rerun }: {
  taskId: string; api: Api; close: () => void; notice?: CheckNotice; rerun: (signal: AbortSignal) => Promise<void>;
}) {
  const [report, setReport] = useState<CommitReport | null>();
  const [customizing, setCustomizing] = useState(false);
  const [configRevision, setConfigRevision] = useState<string | null>();
  const outdated = configRevision !== undefined && (report?.configRevision ?? null) !== configRevision;
  const [error, setError] = useState("");
  const sending = useRef<AbortController | undefined>(undefined);
  const [requested, setRequested] = useState(notice?.action === "requested");
  useEffect(() => () => sending.current?.abort(), []);
  useLayoutEffect(() => {
    if (notice?.action === "requested") { setRequested(true); setError(""); }
  }, [notice]);
  async function request() {
    if (sending.current) return;
    const controller = sending.current = new AbortController();
    setRequested(true);
    setError("");
    try { await rerun(controller.signal); }
    catch (e) { setError(messageOf(e)); setRequested(false); }
    finally { sending.current = undefined; }
  }
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState<{ notice?: CheckNotice }>({});
  const path = "/api/commit-checks";
  const query = "?taskId=" + encodeURIComponent(taskId);
  const version = useRef(0);
  const lastRead = useRef<string>(undefined);
  useEffect(() => {
    if (busy || (notice?.action === "requested" && refresh.notice !== notice)) return;
    const key = ++version.current;
    const controller = new AbortController();
    // Read the first snapshot immediately. Coalesce subsequent bursts.
    const read = () => {
      api<Result>(path + query, { signal: controller.signal }).then(data => {
        if (key !== version.current || controller.signal.aborted) return;
        if (lastRead.current !== data.report?.id) {
          lastRead.current = data.report?.id;
          setConfigRevision(undefined);
          setCustomizing(false);
          setRequested(false);
          setError("");
        }
        setReport(data.report);
      }).catch(e => {
        if (!controller.signal.aborted) { setRequested(false); setError(messageOf(e)); }
      });
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!notice || notice.id !== lastRead.current) read();
    else timer = setTimeout(read, 45);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, query, notice, busy, refresh]);

  const scroll = useRef<HTMLDivElement>(null);
  const run = useRef<string>(undefined);
  const followTop = useRef(0);
  const manualScroll = useRef(false);
  function markScroll() { manualScroll.current = true; }
  const [paused, setPaused] = useState(false);
  useLayoutEffect(() => {
    const box = scroll.current;
    if (!box || requested || !report) return;
    manualScroll.current = false;
    if (run.current !== report.id) {
      // A previously completed report opened from Dev starts at its summary.
      if (report.state !== "running" && notice?.id !== report.id) return;
      run.current = report.id;
      box.scrollTop = followTop.current = 0;
      setPaused(false);
    }
    if (report.state === "running" && !error) {
      const active = box.querySelector<HTMLElement>("li[data-state=running]");
      if (!active) return;
      const follow = () => {
        // Leave room for upcoming steps and only advance the panel. A user
        // scrolling ahead should never be pulled back to the running row.
        const row = active.getBoundingClientRect();
        const height = box.clientHeight;
        const space = Math.max(0, Math.min(height * 0.3, height - row.height - 12));
        const bottom = box.scrollTop + row.bottom - box.getBoundingClientRect().top;
        followTop.current = Math.max(0, Math.min(box.scrollHeight - height, bottom - height + space));
        if (!paused && box.scrollTop < followTop.current) box.scrollTop = followTop.current;
      };
      follow();
      const resize = new ResizeObserver(follow);
      resize.observe(box);
      return () => resize.disconnect();
    }
    if (paused) return;
    const target = box.querySelector<HTMLElement>(
      error ? "[role=alert]" :
      report.state === "blocked" ? "li[data-state=failed], [role=alert]" :
      report.state === "committed" || report.state === "pushed" ? "p[role=status]" : ".check-review"
    );
    if (!target) return;
    // Only move the panel, never the page or the terminal next to it.
    const viewport = box.getBoundingClientRect(), row = target.getBoundingClientRect();
    if (report.state === "ready" && !error && box.scrollHeight - (box.scrollTop + row.top - viewport.top) <= box.clientHeight - 12)
      box.scrollTop = box.scrollHeight;
    else if (row.top < viewport.top || row.height > box.clientHeight - 24) box.scrollTop += row.top - viewport.top - 12;
    else if (row.bottom > viewport.bottom - 12) box.scrollTop += row.bottom - viewport.bottom + 12;
  }, [report, requested, paused, error]);

  async function approve(message: string) {
    if (busy || report?.state !== "ready") return;
    ++version.current;
    setBusy(true);
    setError("");
    try {
      const data = await api<Result>(path + "/approve" + query, { method:"POST",
        body:JSON.stringify({ confirm:true, confirmPush:report.pushTarget?.identity, id:report.id, fingerprint:report.fingerprint, message }) });
      setReport(data.report);
    } catch (e) { setError(messageOf(e)); }
    finally { setBusy(false); }
  }
  return <div className="study-notes commit-checks">
    <header><strong>Checks{!requested && report?.state === "running" &&
      <span> · {report.steps.filter(s => s.state !== "waiting" && s.state !== "running").length}/{report.steps.length}</span>}
      {!requested && report?.state === "blocked" && <span className="check-blocked"> · Failed</span>}</strong>
      <button className="secondary compact-button" title="Ask this session to run pre-commit checks"
        disabled={requested || busy || report?.state === "committing"} onClick={request}>
        {requested ? "Requested" : report ? "Run again" : "Run checks"}</button>
      {paused && !requested ? <button className="secondary compact-button" onClick={() => setPaused(false)}>Follow ↓</button> :
        <button className="secondary compact-button" disabled={busy} onClick={() => { setError(""); setRequested(false); setRefresh({ notice }); }}>Refresh</button>}
      <button aria-label="Close checks" className="secondary compact-button" onClick={close}>×</button>
    </header>
    <div className="check-scroll" ref={scroll} onWheel={markScroll} onTouchMove={markScroll}
      onPointerDown={markScroll} onPointerUp={() => { manualScroll.current = false; }}
      onKeyDown={markScroll} onScroll={event => {
      if (requested || report?.state !== "running") return;
      const box = event.currentTarget;
      // Resize can deliver a delayed scroll event after the box shrinks back.
      // Only pause after input in this panel, never from layout alone.
      const behind = box.scrollTop < Math.min(followTop.current, box.scrollHeight - box.clientHeight) - 24;
      if (behind !== paused && (!behind || manualScroll.current)) setPaused(behind);
      manualScroll.current = false;
    }}>
      {requested ? <div className="check-summary" role="status">
        <strong>Preparing checks…</strong>
        <small>Waiting for the session to start verification.</small>
      </div> : report && <Summary key={report.id} report={report} />}
      {error && <p role="alert">{error}</p>}
      {report?.state === "ready" && !error && !requested && (outdated
        ? <p role="status" className="check-review">Settings changed. Choose Run again to refresh this report.</p>
        : <Review key={report.id} report={report} busy={busy} approve={approve} />)}
      {!requested && report === undefined && !error && <small>Loading checks…</small>}
      {!requested && report === null && <strong>No checks for this session yet</strong>}
      {!requested && report === null && <small>Say “照旧” or “Run pre-commit checks” in this session. For trusted projects, run <code>aw check --verify</code> in the session shell.</small>}
      {!requested && report !== undefined && report?.state !== "running" && <details className="check-help"
        onToggle={event => { if (event.currentTarget.open) setCustomizing(true); }}>
        <summary>Customize checks</summary>
        {customizing && <React.Suspense fallback={<small>Loading settings…</small>}>
          <CheckSettings api={api} url={path + "/settings" + query} onSave={setConfigRevision} />
        </React.Suspense>}
      </details>}
    </div>
  </div>;
}
