import { apiFetch } from "./gatewayAuth";
import React, { useEffect, useRef, useState } from "react";
import { captureKinds, captureOptions, type Capture, type CaptureCleanup, type CaptureKind, type CapturePage,
  type CaptureSettings, type CaptureSkill, type Task } from "@agent-workbench/protocol";
import "./capture.css";

type Page = CapturePage & { skills: CaptureSkill[] };
const names = { screenshot: "Screenshot", comparison: "Comparison", recording: "Recording" };
const labels = { limitGB: "Storage limit", retentionDays: "Auto cleanup", scale: "PNG resolution", seconds: "Recording length", fps: "Frame rate", videoHeight: "Video resolution" };
const units = { limitGB: " GB", retentionDays: " days", scale: "×", seconds: " s", fps: " FPS", videoHeight: "p" };
const bytes = (size: number) => size >= 1024 ** 3 ? (size / 1024 ** 3).toFixed(2) + " GB" :
  size >= 1024 ** 2 ? (size / 1024 ** 2).toFixed(1) + " MB" : Math.ceil(size / 1024) + " KB";
const when = (item: Capture) => new Date(item.created).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });

async function request(path: string, token: string, method = "GET", body?: unknown, signal?: AbortSignal) {
  const response = await apiFetch(token, "/api/captures" + path, {
    method, signal, cache: "no-store",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
    throw new Error(response.status === 404 && !path.startsWith("/") ? "Capture needs the updated gateway. Restart AW when safe." : info.message || "Could not load capture.");
  }
  return response;
}

// Keep the gateway token out of media URLs, downloads and browser history.
function Media({ item, token, query, full = false }: { item: Capture; token: string; query: string; full?: boolean }) {
  const [src, setSrc] = useState(""), [failed, setFailed] = useState(false), [zoom, setZoom] = useState(false);
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let url = "";
    const controller = new AbortController();
    async function load() {
      try {
        const response = await request("/" + item.id + (full ? "/media" : "/preview") + query, token, "GET", undefined, controller.signal);
        const blob = await response.blob();
        if (!controller.signal.aborted) { url = URL.createObjectURL(blob); setSrc(url); }
      } catch { if (!controller.signal.aborted) setFailed(true); }
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); void load(); }
    });
    observer.observe(element.current!);
    return () => { observer.disconnect(); controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [item.id, token, query, full]);
  const video = item.kind === "recording";
  return <div ref={element} className={full ? "capture-media" : "capture-thumb"}>
    {failed ? "Unavailable" : !src ? "…" : full && video ? <video src={src} controls playsInline /> :
      <img src={src} className={zoom ? "original" : ""} alt={names[item.kind]} />}
    {full && src && <div className="capture-row">
      {!video && <button type="button" className="secondary compact-button" onClick={() => setZoom(!zoom)}>{zoom ? "Fit" : "Actual size"}</button>}
      <a href={src} download={"aw-capture-" + item.id + (video ? ".webm" : ".png")}>Download original</a>
    </div>}
  </div>;
}

