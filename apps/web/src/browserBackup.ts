import { openLibrary } from "./learn/libraryDb";

// Explicitly exclude login tokens, unsent terminal input and unrelated sites' data.
const preferences = new Set([
  "agent-workbench.new-session.tab", "agent-workbench.new-session.right",
  "agent-workbench.note-board-layout", "agent-workbench.sidebar-collapsed", "agent-workbench.answer-line-numbers",
  "agent-workbench.reading-guide", "agent-workbench.trail-color", "agent-workbench.trail-effect",
  "agent-workbench.trail-fade-seconds", "agent-workbench.trail-length-px",
  "agent-workbench.favorite-folders.v1", "agent-workbench.terminal-zoom", "agent-workbench.shell-zoom", "agent-workbench.pr-zoom", "agent-workbench.docs-zoom",
  "agent-workbench.terminal-zoom.mobile", "agent-workbench.shell-zoom.mobile",
  "agent-workbench.pr-state", "agent-workbench.pr-sort", "agent-workbench.pr-filter-order", "agent-workbench.review-prompt",
  "agent-workbench.session-summary-expanded", "agent-workbench.project-terminal-width",
  "agent-workbench-native-backend", "agent-workbench.approvals.codex.v2", "agent-workbench.voice.codex.v1",
]);
function included(key: string) {
  return preferences.has(key) || /^agent-workbench\.(card-details\.v1|study\.notes\.v1|learn\.voice)\./.test(key);
}
const stores = ["rooms", "lessons"] as const;
type Entry = [IDBValidKey, unknown];
type BrowserData = { version: 1; settings: [string, string][]; rooms: Entry[]; lessons: Entry[] };

function library(mode: IDBTransactionMode, use: (tx: IDBTransaction) => void) {
  return new Promise<void>((resolve, reject) => {
    const opening = openLibrary();
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      try {
        const tx = db.transaction([...stores], mode);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        use(tx);
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}

export async function collectBrowserData() {
  const data: BrowserData = { version: 1, settings: [], rooms: [], lessons: [] };
  for (const key of Object.keys(localStorage)) {
    if (included(key)) data.settings.push([key, localStorage.getItem(key) ?? ""]);
  }
  await library("readonly", tx => {
    for (const store of stores) {
      const source = tx.objectStore(store), keys = source.getAllKeys(), values = source.getAll();
      values.onsuccess = () => {
        data[store] = keys.result.map((key, i) => [key, values.result[i]]);
      };
    }
  });
  return JSON.stringify(data);
}

export async function restoreBrowserData(file: File) {
  const data: BrowserData = JSON.parse(await file.text());
  if (data?.version !== 1 || !Array.isArray(data.settings) || !Array.isArray(data.rooms) || !Array.isArray(data.lessons) ||
      data.settings.some(([key, value]) => typeof key !== "string" || !included(key) || typeof value !== "string") ||
      data.rooms.some(([key, value]) => typeof key !== "string" || !value || typeof value !== "object" || !("positions" in value)) ||
      data.lessons.some(([key, value]) => !Array.isArray(key) || key.length !== 2 || !key.every(k => typeof k === "string") ||
        !value || typeof value !== "object" || !("id" in value) || value.id !== key[1] || !("steps" in value) || !Array.isArray(value.steps))) {
    throw new Error("Invalid browser backup.");
  }
  let count = 0;
  await library("readwrite", tx => {
    for (const store of stores) {
      const target = tx.objectStore(store);
      const existing = target.getAllKeys();
      existing.onsuccess = () => {
        const seen = new Set(existing.result.map(key => JSON.stringify(key)));
        for (const [key, value] of data[store]) {
          if (seen.has(JSON.stringify(key))) continue;
          target.add(value, key);
          count++;
        }
      };
    }
  });
  for (const [key, value] of data.settings) {
    if (localStorage.getItem(key) !== null) continue;
    localStorage.setItem(key, value);
    count++;
  }
  return count;
}
