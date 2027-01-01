export const VOICE_WINDOW_MS = 3 * 60_000;

// Older gateways enforce six seconds and do not advertise a listening window.
export function voiceWindowMs(advertised?: number): number {
  return Math.min(advertised ?? 6000, VOICE_WINDOW_MS);
}

export type ApprovalMode = "off" | "popup" | "voice";
export type ApprovalPresence = "focused" | "visible" | "hidden";
export type ApprovalChoice = "once" | "remember" | "no";
export type AutoYes = "timeout" | "immediate";

export interface VoicePreferences<T = ApprovalMode> {
  all: T;
  overrides: Record<string, T>;
}

export function approvalMode(preferences: VoicePreferences, thread: string): ApprovalMode {
  return Object.hasOwn(preferences.overrides, thread) ? preferences.overrides[thread]! : preferences.all;
}

// Older browsers sent just the opt-in voice flags. Never turn on speech
// because of a missing setting, a silent alert or an invalid subscription.
export function parseVoicePreferences(value: unknown, legacyOff: "off" | "popup" = "off"): VoicePreferences | undefined {
  if (!value || typeof value !== "object" || !("all" in value) || !("overrides" in value)) return;
  const { all, overrides } = value;
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) return;
  const entries = Object.entries(overrides);
  if (typeof all === "boolean") {
    if (entries.some(([, v]) => typeof v !== "boolean")) return;
    return { all: all ? "voice" : legacyOff, overrides: Object.fromEntries(entries.map(([k, v]) => [k, v ? "voice" : legacyOff])) };
  }
  const valid = (mode: unknown): mode is ApprovalMode => mode === "off" || mode === "popup" || mode === "voice";
  if (!valid(all) || entries.some(([, v]) => !valid(v))) return;
  return { all, overrides: overrides as Record<string, ApprovalMode> };
}

export interface ApprovalOptions {
  remember?: { kind: "prefix"; prefix: string[] } | { kind: "session" };
  no?: "cancel" | "decline";
}

export interface VoicePrompt {
  id: string;
  thread: string;
  command: string;
  windowMs?: number;
  reason?: string;
  cwd?: string;
  mode?: "popup" | "voice";
  options?: ApprovalOptions;
  /** False for manual-only commands. Older gateways omit this field. */
  supportsAutoYes?: boolean;
}

export type VoiceEvent =
  | { type: "prompt"; prompt: VoicePrompt }
  | { type: "queued"; prompt: VoicePrompt }
  | { type: "promote"; id: string }
  | { type: "manual"; threads: string[] }
  | { type: "clear"; id: string }
  | { type: "elapsed"; id: string; thread: string }
  | { type: "ready" };

export type VoiceAction =
  | { type: "subscribe"; preferences: VoicePreferences<boolean>; modes?: VoicePreferences; watchManual?: boolean;
      watchQueue?: boolean; presence?: ApprovalPresence;
      /** Display hint only. An approval still needs a live, validated ticket response. */
      deferNative?: string[] }
  | { type: "presence"; presence: ApprovalPresence }
  | { type: "choose"; id: string; choice: ApprovalChoice }
  | { type: "armTimeout"; id: string; thread: string; enabled: boolean }
  | { type: "autoYes"; id: string; thread: string; when: AutoYes }
  | { type: "displayed" | "listening" | "yes" | "skip"; id: string };
