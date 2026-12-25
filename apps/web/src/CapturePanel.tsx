import {
  type Capture,
  type CaptureCleanup,
  type CaptureKind,
  type CapturePage,
  type CaptureSkill,
  captureKinds,
  captureOptions,
  type Task,
} from "@agent-workbench/protocol";
import { Alert, Badge, Button } from "@madronis/react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "./auth";
import "./capture.css";

type Page = CapturePage & { skills: CaptureSkill[] };
const names: Record<CaptureKind, string> = {
  screenshot: "Screenshot",
  comparison: "Comparison",
  recording: "Recording",
};
const labels = {
  limitGB: "Storage limit",
  retentionDays: "Auto cleanup",
  scale: "PNG resolution",
  seconds: "Recording length",
  fps: "Frame rate",
  videoHeight: "Video resolution",
};
const units = {
  limitGB: " GB",
  retentionDays: " days",
  scale: "x",
  seconds: " s",
  fps: " FPS",
  videoHeight: "p",
};

function bytes(size: number): string {
  if (size >= 1024 ** 3) return `${(size / 1024 ** 3).toFixed(2)} GB`;
  if (size >= 1024 ** 2) return `${(size / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(size / 1024)} KB`;
}

async function request(
  path: string,
  token: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const response = await apiFetch(
    `/api/captures${path}`,
    {
      method,
      signal,
      cache: "no-store",
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    },
    token,
  );
  if (!response.ok) {
    const info = (await response.json().catch(() => ({}))) as { message?: string };
    throw new Error(info.message || "Could not complete the capture request.");
  }
  return response;
}

function Media({
  item,
  token,
  query,
  full = false,
}: {
  item: Capture;
  token: string;
  query: string;
  full?: boolean;
}): React.JSX.Element {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let url = "";
    void request(
      `/${item.id}${full ? "/media" : "/preview"}${query}`,
      token,
      "GET",
      undefined,
      controller.signal,
    )
      .then((response) => response.blob())
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [item.id, token, query, full]);
  const video = item.kind === "recording";
  return (
    <div className={full ? "capture-media" : "capture-thumb"}>
      {failed ? (
        "Unavailable"
      ) : !src ? (
        "Loading…"
      ) : full && video ? (
        <video controls playsInline src={src}>
          <track kind="captions" />
        </video>
      ) : (
        <img alt={names[item.kind]} className={zoom ? "original" : ""} src={src} />
      )}
      {full && src ? (
        <div className="capture-row">
          {!video ? (
            <Button
              className="secondary compact-button"
              onClick={() => setZoom((value) => !value)}
              size="sm"
              variant="secondary"
            >
              {zoom ? "Fit" : "Actual size"}
            </Button>
          ) : null}
          <a download={`aw-capture-${item.id}${video ? ".webm" : ".png"}`} href={src}>
            Download original
          </a>
        </div>
      ) : null}
    </div>
  );
}

function Dialog({
  title,
  children,
  close,
}: {
  title: string;
  children: React.ReactNode;
  close: () => void;
}): React.JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog aria-label={title} className="capture-dialog" onCancel={close} ref={ref}>
      <div className="capture-row">
        <strong>{title}</strong>
        <Button className="secondary compact-button" onClick={close} size="sm" variant="secondary">
          Close
        </Button>
      </div>
      {children}
    </dialog>
  );
}

