import type { PullRow } from "@agent-workbench/protocol";
import type React from "react";
import { createContext, memo, useContext, useEffect, useState } from "react";

const events = { open: "opened", merged: "merged", closed: "closed" };
const reviews = {
  approved: { label: "Approved", path: "m3 8 3 3 7-7" },
  changes_requested: { label: "Changes requested", path: "M6 3 2 7l4 4M3 7h6a4 4 0 0 1 4 4v2" },
  required: {
    label: "Review required",
    path: "M8 4v4l3 2M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13",
  },
};
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const date = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });
const exact = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "long" });
const Clock = createContext(0);

// One clock per visible list. Only the time labels subscribe, never the diff or terminal.
export function PullClock({ children }: { children: React.ReactNode }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: number | undefined;
    const sync = () => {
      window.clearInterval(timer);
      if (document.hidden) return;
      setNow(Date.now());
      timer = window.setInterval(() => setNow(Date.now()), 60000);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return <Clock.Provider value={now}>{children}</Clock.Provider>;
}

function when(stamp: number, now: number) {
  const minutes = Math.floor((now - stamp) / 60000);
  if (minutes < -1 || minutes >= 30 * 1440) return `on ${date.format(stamp)}`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return relative.format(-minutes, "minute");
  const day = (time: number) =>
    Math.floor((time / 60000 - new Date(time).getTimezoneOffset()) / 1440);
  const days = day(now) - day(stamp);
  return days ? relative.format(-days, "day") : relative.format(-Math.floor(minutes / 60), "hour");
}

function EventTime({
  stamp,
  state,
  value,
}: {
  stamp: number;
  state: PullRow["state"];
  value?: string;
}) {
  const now = useContext(Clock);
  return (
    <time dateTime={value} title={exact.format(stamp)}>
      {events[state]} {when(stamp, now)}
    </time>
  );
}

export const PullMetadata = memo(function PullMetadata({ item }: { item: PullRow }) {
  const stamp = Date.parse(item.eventAt ?? "");
  const review = item.review && reviews[item.review];
  return (
    <small className="pr-row-meta">
      <span className="pr-byline">
        <code>#{item.number}</code>
        {item.author && (
          <span className="pr-author" title={`PR author · ${item.author}`}>
            by <b>{item.author}</b>
          </span>
        )}
      </span>
      {Number.isFinite(stamp) && (
        <EventTime stamp={stamp} state={item.state} value={item.eventAt} />
      )}
      {review && (
        <span className="pr-review" data-review={item.review}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={review.path} />
          </svg>
          {review.label}
        </span>
      )}
    </small>
  );
});
