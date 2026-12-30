import type { PullEntry } from "@agent-workbench/protocol";
import { useState } from "react";
import { Preview } from "../NotesPanel";
import "./checks.css";

// Preserve the source order within each group, including repeated job names.
const groups = [
  "Failed",
  "Action needed",
  "Active",
  "Passed",
  "Skipped",
  "Cancelled",
  "Other",
] as const;
type Group = (typeof groups)[number];
const icons: Record<Group, string> = {
  Failed: "M7 7l6 6m0-6-6 6",
  "Action needed": "M10 5.8v5m0 3v.2",
  Active: "M10 5.5V10l3 2",
  Passed: "M5.8 10l2.9 3 5.7-6",
  Skipped: "M6.5 10h7",
  Cancelled: "M4.5 15.5l11-11",
  Other: "M10 9.5V14m0-8v.2",
};

function groupFor(status: string): Group {
  switch (status) {
    case "failure":
    case "error":
    case "timed_out":
    case "startup_failure":
      return "Failed";
    case "action_required":
      return "Action needed";
    case "queued":
    case "requested":
    case "in_progress":
    case "pending":
    case "waiting":
      return "Active";
    case "success":
      return "Passed";
    case "skipped":
      return "Skipped";
    case "cancelled":
      return "Cancelled";
    default:
      return "Other";
  }
}

function CheckRow({
  entry,
  group,
  format,
}: {
  entry: PullEntry;
  group: Group;
  format: Intl.DateTimeFormat;
}) {
  const status = entry.status?.replaceAll("_", " ") || "unknown";
  const label =
    status === "success" || status === "failure"
      ? group
      : status.charAt(0).toUpperCase() + status.slice(1);
  const date = entry.date && new Date(entry.date);
  const note = entry.text?.trim();
  const link = entry.url && /^https:\/\//i.test(entry.url) ? entry.url : undefined;
  const Row = link ? "a" : "div";
  return (
    <li data-ci={group}>
      <Row className="pr-ci-row" {...(link && { href: link, target: "_blank", rel: "noreferrer" })}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="8" />
          <path d={icons[group]} />
        </svg>
        <span className="pr-ci-name">{entry.name}</span>
        <span className="pr-ci-meta">
          <span className="pr-ci-status">{label}</span>
          {date && Number.isFinite(date.getTime()) && (
            <time dateTime={entry.date} title={date.toLocaleString()}>
              {format.format(date)}
            </time>
          )}
        </span>
        {link && (
          <span className="pr-ci-open" aria-hidden="true">
            ↗
          </span>
        )}
      </Row>
      {note && note !== entry.name.trim() && <Preview text={note} />}
    </li>
  );
}

export function CheckList({
  title,
  items,
  more,
}: {
  title: string;
  items: PullEntry[];
  more: boolean;
}) {
  const [filter, setFilter] = useState<Group | "All">("All");
  const [format] = useState(
    () =>
      new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
  );
  const buckets = new Map<Group, PullEntry[]>();
  for (const entry of items) {
    const group = groupFor(entry.status ?? "");
    const rows = buckets.get(group);
    if (rows) rows.push(entry);
    else buckets.set(group, [entry]);
  }
  const present = groups.filter((group) => buckets.has(group));
  const current = filter !== "All" && !buckets.has(filter) ? "All" : filter;
  // Key rows by their content: a rerun can repeat a job name inside one
  // group, so identical rows get an occurrence suffix instead of an index.
  const seen = new Map<string, number>();
  const keyOf = (group: Group, entry: PullEntry) => {
    const base = [group, entry.name, entry.status, entry.date, entry.url].join(":");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base}~${count}` : base;
  };
  return (
    <div className="pr-ci">
      <header>
        <h4>{title}</h4>
        <fieldset aria-label={`Filter ${title.toLowerCase()}`}>
          {(["All", ...present] as const).map((group) => (
            <button
              key={group}
              type="button"
              data-ci={group}
              aria-pressed={current === group}
              onClick={() => setFilter(group)}
            >
              {group}{" "}
              <b>
                {group === "All" ? items.length + (more ? "+" : "") : buckets.get(group)?.length}
              </b>
            </button>
          ))}
        </fieldset>
      </header>
      <div className="pr-ci-bar" aria-hidden="true">
        {present.map((group) => (
          <span key={group} data-ci={group} style={{ flexGrow: buckets.get(group)?.length }} />
        ))}
      </div>
      <ul aria-label={title}>
        {present.map(
          (group) =>
            (current === "All" || current === group) &&
            buckets
              .get(group)
              ?.map((entry) => (
                <CheckRow key={keyOf(group, entry)} group={group} entry={entry} format={format} />
              )),
        )}
      </ul>
    </div>
  );
}
