export const docKinds = ["Plan", "Analysis", "Research", "Review", "Guide", "Report", "General"] as const;
export type DocKind = typeof docKinds[number];
export type DocScope = "session" | "project" | "all";
export type DocMode = "off" | "ask" | "plans" | "all";
export interface DocOwner { backend: string; session: string; project: string }
export interface DocSummary extends DocOwner {
  id: string; title: string; kind: DocKind; preview: string; version: number;
  updated: string; created: string; pinned: boolean; total: number; done: number;
}
export interface DocVersion { version: number; title: string; kind: DocKind; updated: string }
export interface WorkbenchDoc extends DocSummary { text: string; history: DocVersion[] }
export type DocResolution = "new" | { id: string; version: number };
export interface DocConflict {
  existing: DocSummary;
  suggestedTitle: string;
  replyKey?: string;
}
export interface DocPage { items: DocSummary[]; more: boolean; mode: DocMode }
export interface DocNotice {
  id?: string;
  action: "review" | "check" | "open" | "changed" | "ask" | "failed";
  links?: import("./pulls.js").LinkedPull[];
}

// Keep the exact source offsets, including CRLF. Never rewrite code samples.
export function docTasks(text: string) {
  const tasks: { at: number; done: boolean; label: string }[] = [];
  let fence = "";
  for (const row of text.matchAll(/^([^\r\n]+)/gm)) {
    const line = row[0];
    const mark = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = "";
      continue;
    }
    if (mark) { fence = mark; continue; }
    const match = /^( {0,3}(?:[-+*]|\d+[.)])\s+\[)([ xX])\]\s+(.+)/.exec(line);
    if (match) tasks.push({ at: row.index! + match[1]!.length, done: match[2] !== " ", label: match[3]!.trim() });
  }
  return tasks;
}
