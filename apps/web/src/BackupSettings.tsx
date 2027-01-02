import { useRef, useState, useSyncExternalStore } from "react";
import { restoreBrowserData } from "./browserBackup";
import { cancelDownload, downloadBackup, downloadState, observeDownload, sizeText, type Meter } from "./backupDownload";
import "./backup.css";

type SaveWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string; id: string }) => Promise<FileSystemFileHandle>;
};

function archiveName(agent: string, stamp: string) {
  return (agent === "brainstorm-mix" ? "mix" : agent) + "-" + stamp + ".tar.gz";
}

function localTimestamp() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/[T:]/g, "-");
}

function Progress({ meter }: { meter: Meter }) {
  const { label, detail, bytes, total } = meter;
  const percent = bytes !== undefined && total ? Math.min(99, Math.floor(100 * bytes / total)) : undefined;
  return <div className="backup-progress">
    <div><strong>{label}</strong>{percent !== undefined && <strong>{percent}%</strong>}</div>
    <progress aria-label={label} max={100} value={percent} />
    <div>{detail && <small>{detail}</small>}{bytes !== undefined && total !== undefined &&
      <small>{sizeText(bytes)} / {sizeText(total)}</small>}</div>
  </div>;
}

export default function BackupSettings({ token, agent, enabled, live }: { token: string; agent: string; enabled: boolean; live: boolean }) {
  const picker = useRef<HTMLInputElement>(null);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const transfer = useSyncExternalStore(observeDownload, downloadState);

  async function chooseLocation() {
    const time = localTimestamp();
    const host = window as SaveWindow;
    let target: FileSystemFileHandle | undefined;
    if (host.isSecureContext && typeof host.showSaveFilePicker === "function") {
      // Ask during the click while the browser still has user activation.
      // The selected device path stays with the browser.
      try {
        target = await host.showSaveFilePicker({ id: "aw-backup", suggestedName: archiveName(agent, time) });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        // A browser policy can block the picker even on HTTPS.
        if (!(error instanceof DOMException && error.name === "SecurityError")) {
          setError("Could not open the save dialog. Please try again.");
          return;
        }
      }
    }
    setError("");
    setNotice("");
    void downloadBackup(token, agent, time, target);
  }

  async function restore(file: File) {
    setRestoring(true);
    setError("");
    setNotice("");
    try {
      const count = await restoreBrowserData(file);
      setNotice(count ? "Restored " + count + " missing browser entries. Refresh to apply." : "No missing entries. Existing browser data was kept.");
    } catch { setError("Could not restore browser data. Check browser.json and available browser storage."); }
    finally { setRestoring(false); }
  }

  return <section className="settings-section backup-settings" aria-label="Backup">
    <header>
      <h3>
        <svg viewBox="0 0 18 18" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
          <rect x="1.5" y="2.5" width="15" height="3.5" rx="1"/><path d="M3 6v9h12V6M7 9h4"/>
        </svg>
        Backup
      </h3>
      <button type="button" className={transfer.meter ? "secondary compact-button" : "compact-button"}
        disabled={!enabled || restoring} onClick={transfer.meter ? cancelDownload : chooseLocation}>
        {!transfer.meter && <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2v8m-3-3 3 3 3-3M2 10v3h12v-3"/>
        </svg>}
        {transfer.meter ? "Cancel backup" : "Download backup"}
      </button>
    </header>
    <p>Save sessions from all agents, activity history, Mix, PR tags, links and cache, Note Board, Study notes, Docs, prompts, commands, personal skill definitions, uploaded images, captures and settings. Includes Learn data and preferences from this browser.</p>
    <small><strong>Unencrypted archive.</strong> Keep it private. Login files and project folders are excluded.</small>
    <div className="backup-help">
      <button type="button" className="secondary compact-button" disabled={!!transfer.meter || restoring} onClick={() => picker.current?.click()}>
        {restoring ? "Restoring…" : "Restore browser data"}
      </button>
      <input hidden ref={picker} type="file" accept=".json" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void restore(file);
      }}/>
      <small>See <code>RESTORE.md</code> in the archive. Choose <code>browser.json</code> to add missing browser entries only.</small>
    </div>
    {!enabled && <p>Restart the Workbench gateway to enable backups.</p>}
    {enabled && !live && <p>Backups work with this gateway. Restart Workbench when idle to enable live progress.</p>}
    {transfer.meter ? <Progress meter={transfer.meter} /> :
      error || notice ? <p role={error ? "alert" : "status"}>{error || notice}</p> :
      (transfer.error || transfer.notice) && <p role={transfer.error ? "alert" : "status"}>{transfer.error || transfer.notice}</p>}
  </section>;
}
