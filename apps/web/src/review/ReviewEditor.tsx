import React, { useState } from "react";
import type { ReviewText } from "@agent-workbench/protocol";
import { ChoiceSelect } from "../ChoiceSelect";
import { parseLocation, plain } from "./model";

export function ReviewEditor({
  initial,
  save,
  cancel,
  busy,
  old,
  code,
}: {
  initial: ReviewText;
  save: (item: ReviewText) => void;
  cancel: () => void;
  busy: boolean;
  old?: boolean;
  code?: string;
}) {
  const [value, set] = useState(() => plain(initial));
  const [first, setFirst] = useState(String(initial.start || initial.line || ""));
  const [last, setLast] = useState(initial.start ? String(initial.line) : "");
  const [confirmed, confirm] = useState(false);
  const update = (v: Partial<ReviewText>) => set((prev) => ({ ...prev, ...v }));
  const valid = !!(value.path.trim() && Number(first) > 0 && value.body.trim() && (!last || Number(first) <= Number(last)));
  return (
    <form
      className="rv-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !busy)
          save({
            ...value,
            line: Number(last || first),
            start: last ? Number(first) : undefined,
            path: value.path.trim(),
            title: value.title.trim() || value.body.trim().split("\n")[0]!.slice(0, 72),
          });
      }}
    >
      {old && (
        <label className="rv-row rv-warning">
          <input type="checkbox" required checked={confirmed} onChange={(e) => confirm(e.target.checked)} />I checked this
          location against the new revision.
        </label>
      )}
      <input
        aria-label="Comment title"
        placeholder="Title · optional"
        maxLength={160}
        value={value.title}
        onChange={(e) => update({ title: e.target.value })}
      />
      <input
        aria-label="File path"
        placeholder="File path, src/file.ts:12-14 or GitHub line link"
        value={value.path}
        required
        autoFocus={!value.path}
        onChange={(e) => update({ path: e.target.value })}
        onBlur={(e) => {
          const location = parseLocation(e.target.value);
          if (location.path && location.line) {
            update({ path: location.path });
            setFirst(String(location.start || location.line));
            setLast(location.start ? String(location.line) : "");
          }
        }}
      />
      <div className="rv-range">
        <ChoiceSelect
          label="Diff side"
          value={value.side}
          onChange={(side) => update({ side: side as ReviewText["side"] })}
          choices={[
            { id: "RIGHT", name: "After +" },
            { id: "LEFT", name: "Before −" },
          ]}
        />
        <input
          aria-label="First line"
          type="number"
          placeholder="Line"
          min={1}
          required
          value={first}
          onChange={(e) => setFirst(e.target.value)}
        />
        <input
          aria-label="Last line"
          type="number"
          placeholder="To"
          min={Number(first) || 1}
          value={last}
          onChange={(e) => setLast(e.target.value)}
        />
      </div>
      {code && value.path === initial.path && Number(last || first) === initial.line && value.side === initial.side && (
        <pre>{code}</pre>
      )}
      <textarea
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        aria-label="Review comment"
        autoFocus={!!value.path}
        placeholder="Write a Markdown comment…"
        rows={5}
        value={value.body}
        maxLength={16000}
        required
        onChange={(e) => update({ body: e.target.value })}
      />
      <div className="rv-row rv-end">
        <button type="button" className="secondary" disabled={busy} onClick={cancel}>
          Cancel
        </button>
        <button title="Save draft (Ctrl or ⌘ + Enter)" disabled={!valid || busy || (old && !confirmed)}>
          Save draft
        </button>
      </div>
    </form>
  );
}
