import React, { useState } from "react";
import { useStudyNote } from "./useStudyNote";
import { NoteUpdated } from "./SessionTimestamp";
import { marked, type MarkedToken, type Token } from "marked";
import { copyText } from "./clipboard";
import "./notes.css";

// Render only known Markdown tokens. Pasted HTML stays text, and an image
// becomes a link so opening a note never requests an external resource.
function render(tokens: Token[]): React.ReactNode {
  return tokens.map((token, i) => <React.Fragment key={i}>{renderToken(token as MarkedToken)}</React.Fragment>);
}

function renderToken(token: MarkedToken): React.ReactNode {
  switch (token.type) {
    case "space": case "def": return null;
    case "html": case "escape": return token.text;
    case "text": return token.tokens ? render(token.tokens) : token.text;
    case "paragraph": return <p>{render(token.tokens)}</p>;
    case "heading": return React.createElement("h" + token.depth, null, render(token.tokens));
    case "hr": return <hr />;
    case "br": return <br />;
    case "strong": return <strong>{render(token.tokens)}</strong>;
    case "em": return <em>{render(token.tokens)}</em>;
    case "del": return <del>{render(token.tokens)}</del>;
    case "codespan": return <code>{token.text}</code>;
    case "code": return <pre><code>{token.text}</code></pre>;
    case "blockquote": return <blockquote>{render(token.tokens)}</blockquote>;
    case "list": return token.ordered ? <ol start={Number(token.start)}>{render(token.items)}</ol> : <ul>{render(token.items)}</ul>;
    case "list_item": return <li className={token.task ? "task" : undefined}>{render(token.tokens)}</li>;
    case "checkbox": return <input type="checkbox" disabled checked={token.checked} />;
    case "link": case "image": {
      const label = token.type === "image" ? token.text || token.href : render(token.tokens);
      return /^(https?:\/\/|mailto:)/i.test(token.href)
        ? <a href={token.href} target="_blank" rel="noopener noreferrer">{label}</a> : label;
    }
    case "table": return <div className="notes-table"><table>
      <thead><tr>{token.header.map((cell, i) => <th key={i} style={{textAlign: cell.align ?? "left"}}>{render(cell.tokens)}</th>)}</tr></thead>
      <tbody>{token.rows.map((row, i) => <tr key={i}>{row.map((cell, j) =>
        <td key={j} style={{textAlign: cell.align ?? "left"}}>{render(cell.tokens)}</td>)}</tr>)}</tbody>
    </table></div>;
  }
}

export const Preview = React.memo(function Preview({ text }: { text: string }) {
  try {
    return <article className="notes-preview">{render(marked.lexer(text))}</article>;
  } catch {
    return <p role="alert">Preview unavailable. Open Raw to read the original Markdown.</p>;
  }
});

const modes = ["Preview", "Edit", "Raw"] as const;
type Mode = typeof modes[number];

export default function NotesPanel({ taskId, token, close }: { taskId: string; token: string; close: () => void }) {
  const { state: note, change, save, retry, importLegacy } = useStudyNote(taskId, token);
  const [mode, setMode] = useState<Mode>("Preview");
  const [copy, setCopy] = useState("Copy");
  const ready = !!note.path;

  return <div className="study-notes">
    <header>
      <div className="note-heading">
        <strong>Notes</strong>
        <NoteUpdated value={note.updatedAt} />
      </div>
      <div role="group" aria-label="Note view">
        {modes.map(view => <button key={view} type="button" disabled={!ready} aria-pressed={mode === view}
          onClick={() => { setMode(view); setCopy("Copy"); }}>{view}</button>)}
      </div>
      <button className="secondary compact-button" type="button" aria-label="Close notes panel" onClick={close}>×</button>
    </header>
    {note.legacy && note.phase === "saved" && !note.error && <div className="notes-message">
      <span>A different note is saved in this browser.</span>
      <button type="button" className="secondary compact-button" onClick={importLegacy}>Append browser note</button>
    </div>}
    {note.error && <div className="notes-message" role="alert">
      <span>{note.error}</span>
      <button type="button" className="secondary compact-button" onClick={retry}>{note.phase === "conflict" ? "Reload from disk" : "Retry"}</button>
    </div>}
    {!ready ? <div className="notes-empty">{note.phase === "loading" && "Loading notes…"}</div>
      : mode === "Edit" ? <textarea autoFocus aria-label="Edit Markdown" placeholder="Write your notes in Markdown…"
      value={note.text} onChange={event => { setCopy("Copy"); change(event.target.value); }} onBlur={save}
      onKeyDown={event => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); save(); }
      }} />
      : mode === "Raw" ? <textarea key="raw" aria-label="Raw Markdown" readOnly value={note.text} placeholder="No Markdown yet." />
      : note.text.trim() ? <Preview text={note.text} /> : <div className="notes-empty">
        <svg aria-hidden="true" width="48" height="48" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
          <rect x="9" y="5" width="30" height="38" rx="5" fill="currentColor" fillOpacity=".07"/>
          <path d="M5 14h8M5 24h8M5 34h8M19 15h12m-12 6h8"/>
          <path d="m24 34 2-6 13-13 4 4-13 13z" fill="var(--aw-panel)"/>
        </svg>
        <strong>No notes yet</strong>
        <p>Keep Markdown notes for this session.</p>
        <button type="button" className="compact-button" onClick={() => setMode("Edit")}>Write a note</button>
      </div>}
    <footer>
      <span title={note.path} role="status">{!ready ? "" : note.phase === "pending" ? "Saving…"
        : note.phase !== "saved" ? "Unsaved changes" : note.revision ? "Saved on disk" : "Saves on the Workbench host"}</span>
      {mode === "Raw" && <button type="button" className="secondary compact-button" disabled={!note.text}
        onClick={async () => {
          try { await copyText(note.text); setCopy("Copied"); }
          catch { setCopy("Copy failed"); }
        }}>{copy}</button>}
    </footer>
  </div>;
}
