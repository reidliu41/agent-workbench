import React from "react";

type Line = { number: number; text: string };
type Row = { before?: Line; after?: Line; header?: string };

// GitHub patches omit file headers. Never align edits across context lines
// or hunk boundaries. Keep unmatched additions and removals on their own side.
export function diffRows(patch: string, split: boolean): Row[] {
  const rows: Row[] = [];
  let oldLine = 0,
    newLine = 0;
  let removed: Line[] = [],
    added: Line[] = [];
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++)
      rows.push({ before: removed[i], after: added[i] });
    removed = [];
    added = [];
  }
  for (const text of patch.split("\n")) {
    if (text.startsWith("-")) {
      if (added.length) flush();
      const line = { number: oldLine++, text };
      if (split) removed.push(line);
      else rows.push({ before: line });
    } else if (text.startsWith("+")) {
      const line = { number: newLine++, text };
      if (split) added.push(line);
      else rows.push({ after: line });
    } else {
      if (removed.length || added.length) flush();
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
      }
      if (text.startsWith(" "))
        rows.push({ before: { number: oldLine++, text }, after: { number: newLine++, text } });
      else if (text) rows.push({ header: text });
    }
  }
  flush();
  return rows;
}

export const Diff = React.memo(function Diff({ patch, split }: { patch: string; split: boolean }) {
  // Key rows by their content: each side numbers its lines, but headers such
  // as "new file mode 100644" can repeat inside one patch, so identical rows
  // get an occurrence suffix instead of the array index.
  const seen = new Map<string, number>();
  const keyOf = (row: Row) => {
    const base = row.header ?? `${row.before?.number}:${row.after?.number}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base}~${count}` : base;
  };
  return (
    <div className="pr-patch" data-split={split}>
      {split && (
        <div className="pr-diff-labels">
          <span>Before</span>
          <span>After</span>
        </div>
      )}
      {diffRows(patch, split).map((row) => {
        const { before, after, header } = row;
        if (header)
          return (
            <div key={keyOf(row)} className="pr-hunk">
              {header}
            </div>
          );
        const line = before ?? after;
        return (
          <div key={keyOf(row)} className="pr-line" data-kind={split ? undefined : line?.text[0]}>
            <span className="pr-line-number" data-kind={before?.text[0]}>
              {before?.number}
            </span>
            {split && <span data-kind={before?.text[0]}>{before?.text}</span>}
            <span className="pr-line-number" data-kind={after?.text[0]}>
              {after?.number}
            </span>
            {split ? (
              <span data-kind={after?.text[0]}>{after?.text}</span>
            ) : (
              <span>{line?.text}</span>
            )}
          </div>
        );
      })}
    </div>
  );
});
