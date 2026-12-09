export const HANDOFF_SECTIONS = [
  ["goal", "Source goal"], ["conclusions", "Source work summary"], ["workspace", "Workspace / branch"],
  ["changes", "Source actions / changes"], ["tests", "Test results"], ["nextSteps", "Open items / follow-up"],
] as const;
export type HandoffFields = Record<typeof HANDOFF_SECTIONS[number][0], string> & { instructions?: string };
export type HandoffMode = "review" | "auto";
export type HandoffBackendId = "codex" | "claude";
export function supportsSessionHandoffs(backendId: string): backendId is HandoffBackendId { return backendId === "codex" || backendId === "claude"; }
export interface SessionHandoff {
  id: string; revision: number; backendId: HandoffBackendId; source: string; target: string;
  sourceName: string; targetName: string; mode: HandoffMode; fields: HandoffFields;
  status: "draft" | "dispatching" | "queued" | "received" | "replied" | "failed" | "cancelled" | "uncertain";
  createdAt: string; updatedAt: string; trigger: "manual" | "done";
  sentText?: string; warning?: string; reply?: string; targetOffset?: number;
}
export type HandoffSummary = Omit<SessionHandoff, "fields" | "sentText" | "reply" | "targetOffset">;
type HandoffContext = Pick<SessionHandoff, "source" | "target" | "sourceName" | "targetName" | "trigger">;
export const DEFAULT_HANDOFF_INSTRUCTIONS = "# Context only: read and wait\n\nPurpose: Understand the source session's work and context. This report is provided for your understanding only. Any open items or follow-up below are background for later instructions. Do not start tasks, run commands, or modify files yet. Do not return a report or summary. Wait for the user's next instruction before taking action.\n\nAfter reading, reply with exactly:\nYes, I understand";
export function formatHandoff(fields: HandoffFields, context?: HandoffContext): string {
  const instructions = fields.instructions ?? DEFAULT_HANDOFF_INSTRUCTIONS;
  const opening = instructions ? `${instructions}\n\n` : "";
  const sections = HANDOFF_SECTIONS.map(([key, label]) => `## ${label}\n${fields[key]}`).join("\n\n");
  if (!context) return `${opening}${sections}`;
  const source = context.sourceName.replace(/\s+/g, " ").trim(), target = context.targetName.replace(/\s+/g, " ").trim();
  return `${opening}# Session handoff: ${source} → ${target}\n\nSource session: ${source} (${context.source})\nTarget session: ${target} (${context.target})\n\n${context.trigger === "done" ? `The source session "${source}" was marked Done in Workbench.` : `This handoff records the work reported by source session "${source}".`}\nBelow is a detailed summary of the source session's actions, outcomes, verification and open items. Completion and test results are reported only where stated in the summary.\n\n${sections}`;
}
export function validateHandoffFields(value: unknown, complete = true, context?: HandoffContext): asserts value is HandoffFields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid handoff sections.");
  const data = value as Record<string, unknown>;
  const allowed = new Set<string>([...HANDOFF_SECTIONS.map(([key]) => key), "instructions"]);
  if (HANDOFF_SECTIONS.some(([key]) => typeof data[key] !== "string") || Object.keys(data).some((key) => !allowed.has(key)) ||
    Object.values(data).some((text) => typeof text !== "string" || text.length > 12000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(text))) throw new Error("Instructions and sections must contain plain text of at most 12,000 characters each.");
  if (complete && (!(data.goal as string).trim() || !(data.conclusions as string).trim())) throw new Error("Add the source goal and work summary before sending.");
  const message = formatHandoff(data as HandoffFields, context);
  if (message.length > 48000) throw new Error("The complete handoff must contain at most 48,000 characters.");
  if (new TextEncoder().encode(message).length > 60000) throw new Error("The complete handoff must fit within 60,000 UTF-8 bytes.");
}
export function putSessionHandoff(records: SessionHandoff[], record: SessionHandoff, expected: number): void {
  const index = records.findIndex((item) => item.id === record.id);
  if ((index < 0 ? -1 : records[index]!.revision) !== expected) {
    throw Object.assign(new Error("This handoff changed in another window. Reload before continuing."), { statusCode: 409 });
  }
  if (index < 0) {
    if (records.length >= 1000) throw new Error("Handoff history is full. Use a separate local store for additional history.");
    records.unshift(record);
  } else records[index] = record;
}