export default function CapturePanel({
  token,
  task,
  version = 0,
  insert,
  close,
}: {
  token: string;
  task?: Task;
  version?: number;
  insert?: (value: string) => void;
  close?: () => void;
}): React.JSX.Element {
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [showFiles, setShowFiles] = useState(Boolean(task));
  const [kind, setKind] = useState("");
  const [before, setBefore] = useState(0);
  const [size, setSize] = useState(false);
  const [selected, setSelected] = useState<Capture>();
  const [plan, setPlan] = useState<{ item?: Capture; cleanup?: CaptureCleanup }>();
  const query = task ? `?taskId=${encodeURIComponent(task.id)}` : "";
  const filter = useMemo(() => {
    const params = new URLSearchParams(query);
    if (kind) params.set("kind", kind);
    if (before) params.set("before", String(before));
    if (size) params.set("sort", "size");
    return `?${params.toString()}`;
  }, [query, kind, before, size]);
  const reload = () => setRefresh((value) => value + 1);

  useEffect(() => {
    void version;
    void refresh;
    const controller = new AbortController();
    setError("");
    void request(`${filter}&offset=${offset}`, token, "GET", undefined, controller.signal)
      .then((response) => response.json() as Promise<Page>)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (offset && !result.items.length) setOffset(0);
        setPage(result);
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : String(failure));
      });
    return () => controller.abort();
  }, [token, filter, offset, version, refresh]);

  async function change(
    path: string,
    method: string,
    body?: object,
    preview = false,
  ): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await request(path, token, method, body);
      if (preview) setPlan({ cleanup: (await response.json()) as CaptureCleanup });
      else {
        setPlan(undefined);
        reload();
      }
    } catch (failure) {
      setPlan(undefined);
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  function draft(record: boolean): void {
    if (!task) return;
    const prefix = task.backendId === "codex" ? "$aw-capture " : "/aw-capture ";
    try {
      const action = record ? "record a short video" : "take a screenshot";
      insert?.(`${prefix}After verifying the change, ${action} of the local preview. `);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  const settings = page?.settings;
  const storage = page?.storage;
  const skill = task
    ? page?.skills.find((item) => item.backend === task.backendId)?.state
    : undefined;
  return (
    <section className={`capture-panel${task ? "" : " settings-section"}`}>
      <div className="capture-row">
        <h3>{task ? "Session captures" : "Capture"}</h3>
        <Button
          className="secondary compact-button"
          disabled={busy}
          onClick={reload}
          size="sm"
          variant="secondary"
        >
          Refresh
        </Button>
        {close ? (
          <Button
            aria-label="Close captures"
            className="secondary compact-button"
            onClick={close}
            size="sm"
            variant="secondary"
          >
            Close
          </Button>
        ) : null}
      </div>
      {error ? <Alert description={error} tone="danger" /> : null}
      {!page && !error ? <p>Loading captures…</p> : null}
      {page && settings && storage ? (
        <>
          {task ? (
            settings.enabled && skill === "installed" ? (
              <>
                <div className="capture-actions">
                  <Button
                    className="secondary"
                    onClick={() => draft(false)}
                    size="sm"
                    variant="secondary"
                  >
                    Screenshot
                  </Button>
                  <Button
                    className="secondary"
                    onClick={() => draft(true)}
                    size="sm"
                    variant="secondary"
                  >
                    Record video
                  </Button>
                </div>
                <small>
                  Insert a request into an empty prompt. Review it, add your task, then send.
                </small>
              </>
            ) : (
              <small>
                {!settings.enabled ? "Capture is off." : `Capture skill: ${skill ?? "unknown"}.`}{" "}
                Manage Capture in Settings.
              </small>
            )
          ) : (
            <>
              <div className="capture-row">
                <strong>Built-in skill: aw-capture</strong>
                <Button
                  className="secondary compact-button"
                  disabled={busy || !settings.enabled}
                  onClick={() => void change("/repair", "POST")}
                  size="sm"
                  variant="secondary"
                >
                  Repair
                </Button>
                <Button
                  aria-pressed={settings.enabled}
                  className="secondary compact-button"
                  disabled={busy}
                  onClick={() => void change("/settings", "PATCH", { enabled: !settings.enabled })}
                  size="sm"
                  variant="secondary"
                >
                  {settings.enabled ? "On" : "Off"}
                </Button>
              </div>
              <div className="capture-skills">
                {page.skills.map((entry) => (
                  <Badge key={entry.backend} tone={entry.state === "installed" ? "ok" : "neutral"}>
                    {entry.backend}: {entry.state}
                  </Badge>
                ))}
              </div>
              <small>Repair installs missing managed copies. Custom files are preserved.</small>
              <div className="capture-options">
                {(Object.keys(captureOptions) as (keyof typeof captureOptions)[]).map((key) => (
                  <label key={key}>
                    {labels[key]}
                    <select
                      disabled={busy}
                      onChange={(event) => {
                        const next = Number(event.target.value);
                        void change("/settings", "PATCH", { [key]: next });
                      }}
                      value={settings[key]}
                    >
                      {captureOptions[key].map((value) => (
                        <option key={value} value={value}>
                          {value ? `${value}${units[key]}` : "Off"}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <div className="capture-row">
                <strong>Local storage</strong>
                <span>
                  {bytes(storage.used)} / {settings.limitGB} GB
                </span>
              </div>
              <progress
                aria-label="Capture storage usage"
                max={storage.limit}
                value={storage.used}
              />
              <Button
                aria-expanded={showFiles}
                className="secondary compact-button"
                onClick={() => setShowFiles((value) => !value)}
                size="sm"
                variant="secondary"
              >
                {showFiles ? "Hide files" : "Manage files"}
              </Button>
            </>
          )}
          {storage.used >= storage.limit * 0.8 ? (
            <p role="status">
              Storage {Math.floor((storage.used * 100) / storage.limit)}% full. Clean up or raise
              the limit in Settings.
            </p>
          ) : null}
          {showFiles ? (
            <>
              <div className="capture-row capture-filter">
                <select
                  aria-label="Capture type"
                  onChange={(event) => {
                    setKind(event.target.value);
                    setOffset(0);
                  }}
                  value={kind}
                >
                  <option value="">All types</option>
                  {captureKinds.map((value) => (
                    <option key={value} value={value}>
                      {names[value]}s
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Capture age"
                  onChange={(event) => {
                    const days = Number(event.target.value);
                    setBefore(days ? Date.now() - days * 86_400_000 : 0);
                    setOffset(0);
                  }}
                  value={before ? String(Math.round((Date.now() - before) / 86_400_000)) : "0"}
                >
                  {[0, 7, 15, 30, 90].map((days) => (
                    <option key={days} value={days}>
                      {days ? `Older than ${days}d` : "All dates"}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Sort captures"
                  onChange={(event) => {
                    setSize(event.target.value === "size");
                    setOffset(0);
                  }}
                  value={size ? "size" : "date"}
                >
                  <option value="date">Newest</option>
                  <option value="size">Largest</option>
                </select>
              </div>
              {!page.total ? (
                <p className="capture-empty">No captures {task ? "in this session" : "found"}.</p>
              ) : null}
              {page.items.map((item) => (
                <div className="capture-file" key={item.id}>
                  <button className="capture-open" onClick={() => setSelected(item)} type="button">
                    <Media item={item} query={query} token={token} />
                    <span>
                      <strong>{names[item.kind]}</strong> · {bytes(item.bytes)}
                      <small>{new Date(item.created).toLocaleString()}</small>
                      {!task ? (
                        <small>
                          {item.backend}: {item.session}
                        </small>
                      ) : null}
                    </span>
                  </button>
                  <Button
                    aria-pressed={item.pinned}
                    className="secondary compact-button"
                    disabled={busy}
                    onClick={() =>
                      void change(`/${item.id}${query}`, "PATCH", { pinned: !item.pinned })
                    }
                    size="sm"
                    variant="secondary"
                  >
                    {item.pinned ? "Unpin" : "Pin"}
                  </Button>
                  <Button
                    className="secondary compact-button"
                    disabled={busy || item.pinned}
                    onClick={() => setPlan({ item })}
                    size="sm"
                    variant="secondary"
                  >
                    Delete
                  </Button>
                </div>
              ))}
              {page.total ? (
                <div className="capture-row">
                  <small>
                    {offset + 1}-{offset + page.items.length} of {page.total}
                  </small>
                  {offset > 0 ? (
                    <Button
                      className="secondary compact-button"
                      onClick={() => setOffset(Math.max(0, offset - 24))}
                      size="sm"
                      variant="secondary"
                    >
                      Previous
                    </Button>
                  ) : null}
                  {offset + page.items.length < page.total ? (
                    <Button
                      className="secondary compact-button"
                      onClick={() => setOffset(offset + 24)}
                      size="sm"
                      variant="secondary"
                    >
                      Next
                    </Button>
                  ) : null}
                  <Button
                    className="secondary compact-button"
                    disabled={busy}
                    onClick={() => void change(`/cleanup${filter}`, "POST", {}, true)}
                    size="sm"
                    variant="secondary"
                  >
                    Clean up
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
      {selected ? (
        <Dialog
          close={() => setSelected(undefined)}
          title={`${names[selected.kind]}: ${selected.width} x ${selected.height}`}
        >
          <Media full item={selected} query={query} token={token} />
        </Dialog>
      ) : null}
      {plan ? (
        <Dialog close={() => setPlan(undefined)} title="Confirm deletion">
          <p>
            {plan.item
              ? `${names[plan.item.kind]}: ${bytes(plan.item.bytes)}`
              : `${plan.cleanup?.count ?? 0} matching unpinned files: ${bytes(
                  plan.cleanup?.bytes ?? 0,
                )}`}
          </p>
          <p>
            This permanently deletes the selected media and previews. Pinned files are protected.
          </p>
          <Button
            className="danger"
            disabled={busy || plan.cleanup?.count === 0}
            onClick={() =>
              void (plan.item
                ? change(`/${plan.item.id}${query}`, "DELETE", { confirmedId: plan.item.id })
                : change(`/cleanup${filter}`, "POST", { revision: plan.cleanup?.revision }))
            }
            size="sm"
            variant="danger"
          >
            Delete permanently
          </Button>
        </Dialog>
      ) : null}
    </section>
  );
}
