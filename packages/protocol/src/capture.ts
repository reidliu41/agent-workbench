import type { SkillBackendId } from "./skills.js";

export const CAPTURE_FILE_LIMIT = 64 * 1024 * 1024;
export const captureOptions = {
  limitGB: [1, 2, 5, 10, 20, 50],
  retentionDays: [0, 7, 15, 30, 90],
  scale: [1, 2],
  videoHeight: [720, 1080, 1440],
  fps: [24, 30, 60],
  seconds: [5, 10, 15, 30, 60, 120],
} as const;

export type CaptureSettings = {
  [K in keyof typeof captureOptions]: (typeof captureOptions)[K][number];
} & { enabled: boolean };
export const captureDefaults: CaptureSettings = {
  limitGB: 5,
  retentionDays: 0,
  scale: 2,
  videoHeight: 1080,
  fps: 30,
  seconds: 30,
  enabled: true,
};
export const captureKinds = ["screenshot", "recording", "comparison"] as const;
export type CaptureKind = (typeof captureKinds)[number];
export interface CaptureScope {
  backend: SkillBackendId | "local";
  session: string;
}
export interface Capture extends CaptureScope {
  id: string;
  kind: CaptureKind;
  created: number;
  bytes: number;
  width: number;
  height: number;
  pinned: boolean;
}
export interface CaptureSummary {
  used: number;
  limit: number;
  count: number;
  totals: { kind: CaptureKind; count: number; bytes: number }[];
}
export interface CapturePage {
  items: Capture[];
  total: number;
  storage: CaptureSummary;
  settings: CaptureSettings;
}
export interface CaptureSkill {
  backend: SkillBackendId;
  state: "installed" | "custom" | "missing" | "disabled" | "unavailable" | "outdated";
}
export interface CaptureFilter {
  kind?: CaptureKind;
  before?: number;
  sort?: "size" | "date";
}
export interface CaptureCleanup {
  count: number;
  bytes: number;
  revision: string;
}
