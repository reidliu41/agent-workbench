import { apiFetch } from "./gatewayAuth";
import type { BackupProgress } from "@agent-workbench/protocol";
import { collectBrowserData } from "./browserBackup";

type Download = { url: string; filename: string; count: number; size: number; skipped: number };
type Update = { progress?: BackupProgress; download?: Download; message?: string };
export type Meter = { label: string; detail?: string; bytes?: number; total?: number };

export function sizeText(bytes: number) {
  const unit = bytes < 1024 ? 0 : Math.min(3, Math.floor(Math.log2(bytes) / 10));
  return (bytes / 1024 ** unit).toFixed(unit ? 1 : 0) + " " + ["B","KB","MB","GB"][unit];
}

function progressMeter({ stage, source, files, totalFiles, bytes, totalBytes }: BackupProgress): Meter {
  switch (stage) {
    case "scan": return { label: "Finding saved files", detail: totalFiles + " found" };
    case "database": return { label: "Saving " + source + " database" };
    case "compress": return { label: "Compressing · " + source, detail: files + " / " + totalFiles + " files", bytes, total: totalBytes };
    case "finalize": return { label: "Finishing archive", detail: "Adding recovery instructions…" };
  }
}

async function readDownload(response: Response, report: (value: Meter) => void): Promise<Download> {
  if (!response.ok) {
    if (response.status === 413) throw new Error("This browser’s saved data exceeds the 32 MiB export limit.");
    throw new Error((await response.json()).message || "Could not create the backup.");
  }
  // The previous gateway returns just the final JSON object.
  if (response.headers.get("content-type")?.includes("application/json")) return response.json();
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let remainder = "", result: Download | undefined;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const lines = (remainder + value).split("\n");
    remainder = lines.pop()!;
    for (const line of lines) {
      const update: Update = JSON.parse(line);
      if (update.message) throw new Error(update.message);
      if (update.progress) report(progressMeter(update.progress));
      if (update.download) result = update.download;
    }
  }
  if (!result) throw new Error("Backup interrupted. Check your connection and try again.");
  return result;
}

// Only the settings panel subscribes. Leaving Settings keeps the same transfer
// running and returning to it shows the latest progress without a new request.
type State = { meter?: Meter; error?: string; notice?: string };
let state: State = {}, active: AbortController | undefined;
const listeners = new Set<() => void>();
export const downloadState = () => state;
export function observeDownload(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function update(next: State) {
  state = next;
  for (const listener of listeners) listener();
}
export function cancelDownload() { active?.abort(); }

export async function downloadBackup(token: string, agent: string, stamp: string, target?: FileSystemFileHandle) {
  if (active) return;
  active = new AbortController();
  const { signal } = active;
  const report = (meter: Meter) => update({ meter });
  report({ label: "Collecting browser data" });
  try {
    const body = await collectBrowserData();
    signal.throwIfAborted();
    report({ label: "Creating backup" });
    const query = new URLSearchParams({ offset: String(new Date().getTimezoneOffset()), stamp });
    const response = await apiFetch(token, "/api/backups/" + encodeURIComponent(agent) + "?" + query, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body, cache: "no-store", signal,
    });
    const item = await readDownload(response, report);
    signal.throwIfAborted();
    const summary = item.count + " data files · " + sizeText(item.size) +
      (item.skipped ? " · " + item.skipped + " skipped. Check manifest.json." : "");
    if (target) {
      report({ label: "Saving to this device", bytes: 0, total: item.size });
      const file = await fetch(item.url, { signal, cache: "no-store" });
      if (!file.ok || !file.body || !file.headers.get("content-type")?.includes("application/gzip")) {
        throw new Error("Download unavailable. Allow cookies for Workbench and try again.");
      }
      let bytes = 0, nextUpdate = 0;
      const meter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          bytes += chunk.byteLength;
          if (Date.now() >= nextUpdate) {
            report({ label: "Saving to this device", bytes, total: item.size });
            nextUpdate = Date.now() + 250;
          }
          out.enqueue(chunk);
        },
        flush() {
          if (bytes !== item.size) throw new Error("Incomplete download. Please retry.");
        },
      });
      // Only close (commit) the writable stream after the entire transfer.
      const writable = await target.createWritable().catch(async error => {
        await file.body?.cancel();
        throw error;
      });
      await file.body.pipeThrough(meter).pipeTo(writable, { signal });
    } else {
      const link = document.createElement("a");
      link.href = item.url;
      link.download = item.filename;
      document.body.append(link);
      link.click();
      link.remove();
    }
    update({notice: (target ? "Saved · " + target.name : "Download requested · " + item.filename) + " · " + summary});
  } catch (error) {
    update(signal.aborted ? { notice: "Backup cancelled." } :
      { error: error instanceof Error ? error.message : "Backup failed. Please retry." });
  } finally { active = undefined; }
}
