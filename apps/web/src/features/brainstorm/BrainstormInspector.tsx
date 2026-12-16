import type {
  AgentEvent,
  BrainstormParticipant,
  BrainstormParticipantId,
  Task,
} from "@agent-workbench/protocol";
import { Badge } from "@madronis/react";
import type React from "react";

type BrainstormParticipantState = "idle" | "queued" | "running" | "done" | "failed";

export interface BrainstormInspectorProps {
  events: AgentEvent[];
  selectedParticipantIds: BrainstormParticipantId[];
  task?: Task;
}

export function BrainstormInspector({
  events,
  selectedParticipantIds,
  task,
}: BrainstormInspectorProps): React.JSX.Element {
  const selected = new Set(selectedParticipantIds);
  const participants = (task?.brainstorm?.participants ?? []).filter((participant) =>
    selected.has(participant.id),
  );
  const participantStates = brainstormParticipantStates(events, participants);
  const latestResponses = [...events]
    .reverse()
    .filter((event) => event.type === "brainstorm.agent.response")
    .slice(0, participants.length);

  return (
    <div className="brainstorm-inspector">
      <div className="session-terminal-header">
        <div>
          <h3>Brainstorm Mix</h3>
          <small>
            Read-only multi-CLI discussion. Workbench owns the shared context and transcript.
          </small>
        </div>
      </div>
      <section>
        <h4>Participants</h4>
        {participants.length > 0 ? (
          participants.map((participant) => {
            const state = participantStates.get(participant.id) ?? "idle";
            return (
              <div className="brainstorm-inspector-agent" key={participant.id}>
                <div className="brainstorm-agent-title">
                  <strong>{participant.label}</strong>
                  <Badge className={`brainstorm-agent-state ${state}`} tone={stateTone(state)}>
                    {brainstormParticipantStateLabel(state)}
                  </Badge>
                </div>
                <small>{participant.role}</small>
              </div>
            );
          })
        ) : (
          <p className="empty">Select agents in Run brainstorm.</p>
        )}
      </section>
      <section>
        <h4>Transcript</h4>
        <code>{task?.brainstorm?.transcriptPath ?? "Not created yet."}</code>
      </section>
      <section>
        <h4>Latest round</h4>
        {latestResponses.length > 0 ? (
          latestResponses.map((event) =>
            event.type === "brainstorm.agent.response" ? (
              <div
                className={`brainstorm-inspector-response ${event.status}`}
                key={`${event.participant.id}-${event.timestamp}`}
              >
                <strong>{event.participant.label}</strong>
                <small>
                  {event.status === "failed" ? event.error : compactOneLine(event.content ?? "")}
                </small>
              </div>
            ) : null,
          )
        ) : (
          <p className="empty">No agent responses yet.</p>
        )}
      </section>
    </div>
  );
}

function compactOneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 180);
}

function stateTone(
  state: BrainstormParticipantState,
): "neutral" | "info" | "accent" | "ok" | "danger" {
  switch (state) {
    case "queued":
      return "info";
    case "running":
      return "accent";
    case "done":
      return "ok";
    case "failed":
      return "danger";
    default:
      return "neutral";
  }
}

function brainstormParticipantStates(
  events: AgentEvent[],
  participants: BrainstormParticipant[],
): Map<string, BrainstormParticipantState> {
  const states = new Map<string, BrainstormParticipantState>();
  for (const participant of participants) {
    states.set(participant.id, "idle");
  }
  for (const event of events) {
    if (event.type === "brainstorm.round.started") {
      for (const participant of event.participants) {
        states.set(participant.id, "queued");
      }
    }
    if (event.type === "brainstorm.agent.started") {
      states.set(event.participant.id, "running");
    }
    if (event.type === "brainstorm.agent.response") {
      states.set(event.participant.id, event.status === "failed" ? "failed" : "done");
    }
  }
  return states;
}

function brainstormParticipantStateLabel(state: BrainstormParticipantState): string {
  if (state === "queued") {
    return "queued";
  }
  if (state === "running") {
    return "running";
  }
  if (state === "done") {
    return "done";
  }
  if (state === "failed") {
    return "failed";
  }
  return "ready";
}
