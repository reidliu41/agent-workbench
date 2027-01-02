export type CheckScript = { name: string; script: string; maxMs?: number };
export type CheckRule = { name: string; target: "path" | "text"; contains: string };
export interface CheckConfig {
  defaults?: boolean;
  rules?: CheckRule[];
  checks?: CheckScript[];
  tests?: CheckScript[];
  performance?: CheckScript[];
}
export interface CheckSettings {
  root: string;
  ignored: boolean;
  scripts: string[];
  config: CheckConfig;
  revision: string | null;
}

export interface CheckStep {
  name: string;
  state: "waiting" | "running" | "passed" | "warning" | "failed" | "skipped";
  detail?: string;
  ms?: number;
}

export type PushTarget = { remote: string; branch: string; ahead: number | null; identity: string };
export type FileChange = { path: string; kind: string };

export interface CommitReport {
  id: string;
  started: number;
  finished?: number;
  state: "running" | "ready" | "blocked" | "committing" | "committed" | "pushed";
  branch: string;
  root: string;
  head: string;
  fingerprint: string;
  configRevision?: string | null;
  scope: "staged" | "working";
  files: string[];
  fileKinds?: string[];
  excluded?: FileChange[];
  pushTarget?: PushTarget | null;
  staged: number;
  unstaged: number;
  untracked: number;
  steps: CheckStep[];
  message: string;
  commit?: string;
  error?: string;
}

export function validCommitMessage(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 4000 || /[\x00-\x09\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(value)) return false;
  const text = value.normalize("NFKC");
  return !/(?:^|[^a-z])(?:ai|a\.i\.?|llms?|gpt|glm|openai|chatgpt|codex|claude|anthropic|copilot|gemini|deepseek|qwen|mistral|grok|cursor|ollama)(?![a-z])|人工智能|大语言模型|大模型|generated (?:by|with)|co-authored-by\s*:|🤖/i.test(text);
}

export const shellQuote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";

export function commitCommand(report: CommitReport, message: string) {
  const git = "git -C " + shellQuote(report.root);
  const add = report.scope === "working" ? git + " --literal-pathspecs add -- " + report.files.map(shellQuote).join(" ") + " &&\n" : "";
  const target = report.pushTarget;
  const push = target ? " &&\n" + git + " push --no-follow-tags --recurse-submodules=no -- " +
    shellQuote(target.remote) + " " + shellQuote("HEAD:refs/heads/" + target.branch) : "";
  return add + git + " commit -m " + shellQuote(message.trim()) + push;
}
