import { useState } from "react";
import { UPLOAD_AGES, type UploadAge, type UploadCleanupRequest, type UploadCleanupResult, type UploadPreview, type UploadSize } from "@agent-workbench/protocol";
import { ChoiceSelect } from "./ChoiceSelect";
import { LibraryDeleteDialog } from "./LibraryDeleteDialog";
import { sizeText } from "./backupDownload";
import type { Api } from "./pulls/api";
import "./backup.css";

const ageName = (days: UploadAge) => days ? "Older than " + days + (days === 1 ? " day" : " days") : "All ages";
const ages = UPLOAD_AGES.map(days => ({ id: String(days), name: ageName(days) }));
const size = ({ count, bytes }: UploadSize) => count + (count === 1 ? " image" : " images") + " · " + sizeText(bytes);

export default function UploadSettings({ api }: { api: Api }) {
  const [preview, setPreview] = useState<UploadPreview>();
  const [project, setProject] = useState("");
  const [days, setDays] = useState<UploadAge>(30);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const total = preview?.groups[0]?.ages[0];
  const selected = preview?.groups.find(group => group.project === project)?.ages[days];

  async function scan() {
    setBusy(true);
    setError("");
    setNotice("");
    setPreview(undefined);
    try {
      const result = await api<UploadPreview>("/api/uploads/preview", { method: "POST" });
      setProject("");
      setDays(30);
      if (result.groups[0]?.ages[0].count) setPreview(result);
      else setNotice("No uploaded images found.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not scan uploads."); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!preview || !confirm || busy || !selected?.count) return;
    setBusy(true);
    try {
      const request: UploadCleanupRequest = { id: preview.id, project, days, confirm: true };
      const result = await api<UploadCleanupResult>("/api/uploads/cleanup", { method: "POST", body: JSON.stringify(request) });
      setNotice("Deleted " + size(result) + (result.skipped ? ". Changed or unavailable files skipped: " + result.skipped : ""));
    } catch (e) { setError(e instanceof Error ? e.message : "Could not finish cleanup. Scan uploads again."); }
    finally { setConfirm(false); setPreview(undefined); setBusy(false); }
  }

  return <section className="settings-section backup-settings" aria-label="Uploaded screenshots">
    <header>
      <h3>
        <svg viewBox="0 0 18 18" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
          <rect x="1.5" y="2.5" width="15" height="13" rx="2"/><circle cx="6" cy="7" r="1.4"/>
          <path d="m2 13 4-3 2 2 4-5 4 4"/>
        </svg>
        Uploaded screenshots
      </h3>
      <button type="button" className="secondary compact-button" disabled={busy} onClick={scan}>
        {busy && !confirm ? "Scanning…" : preview ? "Rescan" : "Scan uploads"}
      </button>
    </header>
    <p>Review images pasted into sessions, including screenshots. Cleanup keeps session history and Capture files.</p>
    <small><code>~/.agent-workbench/uploads</code>{total && <> · <strong>{size(total)}</strong> in all projects</>}</small>
    {preview && selected && <div className="upload-cleanup">
      <ChoiceSelect label="Upload project" value={project} onChange={setProject}
        choices={preview.groups.map(({ project }) => ({ id: project, name: project || "All projects" }))} />
      <ChoiceSelect label="Image age" value={String(days)} choices={ages} onChange={value => setDays(Number(value) as UploadAge)} />
      <span role="status">{selected.count ? size(selected) : "No matching images"}</span>
      <button className="danger compact-button" type="button" disabled={busy || !selected.count}
        onClick={() => setConfirm(true)}>Delete images…</button>
      {confirm && <LibraryDeleteDialog kind="images" title={size(selected)} busy={busy} onCancel={() => setConfirm(false)} onDelete={remove}>
        <p><strong>{project || "All projects"} · {ageName(days)}</strong></p>
        <p>This permanently deletes the selected uploads from the Workbench machine. Saved messages will keep their text, but links to these images will stop working.</p>
      </LibraryDeleteDialog>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