function Dialog({ title, children, close }: { title: string; children: React.ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog className="capture-dialog" aria-label={title} ref={ref} onCancel={close} onKeyDown={event => event.stopPropagation()}>
    <div className="capture-row"><strong>{title}</strong><button className="secondary compact-button" type="button" onClick={close}>Close</button></div>
    {children}
  </dialog>;
}

export default function CapturePanel({ token, task, version, insert, close }: {
  token: string; task?: Task; version?: number; insert?: (value: string) => void; close?: () => void;
}) {
  const [page, setPage] = useState<Page>(), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [offset, setOffset] = useState(0), [refresh, setRefresh] = useState(0), [showFiles, setShowFiles] = useState(!!task);
  const [kind, setKind] = useState(""), [before, setBefore] = useState(0), [size, setSize] = useState(false);
  const [selected, setSelected] = useState<Capture>();
  const [plan, setPlan] = useState<{ item?: Capture; cleanup?: CaptureCleanup }>();
  const query = task ? "?taskId=" + encodeURIComponent(task.id) : "";
  const params = new URLSearchParams(query);
  if (kind) params.set("kind", kind);
  if (before) params.set("before", String(before));
  if (size) params.set("sort", "size");
  const filter = "?" + params.toString();
  const reload = () => setRefresh(n => n + 1);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void request(filter + "&offset=" + offset, token, "GET", undefined, controller.signal)
      .then(res => res.json()).then((result: Page) => {
        if (controller.signal.aborted) return;
        if (offset && !result.items.length) setOffset(0);
        setPage(result);
      }).catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [token, filter, offset, version, refresh]);
  async function change(path: string, method: string, body?: object, preview = false) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const response = await request(path, token, method, body);
      if (preview) setPlan({ cleanup: await response.json() });
      else { setPlan(undefined); reload(); }
    } catch (err) { setPlan(undefined); setError(String(err)); }
    finally { setBusy(false); }
  }
  function draft(record: boolean) {
    if (!task) return;
    const prefix = task.backendId === "codex" ? "$aw-capture " : task.backendId === "claude" ? "/aw-capture " : "Use the aw-capture skill. ";
    try { insert?.(prefix + "After verifying the change, " + (record ? "record a short video" : "take a screenshot") + " of the local preview. "); }
    catch (err) { setError(String(err)); }
  }
  const settings = page?.settings, storage = page?.storage;
  const skill = page?.skills[0]?.state;
  return <section className={"capture-panel" + (task ? "" : " settings-section")}>
    <div className="capture-row">
      <h3>{task ? "Session captures" : "Capture"}</h3>
      <button type="button" className="secondary compact-button" disabled={busy} onClick={reload}>Refresh</button>
      {close && <button type="button" aria-label="Close captures" className="secondary compact-button" onClick={close}>×</button>}
    </div>
    {error && <p className="prompt-library-error" role="alert">{error}</p>}
    {!page && !error && <p>Loading captures…</p>}
    {page && settings && storage && <>
      {task ? <>
        {settings.enabled && skill === "installed" ? <>
          <div className="capture-actions"><button type="button" className="secondary" onClick={() => draft(false)}>Screenshot</button>
            <button type="button" className="secondary" onClick={() => draft(true)}>Record video</button></div>
          <small>Insert a request into an empty prompt. Add your task and send when ready.</small>
        </> : <small>{!settings.enabled ? "Capture is off." : "Capture skill · " + skill} See Settings → Capture.</small>}
      </> : <>
        <div className="capture-row"><strong>Built-in skill · aw-capture</strong>
          <button type="button" className="secondary compact-button" disabled={busy || !settings.enabled} onClick={() => change("/repair", "POST")}>Repair</button>
          <button type="button" className="secondary compact-button" aria-pressed={settings.enabled} disabled={busy}
            onClick={() => change("/settings", "PATCH", { enabled: !settings.enabled })}>{settings.enabled ? "On" : "Off"}</button>
        </div>
        <div className="capture-skills">{page.skills.map(entry => <span key={entry.backend} data-state={entry.state}>{entry.backend} · {entry.state}</span>)}</div>
        <small>Repair installs missing copies in personal profiles. Custom files are preserved. Reopen the CLI if it has not detected the skill.</small>
        <div className="capture-options">{(Object.keys(captureOptions) as (keyof typeof captureOptions)[]).map(key =>
          <label key={key}>{labels[key]}<select disabled={busy} value={settings[key]} onChange={event => {
            const next = Number(event.target.value);
            void change("/settings", "PATCH", { [key]: next });
          }}>{captureOptions[key].map(n => <option key={n} value={n}>{n ? n + units[key] : "Off"}</option>)}</select></label>)}</div>
        <small>Auto cleanup deletes unpinned files older than the selected age across all sessions when a new capture starts.</small>
        <div className="capture-row"><strong>Local storage</strong><span>{bytes(storage.used)} / {settings.limitGB} GB</span></div>
        <progress value={storage.used} max={storage.limit} />
        <div className="capture-skills">{captureKinds.map(type => {
          const row = storage.totals.find(t => t.kind === type);
          return <span key={type}>{names[type]}s · {row?.count || 0} · {bytes(row?.bytes ?? 0)}</span>;
        })}</div>
        <button type="button" className="secondary compact-button" aria-expanded={showFiles} onClick={() => setShowFiles(v => !v)}>{showFiles ? "Hide files" : "Manage files"}</button>
      </>}
      {storage.used >= storage.limit * 0.8 && <p role="status">Storage {Math.floor(storage.used * 100 / storage.limit)}% full. Clean up or raise the limit in Settings.</p>}
      {showFiles && <>
        <div className="capture-row capture-filter">
          <select aria-label="Capture type" value={kind} onChange={event => { setKind(event.target.value); setOffset(0); }}>
            <option value="">All types</option>{captureKinds.map(k => <option key={k} value={k}>{names[k]}s</option>)}
          </select>
          <select aria-label="Capture age" defaultValue="0" onChange={event => { const d = +event.target.value; setBefore(d ? Date.now() - d * 86400000 : 0); setOffset(0); }}>
            {[0,7,15,30,90].map(d => <option value={d} key={d}>{d ? "Older than " + d + "d" : "All dates"}</option>)}
          </select>
          <select aria-label="Sort captures" value={size ? "size" : "date"} onChange={event => { setSize(event.target.value === "size"); setOffset(0); }}>
            <option value="date">Newest</option><option value="size">Largest</option>
          </select>
        </div>
        {!page.total && <p className="capture-empty">No captures {task ? "in this session" : "found"}. Saved results appear here.</p>}
        {page.items.map(item => <div className="capture-file" key={item.id}>
          <button className="capture-open" type="button" onClick={() => setSelected(item)}>
            <Media token={token} item={item} query={query} />
            <span><strong>{names[item.kind]}</strong> · {bytes(item.bytes)}
              <small>{when(item)}</small>
              {!task && <small>{item.backend} · {item.session}</small>}</span>
          </button>
          <button className="compact-button secondary" type="button" disabled={busy} aria-pressed={item.pinned}
            onClick={() => change("/" + item.id + query, "PATCH", { pinned: !item.pinned })}>{item.pinned ? "Unpin" : "Pin"}</button>
          <button type="button" className="compact-button secondary" disabled={busy || item.pinned} onClick={() => setPlan({ item })}>Del</button>
        </div>)}
        {!!page.total && <div className="capture-row"><small>{offset + 1}–{offset + page.items.length} of {page.total}</small>
          {offset > 0 && <button className="secondary compact-button" onClick={() => setOffset(offset - 24)}>Previous</button>}
          {offset + page.items.length < page.total && <button className="secondary compact-button" onClick={() => setOffset(offset + 24)}>Next</button>}
          <button className="secondary compact-button" type="button" disabled={busy} onClick={() => change("/cleanup" + filter, "POST", {}, true)}>Clean up</button>
        </div>}
      </>}
    </>}
    {selected && <Dialog title={names[selected.kind] + " · " + selected.width + " × " + selected.height} close={() => setSelected(undefined)}>
      <Media token={token} item={selected} query={query} full />
    </Dialog>}
    {plan && <Dialog title="Confirm deletion" close={() => setPlan(undefined)}>
      <p>{plan.item ? names[plan.item.kind] + " · " + when(plan.item) + " · " + bytes(plan.item.bytes) :
        plan.cleanup!.count + " matching unpinned files · " + bytes(plan.cleanup!.bytes) + (task ? " in this session" : " across all sessions")}</p>
      <p>This permanently deletes the selected media and previews. Pinned files are protected.</p>
      <button type="button" disabled={busy || plan.cleanup?.count === 0} className="danger" onClick={() => plan.item ?
        change("/" + plan.item.id + query, "DELETE", { confirmedId: plan.item.id }) :
        change("/cleanup" + filter, "POST", { revision: plan.cleanup!.revision })}>Delete permanently</button>
    </Dialog>}
  </section>;
}
