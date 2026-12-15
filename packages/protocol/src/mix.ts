export type MixBackend = "codex" | "claude";
export type MixNetwork = "auto" | "proxy" | "direct";
export type MixDefaults = Partial<Record<MixBackend, { network: MixNetwork; codexModel?: string }>>;
export interface MixModelStatus { model: string; effort?: string }
export interface MixMemberOptions { defaults: MixDefaults; codexModels: string[] }
export interface MixMember {
  id: string;
  backend: MixBackend;
  name: string;
  role: string;
  network?: MixNetwork;
  codexModel?: string;
  /** Input only. Save this connection for new members of the same CLI. */
  saveDefault?: boolean;
}
export interface MixSettings {
  members: MixMember[];
  allowReplies: boolean;
  maxReplies: number;
}
export function newMixMember(backend: MixBackend, name: string, defaults?: MixDefaults): MixMember {
  const member: MixMember = { id: "", backend, name, role: "" };
  if (defaults) {
    member.network = defaults[backend]?.network ?? "auto";
    if (backend === "codex") member.codexModel = defaults[backend]?.codexModel ?? "";
  }
  return member;
}
export function defaultMixSettings(defaults?: MixDefaults): MixSettings {
  return {
    members: [newMixMember("codex", "Codex", defaults), newMixMember("claude", "Claude", defaults)],
    allowReplies: true, maxReplies: 4,
  };
}

export interface MixJob {
  id: string;
  title: string;
  assignee: string;
  status: "todo" | "doing" | "done";
  source?: number;
}
export interface MixMessage {
  seq: number;
  author: string;
  kind: "user" | "agent" | "error" | "task" | "notice";
  text: string;
  time: string;
  memberId?: string;
  replyTo?: number;
  jobId?: string;
}
export type MixPhase = "starting" | "waiting" | "retrying" | "working";
export interface MixState extends MixSettings {
  jobs: MixJob[];
  revision: number;
  paused?: string;
  running?: string;
  startedAt?: number;
  phase?: MixPhase;
  pending: string[];
  failures: string[];
  cwd: string;
}
export interface MixPage { messages: MixMessage[]; more: boolean }
export type MixUpdate =
  | { type: "snapshot"; state: MixState; page: MixPage; partial: string }
  | { type: "update"; state: MixState; messages: MixMessage[] }
  | { type: "partial"; text: string }
  | { type: "phase"; phase: MixPhase }
  | { type: "deleted" }
  | { type: "error"; message: string };
export type MixAction =
  | { type: "message"; text: string; replyTo?: number; targets?: string[] }
  | { type: "settings"; settings: MixSettings; revision: number }
  | { type: "job"; job: MixJob; revision: number }
  | { type: "removeJob"; id: string; revision: number }
  | { type: "pause" | "continue" | "stop" | "talk" | "clear" };
