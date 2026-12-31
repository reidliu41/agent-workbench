import React from "react";

const compact = new Intl.DateTimeFormat(undefined, {
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  month: "short",
});
const full = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "long" });

/** All card views show the same native session update time in browser local time. */
export function SessionTimestamp({
  value,
  className,
}: {
  value: string;
  className?: string;
}): React.JSX.Element {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    return (
      <span className={className} title="Update time unavailable">
        —
      </span>
    );
  }
  return (
    <time className={className} dateTime={value} title={`Last updated: ${full.format(timestamp)}`}>
      {compact.format(timestamp)}
    </time>
  );
}

/** Shows when a note file was last written, in the device's local time. */
export const NoteUpdated = React.memo(function NoteUpdated({
  value,
}: {
  value?: string;
}): React.JSX.Element | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return null;
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  return (
    <time dateTime={value}>
      Updated: {day} {pad(date.getHours())}:{pad(date.getMinutes())}
    </time>
  );
});
