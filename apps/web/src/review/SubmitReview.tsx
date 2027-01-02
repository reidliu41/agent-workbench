import React, { useState } from "react";
import type { ReviewDraft, ReviewSubmission } from "@agent-workbench/protocol";
import { ChoiceSelect } from "../ChoiceSelect";
import { lineLabel, selection } from "./model";
import { useReviewAccount } from "./connection";

export function SubmitReview({
  drafts,
  verify,
  submit,
  busy,
  close,
  target,
}: {
  drafts: ReviewDraft[];
  verify: (selected: ReviewDraft[], confirm: () => void) => void;
  submit: (body: ReviewSubmission) => void;
  busy: boolean;
  close: () => void;
  target: string;
}) {
  const account = useReviewAccount();
  const [choice, select] = useState<ReviewSubmission["event"]>("COMMENT");
  const [summary, set] = useState("");
  const [checked, check] = useState(() => new Set(drafts.map((d) => d.id)));
  const [confirm, ask] = useState(false);
  const selected = drafts.filter((d) => checked.has(d.id));
  const actions = [
    { id: "COMMENT", name: "Comment" },
    { id: "PENDING", name: "Save GitHub drafts" },
    { id: "APPROVE", name: "Approve PR" },
    { id: "REQUEST_CHANGES", name: "Request changes" },
  ];
  if (!account)
    return (
      <p role="alert">
        Connection expired. Reconnect in Settings.{" "}
        <button className="secondary" onClick={close}>
          Back
        </button>
      </p>
    );
  const action = actions.find((a) => a.id === choice)!.name;
  const required = choice === "COMMENT" || choice === "REQUEST_CHANGES";
  const pending = choice === "PENDING";
  return (
    <div className="rv-submit">
      <strong>
        {target} · @{account.login}
      </strong>
      {drafts.map((d) => (
        <label className="rv-select" key={d.id}>
          <input
            type="checkbox"
            disabled={confirm || busy}
            checked={checked.has(d.id)}
            onChange={() => {
              const next = new Set(checked);
              if (next.has(d.id)) next.delete(d.id);
              else next.add(d.id);
              check(next);
            }}
          />
          <span>
            <code>{lineLabel(d)}</code>
            <span className="rv-body">{d.body}</span>
          </span>
        </label>
      ))}
      <ChoiceSelect
        label="Review action"
        choices={actions}
        value={choice}
        disabled={confirm || busy}
        onChange={(s) => select(s as typeof choice)}
      />
      <textarea
        aria-label="Review summary"
        placeholder={"Summary" + (required ? " · required" : " · optional")}
        disabled={confirm || busy}
        value={summary}
        onChange={(e) => set(e.target.value)}
        rows={3}
        maxLength={8000}
      />
      {selected.length > 100 && <p className="rv-warning">Select up to 100 drafts per review.</p>}
      {confirm && (
        <p className="rv-warning">
          {pending ? "Save a pending review on GitHub" : "Publish on GitHub"} as @{account.login} · {action} ·{" "}
          {selected.length} inline comments
        </p>
      )}
      <div className="rv-row rv-end">
        <button className="secondary" disabled={busy} onClick={() => (confirm ? ask(false) : close())}>
          Back
        </button>
        <button
          disabled={busy || !selected.length || selected.length > 100 || (required && !summary.trim())}
          onClick={() => {
            if (!confirm) return verify(selected, () => ask(true));
            submit({
              items: selected.map(selection),
              summary,
              event: choice,
              confirm: true,
              connection: account.connection,
              login: account.login,
            });
          }}
        >
          {busy
            ? confirm
              ? "Sending…"
              : "Checking…"
            : confirm
              ? pending
                ? "Confirm drafts"
                : "Confirm & publish"
              : "Review selection"}
        </button>
      </div>
    </div>
  );
}
