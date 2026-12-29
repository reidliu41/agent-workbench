import { Alert, Button } from "@madronis/react";
import { Download } from "lucide-react";
import type React from "react";
import { useState } from "react";
import { apiFetch } from "./auth";

export default function BackupSettings({
  token,
  agent,
}: {
  token: string;
  agent: string;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function download(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    let url = "";
    try {
      const response = await apiFetch(
        `/api/backups/${encodeURIComponent(agent)}`,
        {
          method: "POST",
        },
        token,
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message || "Could not create the backup.");
      }
      const blob = await response.blob();
      url = URL.createObjectURL(blob);
      const disposition = response.headers.get("content-disposition") ?? "";
      const filename =
        /filename="([a-zA-Z0-9_.-]+)"/.exec(disposition)?.[1] ?? "workbench-backup.json";
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      const redactions = Number(response.headers.get("x-backup-redactions") ?? "0");
      const valueLabel = redactions === 1 ? "value was" : "values were";
      setMessage(`Backup ready. ${redactions} sensitive ${valueLabel} redacted.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (url) URL.revokeObjectURL(url);
      setBusy(false);
    }
  }

  return (
    <section aria-label="Backup" className="settings-section backup-settings">
      <header className="backup-heading">
        <h3>Backup</h3>
        <Button
          className="secondary compact-button"
          disabled={busy}
          onClick={() => void download()}
          size="sm"
          variant="secondary"
        >
          <Download aria-hidden="true" size={14} />
          {busy ? "Creating backup…" : "Download backup"}
        </Button>
      </header>
      <p>
        Export local Workbench state and activity history as bounded JSON with sensitive fields
        redacted.
      </p>
      <small>
        The file can contain private session content. Keep it private and do not commit it.
      </small>
      {message ? <p role="status">{message}</p> : null}
      {error ? <Alert description={error} tone="danger" /> : null}
    </section>
  );
}
