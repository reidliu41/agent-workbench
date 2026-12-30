import type {
  AgentEvent,
  BrainstormParticipant,
  BrainstormParticipantId,
  Task,
} from "@agent-workbench/protocol";
import { Badge, Spinner } from "@madronis/react";
import { Send } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { RichMessage } from "../../components/RichMessage";

export const brainstormParticipantOptions: Array<{
  id: BrainstormParticipantId;
  label: string;
  role: string;
}> = [
  { id: "claude", label: "Claude Code", role: "architecture and product tradeoffs" },
  { id: "codex", label: "OpenAI Codex", role: "implementation risk and tests" },
  { id: "gemini", label: "Gemini CLI", role: "broad repo analysis and alternatives" },
  { id: "qwen", label: "Qwen Code", role: "second-opinion engineering review" },
  { id: "copilot", label: "GitHub Copilot CLI", role: "GitHub workflow and delivery ergonomics" },
  { id: "hermes", label: "Mad Hermes", role: "self-evolution and independent engineering review" },
];

export interface BrainstormPanelProps {
  events: AgentEvent[];
  onSend: (message: string, participants: BrainstormParticipantId[]) => Promise<Task>;
  onSelectedParticipantsChange: (participants: BrainstormParticipantId[]) => void;
  panelRef: React.RefObject<HTMLDivElement | null>;
  selectedParticipantIds: BrainstormParticipantId[];
  task: Task;
}

