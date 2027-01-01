import { apiFetch } from "./gatewayAuth";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { StudyNote } from "@agent-workbench/protocol";

type NoteState = StudyNote & {
  phase: "loading" | "unavailable" | "saved" | "pending" | "failed" | "conflict";
  error?: string;
  legacy?: string;
};

// A save can outlive the panel. Reuse only in-flight or unsaved edits on
// quick reopen. Clean notes are always read from the Workbench machine.
const drafts = new Map<string, ReturnType<typeof createNote>>();

function warnIfUnsaved(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

function createNote(taskId: string, token: string, id: string) {
  const draftKey = taskId + "/" + id;
  const url = "/api/sessions/" + encodeURIComponent(taskId) + (id === "main" ? "/study-note" : "/study-notes/" + id);
  const oldKey = "agent-workbench.study.notes.v1." + taskId;
  const listeners = new Set<() => void>();
  let state: NoteState = { text: "", revision: null, path: "", phase: "loading" };
  let timer: number | undefined;
  let reading = false, writing = false;

  function update(next: NoteState) {
    state = next;
    if (next.phase === "pending") {
      if (!drafts.size) window.addEventListener("beforeunload", warnIfUnsaved);
      drafts.set(draftKey, note);
    } else if (next.phase === "saved" && drafts.get(draftKey) === note) {
      drafts.delete(draftKey);
      if (!drafts.size) window.removeEventListener("beforeunload", warnIfUnsaved);
    }
    for (const notify of listeners) notify();
  }

  // The previous release used localStorage. Never overwrite a different
  // file or remove a browser copy before its contents are on disk.
  function removeLegacy(text: string) {
    try { if (localStorage.getItem(oldKey) === text) localStorage.removeItem(oldKey); }
    catch { /* Browser storage may be disabled. */ }
  }

  async function load() {
    if (reading || writing) return;
    const before = state;
    reading = true;
    try {
      const result = await apiFetch(token, url, { signal: AbortSignal.timeout(15000) });
      if (!result.ok) throw new Error(result.status === 404 ? "Notes unavailable. Check the session or restart the updated Workbench." : "Could not read the note from disk.");
      const file: StudyNote = await result.json();
      if (state !== before) return; // The user started typing during refresh.
      let legacy: string | undefined;
      try { if (id === "main") legacy = localStorage.getItem(oldKey) || undefined; } catch { /* No legacy storage. */ }
      if (legacy && file.text === legacy) { removeLegacy(legacy); legacy = undefined; }
      update({ ...file, phase: "saved", legacy });
      if (legacy && file.revision === null) importLegacy();
    } catch (error) {
      if (state !== before) return;
      const message = error instanceof Error ? error.message : "Could not load notes.";
      update({ ...state, phase: state.path ? state.phase : "unavailable", error: message });
    } finally { reading = false; }
  }

  function change(text: string) {
    if (state.phase === "conflict") { update({ ...state, text }); return; }
    update({ ...state, text, phase: "pending", error: undefined });
    window.clearTimeout(timer);
    timer = window.setTimeout(save, 450);
  }

  function importLegacy() {
    if (!state.legacy) return;
    change(state.text ? state.text + "\n\n" + state.legacy : state.legacy);
    save();
  }

  async function save() {
    window.clearTimeout(timer);
    if (writing || state.phase !== "pending") return;
    writing = true;
    try {
      // Coalesce edits made while waiting for the previous file revision.
      while (state.phase === "pending") {
        const { text, revision, legacy } = state;
        const body = JSON.stringify({ text, revision });
        const result = await apiFetch(token, url, {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body, keepalive: body.length < 20000, signal: AbortSignal.timeout(15000),
        });
        if (result.status === 409) {
          update({ ...state, phase: "conflict", error: "The file changed. Copy your draft before reloading." });
          return;
        }
        if (!result.ok) throw new Error(result.status === 413 ? "Note too large." : "Save failed.");
        const saved: Pick<StudyNote, "revision" | "updatedAt"> = await result.json();
        const imported = legacy && (text === legacy || text.endsWith("\n\n" + legacy));
        if (imported) removeLegacy(legacy);
        update({ ...state, revision: saved.revision, updatedAt: saved.updatedAt, legacy: imported ? undefined : state.legacy,
          phase: text === state.text ? "saved" : "pending" });
      }
    } catch (error) {
      update({ ...state, phase: "failed", error: error instanceof Error ? error.message : "Save failed." });
    } finally { writing = false; }
  }

  function retry() {
    if (state.phase === "failed") {
      update({ ...state, phase: "pending", error: undefined });
      save();
    } else if (state.phase !== "conflict" || window.confirm("Discard this draft and load the note from disk?")) {
      void load();
    }
  }

  const note = {
    token, change, save, retry, importLegacy,
    snapshot: () => state,
    subscribe(notify: () => void) { listeners.add(notify); return () => { listeners.delete(notify); }; },
    refresh() { if (state.phase === "saved" || state.phase === "loading") void load(); },
  };
  return note;
}

export function useStudyNote(taskId: string, token: string, id: string) {
  const note = useMemo(() => {
    const draft = drafts.get(taskId + "/" + id);
    return draft?.token === token ? draft : createNote(taskId, token, id);
  }, [taskId, token, id]);
  const state = useSyncExternalStore(note.subscribe, note.snapshot);
  useEffect(() => {
    note.refresh();
    const visibility = () => { if (document.hidden) note.save(); else note.refresh(); };
    window.addEventListener("pagehide", note.save);
    window.addEventListener("focus", note.refresh);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pagehide", note.save);
      window.removeEventListener("focus", note.refresh);
      document.removeEventListener("visibilitychange", visibility);
      note.save();
    };
  }, [note]);
  return { state, ...note };
}
