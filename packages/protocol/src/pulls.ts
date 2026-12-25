export interface PullRef {
  repo: string;
  number: number;
}
export interface PullRow extends PullRef {
  title: string;
  starred?: boolean;
  changed?: boolean;
}
export interface PullItem extends PullRef {
  title: string;
  state: "open" | "closed" | "merged";
  updated: string;
  starred?: boolean;
  seen?: string;
}
export interface PullOverview extends PullItem {
  sha: string;
  author: string;
  body: string;
  branch: string;
  base: string;
  baseSha?: string;
  files: number;
  additions: number;
  deletions: number;
  mergeable: boolean | null;
  draft: boolean;
}
export interface PullEntry {
  name: string;
  text?: string;
  date?: string;
  path?: string;
  status?: string;
  url?: string;
  additions?: number;
  deletions?: number;
}
export interface PullLink extends PullRef {
  backendId: string;
  sessionId: string;
}
export interface LinkedPull extends PullItem {
  reviewed?: string;
}
export interface PullRepository {
  repo: string;
  labels: string[];
  folder?: string;
}
export interface PullPage<T> {
  items: T[];
  more: boolean;
  checked: number;
  incomplete?: boolean;
}
export interface PullStart extends PullRef {
  agent: string;
  path?: string;
  prompt?: string;
}

export function repositoryName(input: string): string | undefined {
  const name = input
    .trim()
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\/$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
  return /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/.test(name) && !/\/\.{1,2}$/.test(name) ? name : undefined;
}

export function parsePull(input: string, fallback?: string): PullRef | undefined {
  const text = input.trim();
  const url =
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d{0,9})(?:\/(?:files|commits|checks|changes)(?:\/[^?#]*)?)?\/?(?:[?#].*)?$/i.exec(
      text
    );
  const match = url ?? /^(?:([^/]+\/[^/]+)#|#?)([1-9]\d{0,9})$/.exec(text);
  const repo = match && repositoryName(match[1] ?? fallback ?? "");
  if (repo && match) return { repo, number: Number(match[2]) };
}

export const pullUrl = ({ repo, number }: PullRef) => `https://github.com/${repo}/pull/${number}`;

export const pullSections = ["files", "comments", "reviews", "inline", "commits", "checks", "statuses"] as const;
export type PullSection = (typeof pullSections)[number];
export interface PullDetails {
  overview: PullOverview;
  parts: Partial<Record<PullSection, PullPage<PullEntry>>>;
  checked: number;
  errors: string[];
}
