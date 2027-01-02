import { createHash } from "node:crypto";
import type { PullRef, ReviewOriginal } from "@agent-workbench/protocol";
import { documentReplies } from "./documentReply.js";
import { assertSessionId } from "../security/sessionId.js";

// Only import a labelled, delimited recommendation. A code example, a quote in
// an explanation or a translation following the comment is not part of it.
const label = /^(?:(?:推荐|建议|最终|原始|英文|中文|行级|可直接提交的|的|pr|review|suggested|recommended|final|inline|english|draft|original)\s*)*(?:comment|评论|评审意见|英文建议|英文原文)\s*[:：]?$/i;
const quoted = /^ {0,3}> ?/;
const fence = /^ {0,3}(`{3,}|~{3,})\s*([\w-]*)\s*$/;
const blob = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/blob\/([a-f0-9]{40,64})\/([^\s?#)]+)#L(\d+)(?:-L?(\d+))?/gi;

function location(context: string, repo: string) {
  const links = [...context.matchAll(blob)];
  if (links.length !== 1) return;
  const [, owner, originalSha, raw, first, last] = links[0]!;
  if (owner?.toLowerCase() !== repo.toLowerCase()) return;
  try {
    const path = decodeURIComponent(raw!);
    if (path.split("/").some(p => !p || p === "." || p === "..") || /[\x00-\x1f\x7f]/.test(path)) return;
    const line = Number(last ?? first);
    if (!Number.isSafeInteger(line) || !Number(first) || line < Number(first)) return;
    return { path, line, start: last ? Number(first) : undefined, originalSha };
  } catch { return; }
}

export function extractReviewOriginals(text: string, target: PullRef): ReviewOriginal[] {
  const lines = text.split(/\r?\n/);
  const items: ReviewOriginal[] = [];
  let inside = "";
  let boundary = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (inside) {
      if (line.trim() === inside) inside = "";
      continue;
    }
    const delimiter = fence.exec(line);
    if (delimiter) { inside = delimiter[1]!; continue; }
    if (line.length > 100) continue;
    const heading = line.replace(/^#{1,6}\s+/, "").replace(/\*\*/g, "").trim();
    if (!label.test(heading)) continue;
    let j = i + 1;
    while (j < lines.length && !lines[j]!.trim()) j++;
    const block = fence.exec(lines[j] ?? "");
    const bodyLines: string[] = [];
    if (block && /^(?:md|markdown|text|plaintext)?$/i.test(block[2]!)) {
      j++;
      while (j < lines.length && lines[j]!.trim() !== block[1]) bodyLines.push(lines[j++]!);
      if (j === lines.length) break;
      j++;
    } else {
      while (j < lines.length && quoted.test(lines[j]!)) bodyLines.push(lines[j++]!.replace(quoted, ""));
    }
    const body = bodyLines.join("\n");
    if (!body.trim()) continue;
    if (body.length > 16000 || body.includes("\0")) return [];
    const context = lines.slice(Math.max(boundary, i - 24), i).join("\n").slice(-2048);
    const content = {
      title: body.trim().split("\n", 1)[0]!.slice(0, 72), body, side: "RIGHT" as const,
      path: "", line: 0, ...location(context, target.repo),
    };
    const key = createHash("sha256").update(JSON.stringify([target.repo, target.number, content])).digest("hex").slice(0, 24);
    items.push({ ...content, key });
    if (items.length >= 8) break;
    boundary = j;
    i = j - 1;
  }
  return items;
}

export async function reviewOriginals(ref: PullRef, backend: string, session: string, path?: string, latestOnly = false) {
  assertSessionId(session, backend);
  let count = 0;
  for await (const { text } of documentReplies(backend, session, path)) {
    // Don't reach back through another PR to recover an unrelated draft.
    for (const [, repo, number] of text.matchAll(/(?:https:\/\/github\.com\/|(?<![\w.\/-]))([\w.-]{1,100}\/[\w.-]{1,100})(?:\/pull\/|#)(\d+)\b/gi)) {
      if (repo!.toLowerCase() !== ref.repo.toLowerCase() || Number(number) !== ref.number) return [];
    }
    const originals = extractReviewOriginals(text, ref);
    if (originals.length || latestOnly || ++count === 6) return originals;
  }
  return [];
}
