import type React from "react";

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
