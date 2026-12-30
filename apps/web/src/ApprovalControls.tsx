import React, { useEffect, useRef, useState } from "react";
import { approvalMode, type ApprovalChoice, type ApprovalOptions } from "@agent-workbench/protocol";
import type { GatewayFeatures } from "./useGatewayFeatures";
import { ApprovalModes, planLabels, useSessionApprovals, type ApprovalPlan } from "./VoiceApproval";

function prefixLabel(prefix: string[]) {
  return prefix.map(arg => /^[A-Za-z0-9_./:@%+=,-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'").join(" ");
}

export function ApprovalButtons({ options, choose, review }: { review?: boolean; options: ApprovalOptions; choose: (choice: ApprovalChoice) => void }) {
  const { remember, no } = options;
  const rule = remember?.kind === "prefix" ? prefixLabel(remember.prefix) : undefined;
  return <>
    {review && <div className="approval-rule" role="status">
      {rule ? <>Confirm the rule for commands starting with <code>{rule}</code></>
        : remember ? "Codex only offers approval for this session." : "Codex did not offer a rule. Choose an available action."}
    </div>}
    <div className="approval-buttons" data-review={review && !!remember || undefined}>
      <button type="button" title="Approve once (Enter)" aria-keyshortcuts="Enter" onClick={event => { if (event.detail <= 1) choose("once"); }}>
        Yes
      </button>
      {remember && <button type="button" className="secondary"
        title={remember.kind === "prefix" ? "Approve and don’t ask again for commands that start with " + rule
          : "Approve this command for the rest of this session"}
        onClick={event => { if (event.detail <= 1) choose("remember"); }}>
        {remember.kind === "session" ? "Yes, this session" : "Yes, remember"}
      </button>}
      {no && <button type="button" className="danger"
        title={no === "cancel" ? "Reject and interrupt the turn" : "Reject and continue without running it"}
        onClick={event => { if (event.detail <= 1) choose("no"); }}>
        No
      </button>}
    </div>
  </>;
}

export function ApproveMenu({ thread, network, features, done }: {
  thread: string; network?: string; features: GatewayFeatures; done: () => void;
}) {
  const { voice, live, waiting } = useSessionApprovals(thread);
  const [open, setOpen] = useState<"hover" | "click">();
  const timer = useRef<number>(undefined);
  const cancel = () => window.clearTimeout(timer.current);
  function leave(event: React.PointerEvent) {
    if (event.pointerType !== "mouse") return;
    cancel();
    // Crossing between the trigger and its options cancels this close.
    if (open) timer.current = window.setTimeout(() => setOpen(undefined), 160);
  }
  useEffect(() => cancel, []);
  if (!voice) return null;
  const plan = voice.automatic.get(thread);
  const alerts = approvalMode(voice.prefs, thread);
  const unavailable = network && network !== "auto" ? "Approvals require a shared Codex session with Connection set to Auto."
    : features.approvalChoices !== 1 ? "This gateway does not support popup approvals." : undefined;
  const manual = live ? !live.prompt.supportsAutoYes : waiting;
  const disabled = !!unavailable || alerts === "off" || !!manual || voice.busy;
  function option(id: ApprovalPlan, label: string) {
    const selected = plan === id;
    return <button type="button" disabled={disabled && !selected} aria-pressed={selected} title={planLabels[id]}
      onClick={() => voice?.setAutomatic(thread, selected ? undefined : id)}>{label}</button>;
  }
  return <>
    <button type="button" className="approve-toggle" aria-expanded={!!open} aria-label="Approve"
      onPointerEnter={event => {
        if (event.pointerType !== "mouse") return;
        cancel();
        if (!open && !event.buttons) timer.current = window.setTimeout(() => setOpen("hover"), 200);
      }} onPointerLeave={leave} onClick={() => { cancel(); setOpen(value => value === "click" ? undefined : "click"); }}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 3 4 6v5q0 6 8 10 8-4 8-10V6Zm-4 9 3 3 5-6" /></svg>
      Approve
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6" /></svg>
    </button>
    {open && <div className="session-approvals" role="group" aria-label="Approvals for this session"
      onPointerEnter={cancel} onPointerLeave={leave}
      onKeyDown={event => {
        if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
      }}>
      {unavailable ? <small>{unavailable}</small> : <>
        {live?.prompt.options ? <div key={live.prompt.id} className="approval-current">
          <div><b>Current request</b><button type="button" onClick={() => { done(); live.choose(); }}>Skip</button></div>
          <pre dir="ltr">{live.prompt.command}</pre>
          <ApprovalButtons options={live.prompt.options} choose={choice => { done(); live.choose(choice); }} />
        </div> : waiting ? <b>Waiting for a decision in Codex</b> : <>
          <b>Next request</b>
          <div className="approval-pair">{option("once", "Yes")}{option("remember", "Yes, remember")}</div>
          <small>Yes approves once if eligible. Confirm any rule in the popup.</small>
        </>}
        <b>Auto Yes · This session</b>
        <div className="approval-pair">{option("timeout", "After 3 min")}{option("immediate", "Immediately")}</div>
        <small>{manual ? "Manual approval required for this command."
          : alerts === "off" ? "Enable popup or voice alerts below."
          : "Eligible commands can change files. Select again to turn off."}</small>
        <ApprovalModes thread={thread} />
      </>}
    </div>}
  </>;
}
