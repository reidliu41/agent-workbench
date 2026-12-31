import type { StudyNote } from "@agent-workbench/protocol";
import { Button } from "@madronis/react";
import React, { useEffect, useState } from "react";
import { apiFetch } from "./auth";
import { NoteUpdated } from "./SessionTimestamp";
import "./notes.css";

type Mode = "Preview" | "Edit" | "Raw";
type Phase = "loading" | "saved" | "pending" | "failed" | "conflict";

function markdown(text: string): React.ReactNode[] {
  const blocks: React.ReactNode[] = [];
  let fence = false;
  let code: string[] = [];
  let ordinal = 0;
  for (const line of text.split("\n")) {
    ordinal += 1;
    if (line.startsWith("```") || line.startsWith("~~~")) {
      if (fence) {
        blocks.push(
          <pre className="notes-code" key={`code-${ordinal}-${code.join("\n").slice(0, 40)}`}>
            <code>{code.join("\n")}</code>
          </pre>,
        );
        code = [];
      }
      fence = !fence;
      continue;
    }
    if (fence) {
      code.push(line);
      continue;
    }
    const key = `line-${ordinal}-${line.slice(0, 40)}`;
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const level = Math.min(6, (heading[1] ?? "#").length);
      const HeadingTag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      blocks.push(
        <HeadingTag className={`notes-heading notes-h${level}`} key={key}>
          {heading[2]}
        </HeadingTag>,
      );
    } else if (/^[-*+]\s+/.test(line)) {
      blocks.push(
        <div className="notes-list-item" key={key}>
          {line.replace(/^[-*+]\s+/, "")}
        </div>,
      );
    } else if (/^\d+[.)]\s+/.test(line)) {
      blocks.push(
        <div className="notes-list-item" key={key}>
          {line.replace(/^\d+[.)]\s+/, "")}
        </div>,
      );
    } else if (line.startsWith(">")) {
      blocks.push(<blockquote key={key}>{line.slice(1).trimStart()}</blockquote>);
    } else {
      blocks.push(<p key={key}>{line || "\u00a0"}</p>);
    }
  }
  if (code.length || fence) {
    blocks.push(
      <pre className="notes-code" key={`code-open-${code.join("\n").slice(0, 40)}`}>
        <code>{code.join("\n")}</code>
      </pre>,
    );
  }
  return blocks;
}

// Shared with the pull request workspace, which renders PR descriptions.
export const Preview = React.memo(function Preview({ text }: { text: string }) {
  return <article className="notes-preview">{markdown(text)}</article>;
});

export default function NotesPanel({
  taskId,
  token,
  close,
}: {
  taskId: string;
  token: string;
  close: () => void;
}): React.JSX.Element {
  const [note, setNote] = useState<StudyNote>();
  const [phase, setPhase] = useState<Phase>("loading");
  const [mode, setMode] = useState<Mode>("Preview");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const ready = Boolean(note);

  useEffect(() => {
    void revision;
    const controller = new AbortController();
    setPhase("loading");
    setError("");
    void apiFetch(
      `/api/sessions/${encodeURIComponent(taskId)}/study-note`,
      {
        cache: "no-store",
        signal: controller.signal,
      },
      token,
    )
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not read this note from the Workbench host.");
        return response.json() as Promise<StudyNote>;
      })
      .then((result) => {
        if (controller.signal.aborted) return;
        setNote(result);
        setPhase("saved");
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : String(failure));
          setPhase("failed");
        }
      });
    return () => controller.abort();
  }, [taskId, token, revision]);

  async function save(force = false): Promise<void> {
    if (!note || (phase !== "pending" && !(force && phase === "failed"))) return;
    try {
      const response = await apiFetch(
        `/api/sessions/${encodeURIComponent(taskId)}/study-note`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: note.text, revision: note.revision }),
        },
        token,
      );
      if (response.status === 409) {
        setPhase("conflict");
        setError("The note changed on disk. Copy your draft before reloading it.");
        return;
      }
      if (!response.ok) {
        throw new Error(
          response.status === 413 ? "This note exceeds 8 MiB." : "Could not save this note.",
        );
      }
      const saved = (await response.json()) as StudyNote;
      setNote((current) =>
        current ? { ...current, revision: saved.revision, updatedAt: saved.updatedAt } : current,
      );
      setPhase(note.text === saved.text ? "saved" : "pending");
      setError("");
    } catch (failure) {
      setPhase("failed");
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  return (
    <div className="study-notes">
      <header>
        <div className="note-heading">
          <strong>Notes</strong>
          <NoteUpdated value={note?.updatedAt} />
        </div>
        <fieldset aria-label="Note view" className="notes-modes m-0 border-0 p-0">
          {(["Preview", "Edit", "Raw"] as const).map((view) => (
            <Button
              aria-pressed={mode === view}
              className="secondary compact-button"
              disabled={!ready}
              key={view}
              onClick={() => setMode(view)}
              size="sm"
              variant={mode === view ? "primary" : "secondary"}
            >
              {view}
            </Button>
          ))}
        </fieldset>
        <Button
          aria-label="Close notes panel"
          className="secondary compact-button"
          onClick={close}
          size="sm"
          variant="secondary"
        >
          Close
        </Button>
      </header>
      {error ? (
        <div className="notes-message" role="alert">
          <span>{error}</span>
          <Button
            className="secondary compact-button"
            onClick={() => {
              if (phase === "failed" && note) {
                setPhase("pending");
                void save(true);
              } else {
                setNote(undefined);
                setRevision((value) => value + 1);
              }
            }}
            size="sm"
            variant="secondary"
          >
            {phase === "conflict" ? "Reload" : "Retry"}
          </Button>
        </div>
      ) : null}
      {!ready ? (
        <div className="notes-empty">{phase === "loading" ? "Loading notes…" : ""}</div>
      ) : null}
      {ready && note && mode === "Edit" ? (
        <textarea
          aria-label="Edit Markdown"
          onBlur={() => void save()}
          onChange={(event) => {
            setNote({ ...note, text: event.target.value });
            setPhase("pending");
          }}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              void save();
            }
          }}
          placeholder="Write your notes in Markdown…"
          value={note.text}
        />
      ) : null}
      {ready && note && mode === "Raw" ? (
        <textarea aria-label="Raw Markdown" readOnly value={note.text} />
      ) : null}
      {ready && note && mode === "Preview" ? (
        note.text.trim() ? (
          <article className="notes-preview">{markdown(note.text)}</article>
        ) : (
          <div className="notes-empty">
            <strong>No notes yet</strong>
            <p>Keep Markdown notes for this session.</p>
            <Button
              className="secondary compact-button"
              onClick={() => setMode("Edit")}
              size="sm"
              variant="secondary"
            >
              Write a note
            </Button>
          </div>
        )
      ) : null}
      <footer>
        <span aria-live="polite" title={note?.path}>
          {phase === "pending"
            ? "Unsaved changes"
            : phase === "saved"
              ? "Saved on the Workbench host"
              : "Not saved"}
        </span>
        {phase === "pending" ? (
          <Button
            className="secondary compact-button"
            onClick={() => void save()}
            size="sm"
            variant="secondary"
          >
            Save
          </Button>
        ) : null}
      </footer>
    </div>
  );
}
