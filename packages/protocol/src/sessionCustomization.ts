import type { MixNetwork } from "./mix.js";

export interface SessionLaunch { network: MixNetwork; model?: string; effort?: string }
export interface LaunchOptions {
  launch: SessionLaunch;
  proxyAvailable: boolean;
  codexModels: string[];
  codexEfforts?: Record<string, string[]>;
  fromMix?: boolean;
}

/** Preferences belong to Workbench, keyed by CLI and original session ID. */
export interface SessionCustomization {
  name?: string;
  icon?: string;
  pinned?: boolean;
  launch?: SessionLaunch;
}

export interface UpdateSessionCustomizationRequest extends SessionCustomization {
  backendId: string;
  sessionId: string;
  saveDefault?: boolean;
}

export const SESSION_ICONS = [
  { id: "red", label: "Red", color: "#f26c76", emoji: "" },
  { id: "orange", label: "Orange", color: "#f2ae68", emoji: "" },
  { id: "yellow", label: "Yellow", color: "#e7cc72", emoji: "" },
  { id: "green", label: "Green", color: "#a7d982", emoji: "" },
  { id: "blue", label: "Blue", color: "#7eb5ed", emoji: "" },
  { id: "purple", label: "Purple", color: "#bb97e9", emoji: "" },
  { id: "idea", label: "Idea", color: "", emoji: "💡" },
  { id: "tools", label: "Tools", color: "", emoji: "🛠️" },
  { id: "bug", label: "Bug", color: "", emoji: "🐛" },
  { id: "launch", label: "Launch", color: "", emoji: "🚀" },
  { id: "research", label: "Research", color: "", emoji: "📚" },
  { id: "test", label: "Test", color: "", emoji: "🧪" },
  { id: "target", label: "Target", color: "", emoji: "🎯" },
  { id: "star", label: "Star", color: "", emoji: "⭐" },
] as const;

export function mergeSessionCustomization(current: SessionCustomization, patch: SessionCustomization): SessionCustomization {
  const next = { ...current };
  if (patch.launch !== undefined) next.launch = patch.launch;
  if (patch.name !== undefined) {
    if (patch.name.trim()) next.name = patch.name.trim(); else delete next.name;
  }
  if (patch.icon !== undefined) {
    if (patch.icon) next.icon = patch.icon; else delete next.icon;
  }
  if (patch.pinned !== undefined) {
    if (patch.pinned) next.pinned = true; else delete next.pinned;
  }
  return next;
}