export function BrainstormPanel({
  events,
  onSend,
  onSelectedParticipantsChange,
  panelRef,
  selectedParticipantIds,
  task,
}: BrainstormPanelProps): React.JSX.Element {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const participants = task.brainstorm?.participants ?? [];
  const brainstormEvents = events.filter(
    (event) =>
      event.type === "user.message" ||
      event.type === "brainstorm.round.started" ||
      event.type === "brainstorm.agent.started" ||
      event.type === "brainstorm.agent.response" ||
      event.type === "brainstorm.round.finished" ||
      (event.type === "turn.finished" && event.status === "failed"),
  );
  const visibleEvents = visibleBrainstormEvents(brainstormEvents);
  const selectedSet = new Set(selectedParticipantIds);
  const mentionIds = mentionedBrainstormParticipants(draft, selectedParticipantIds);
  const effectiveParticipantIds = mentionIds.length > 0 ? mentionIds : selectedParticipantIds;

  const taskId = task.id;
  useEffect(() => {
    void taskId;
    setDraft("");
    setError(undefined);
  }, [taskId]);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const message = draft.trim();
    if (!message || sending || effectiveParticipantIds.length === 0) {
      return;
    }
    setSending(true);
    setError(undefined);
    try {
      await onSend(message, effectiveParticipantIds);
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="brainstorm-panel">
      <div className="brainstorm-timeline" ref={panelRef}>
        {visibleEvents.map((event) => (
          <BrainstormEventCard event={event} key={brainstormEventKey(event)} />
        ))}
        {visibleEvents.length === 0 ? <p className="empty">No brainstorm rounds yet.</p> : null}
      </div>

      <form className="brainstorm-composer" onSubmit={(event) => void submit(event)}>
        <div className="brainstorm-round-participants">
          {participants.map((participant) => (
            <label
              className={`brainstorm-round-participant ${selectedSet.has(participant.id) ? "selected" : ""}`}
              key={participant.id}
            >
              <input
                checked={selectedSet.has(participant.id)}
                disabled={sending}
                onChange={() => {
                  const next = new Set(selectedParticipantIds);
                  if (next.has(participant.id)) {
                    next.delete(participant.id);
                  } else {
                    next.add(participant.id);
                  }
                  onSelectedParticipantsChange(
                    participants.map((option) => option.id).filter((id) => next.has(id)),
                  );
                }}
                type="checkbox"
              />
              <span>{participant.label}</span>
            </label>
          ))}
        </div>
        <textarea
          aria-label="Brainstorm prompt"
          disabled={sending}
          onChange={(event) => setDraft(event.currentTarget.value)}
          placeholder="Ask the agents to compare approaches, review a plan, analyze the repo, or challenge an architecture decision."
          value={draft}
        />
        <BrainstormMentionHints
          draft={draft}
          onPick={(participantId) =>
            setDraft((current) => insertBrainstormMention(current, participantId))
          }
          participants={participants.filter((participant) => selectedSet.has(participant.id))}
        />
        <div>
          {error ? (
            <span className="error-text" role="alert">
              {error}
            </span>
          ) : mentionIds.length > 0 ? (
            <small>
              Only mentioned agents will respond:{" "}
              {mentionIds.map((id) => participantLabelById(id)).join(", ")}.
            </small>
          ) : effectiveParticipantIds.length > 0 ? (
            <small>Selected agents respond in a fixed order.</small>
          ) : (
            <small>Select at least one agent for this round.</small>
          )}
          <button
            disabled={sending || !draft.trim() || effectiveParticipantIds.length === 0}
            type="submit"
          >
            <Send aria-hidden="true" size={14} />
            <span>{sending ? "Running round" : "Run brainstorm"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

function BrainstormMentionHints({
  draft,
  onPick,
  participants,
}: {
  draft: string;
  onPick: (participantId: BrainstormParticipantId) => void;
  participants: BrainstormParticipant[];
}): React.JSX.Element | null {
  const query = currentMentionQuery(draft);
  if (query === undefined) {
    return null;
  }
  const matches = participants
    .filter((participant) =>
      brainstormParticipantAliases(participant.id).some((alias) =>
        alias.startsWith(query.toLowerCase()),
      ),
    )
    .slice(0, 5);
  if (matches.length === 0) {
    return null;
  }
  return (
    <div className="brainstorm-mention-hints">
      {matches.map((participant) => (
        <button
          className="secondary compact-button"
          key={participant.id}
          onClick={() => onPick(participant.id)}
          type="button"
        >
          @{participant.id}
        </button>
      ))}
    </div>
  );
}

function visibleBrainstormEvents(events: AgentEvent[]): AgentEvent[] {
  const completed = new Set<string>();
  for (const event of events) {
    if (event.type === "brainstorm.agent.response") {
      completed.add(`${event.roundId}:${event.participant.id}`);
    }
  }
  return events.filter((event) => {
    if (event.type !== "brainstorm.agent.started") {
      return true;
    }
    return !completed.has(`${event.roundId}:${event.participant.id}`);
  });
}

function mentionedBrainstormParticipants(
  text: string,
  selectedParticipantIds: BrainstormParticipantId[],
): BrainstormParticipantId[] {
  const selected = new Set(selectedParticipantIds);
  const lower = text.toLowerCase();
  return brainstormParticipantOptions
    .map((participant) => participant.id)
    .filter(
      (id) =>
        selected.has(id) &&
        brainstormParticipantAliases(id).some((alias) => lower.includes(`@${alias}`)),
    );
}

function currentMentionQuery(text: string): string | undefined {
  const match = text.match(/(?:^|\s)@([a-z0-9_-]*)$/i);
  return match ? (match[1]?.toLowerCase() ?? "") : undefined;
}

function insertBrainstormMention(text: string, participantId: BrainstormParticipantId): string {
  if (/(?:^|\s)@[a-z0-9_-]*$/i.test(text)) {
    return text.replace(
      /(?:^|\s)@[a-z0-9_-]*$/i,
      (match) => `${match.startsWith(" ") ? " " : ""}@${participantId} `,
    );
  }
  return `${text}${text.endsWith(" ") || text.length === 0 ? "" : " "}@${participantId} `;
}

function brainstormParticipantAliases(id: BrainstormParticipantId): string[] {
  if (id === "gemini") {
    return ["gemini", "gemini-cli"];
  }
  if (id === "codex") {
    return ["codex", "openai", "openai-codex"];
  }
  if (id === "claude") {
    return ["claude", "claude-code"];
  }
  if (id === "qwen") {
    return ["qwen", "qwen-code"];
  }
  if (id === "hermes") {
    return ["hermes", "mad-hermes"];
  }
  return ["copilot", "github-copilot"];
}

function participantLabelById(id: BrainstormParticipantId): string {
  return brainstormParticipantOptions.find((participant) => participant.id === id)?.label ?? id;
}

function brainstormEventKey(event: AgentEvent): string {
  const timestamp =
    "timestamp" in event && typeof event.timestamp === "string" ? event.timestamp : "";
  const participantId =
    "participant" in event && event.participant && typeof event.participant.id === "string"
      ? event.participant.id
      : "";
  const round = "round" in event && typeof event.round === "number" ? String(event.round) : "";
  const text =
    "content" in event && typeof event.content === "string"
      ? event.content.slice(0, 40)
      : "summary" in event && typeof event.summary === "string"
        ? event.summary.slice(0, 40)
        : "error" in event && typeof event.error === "string"
          ? event.error.slice(0, 40)
          : "";
  return `${event.type}|${timestamp}|${round}|${participantId}|${text}`;
}

function BrainstormEventCard({ event }: { event: AgentEvent }): React.JSX.Element | null {
  if (event.type === "user.message") {
    return (
      <article className="brainstorm-card user">
        <Badge tone="accent">User</Badge>
        <RichMessage text={event.text} />
      </article>
    );
  }
  if (event.type === "brainstorm.round.started") {
    return (
      <article className="brainstorm-card round">
        <Badge tone="info">Round started</Badge>
        <p>{event.participants.map((participant) => participant.label).join(", ")}</p>
        <details>
          <summary>Context summary</summary>
          <pre>{event.contextSummary}</pre>
        </details>
      </article>
    );
  }
  if (event.type === "brainstorm.agent.started") {
    return (
      <article className="brainstorm-card thinking">
        <span>{event.participant.label}</span>
        <div className="brainstorm-thinking">
          <Spinner label="Thinking" size="sm" />
          <strong>Thinking...</strong>
        </div>
      </article>
    );
  }
  if (event.type === "brainstorm.agent.response") {
    return (
      <article className={`brainstorm-card response ${event.status}`}>
        <span>{event.participant.label}</span>
        {event.status === "failed" ? (
          <pre>{event.error}</pre>
        ) : (
          <RichMessage text={event.content ?? ""} />
        )}
        {event.durationMs !== undefined ? (
          <small>{Math.round(event.durationMs / 1000)}s</small>
        ) : null}
      </article>
    );
  }
  if (event.type === "brainstorm.round.finished") {
    return (
      <article className="brainstorm-card summary">
        <Badge tone="ok">Workbench summary</Badge>
        <RichMessage text={event.summary} />
      </article>
    );
  }
  if (event.type === "turn.finished" && event.status === "failed") {
    return (
      <article className="brainstorm-card response failed">
        <Badge tone="danger">Round failed</Badge>
        <pre>{event.error ?? "Unknown error"}</pre>
      </article>
    );
  }
  return null;
}
