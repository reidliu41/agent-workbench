import type { PullRef } from "./pulls.js";

export const reviewStages = ["Draft", "Discussing", "Ready", "Added", "Submitted", "Dismissed"] as const;
export const reviewVersionLimit = 20;
export type ReviewStage = (typeof reviewStages)[number];
export interface ReviewText {
  title: string;
  body: string;
  path: string;
  side: "LEFT" | "RIGHT";
  line: number;
  start?: number;
}
export interface ReviewOriginal extends ReviewText {
  key: string;
  originalSha?: string;
}
export interface ReviewVersion extends ReviewText {
  sha: string;
  baseSha?: string;
  version: number;
  updated: number;
}
export interface ReviewDraft extends ReviewVersion, PullRef {
  id: string;
  source?: { backendId: string; sessionId: string };
  stage: ReviewStage;
  revision: number;
  pinned: boolean;
}
export interface ReviewLocation {
  state: "Verified" | "Outdated" | "Invalid";
  url: string;
  context?: string;
  reason?: string;
  similar?: boolean;
}
export interface ReviewResult {
  head: string;
  baseSha?: string;
  locations: Record<string, ReviewLocation>;
}
export interface ReviewSelection {
  id: string;
  revision: number;
}
export interface ReviewSubmission {
  items: ReviewSelection[];
  event: "PENDING" | "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
  summary: string;
  connection: string;
  login: string;
  confirm: boolean;
}
