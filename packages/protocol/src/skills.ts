export type SkillBackendId = "codex" | "claude" | "opencode" | "hermes";
export type SkillScope = "personal" | "project";
export const SKILL_CONTENT_LIMIT = 65536;
export const SKILL_NAME_PATTERN = "^[a-z0-9]+(?:-[a-z0-9]+)*$";

export interface SkillLocation {
  id: string;
  scope: SkillScope;
  directory: string;
  primary: boolean;
}
export interface NativeSkill {
  id: string;
  locationId: string;
  scope: SkillScope;
  name: string;
  title: string;
  description: string;
  path: string;
  content: string;
  revision: string;
  invocation: string;
}
export interface SkillLibraryResponse {
  backendId: SkillBackendId;
  locations: SkillLocation[];
  skills: NativeSkill[];
  skipped: number;
}
export interface SaveSkillRequest {
  locationId: string;
  name: string;
  content: string;
  revision?: string;
}
export interface SkillDeletionPreview {
  skill: NativeSkill;
  directory: string;
  revision: string;
  files: number;
  directories: number;
}
export interface DeleteSkillRequest {
  confirmedDirectory: string;
  revision: string;
}

/** Empty Markdown scaffolds; task instructions are supplied by the user. */
export function skillTemplate(): string {
  return `## Goal

## Inputs

## Steps

## Output

## Boundaries

`;
}

export function skillDocument(name: string, description: string, instructions: string, title?: string): string {
  if (isFullSkillDocument(instructions)) return title?.trim() ? withSkillTitle(instructions, title) : instructions;
  return `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${(title?.trim() || name).replace(/[\r\n]+/g, " ")}\n\n${instructions}`;
}

/** Pasted complete skills keep their own metadata instead of gaining a second header. */
export function isFullSkillDocument(content: string): boolean {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1];
  return header !== undefined && /^(?:name|"name"|'name')[ \t]*:/m.test(header);
}

/** Read a display title without changing native YAML or requiring an H1. */
export function skillTitle(content: string, fallback: string): string {
  return skillHeading(content)?.title || fallback;
}

/** An explicitly entered display title wins over an imported H1. Everything
 * else, including native YAML, description, examples and line endings, stays. */
export function withSkillTitle(content: string, title: string): string {
  const normalized = title.trim().replace(/[\r\n]+/g, " ");
  if (!normalized) return content;
  const heading = skillHeading(content);
  if (heading) return content.slice(0, heading.start) + `# ${normalized}` + content.slice(heading.end);
  const header = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(content)?.[0] ?? "";
  const body = content.slice(header.length), newline = content.includes("\r\n") ? "\r\n" : "\n";
  return `${header}${header ? header.endsWith("\n") ? newline : newline + newline : ""}# ${normalized}${newline}${body.startsWith(newline) ? "" : newline}${body}`;
}

function skillHeading(content: string): { title: string; start: number; end: number } | undefined {
  const offset = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(content)?.[0].length ?? 0;
  const body = content.slice(offset);
  let fence: string | undefined;
  for (const match of body.matchAll(/([^\r\n]*)(?:\r?\n|$)/g)) {
    const line = match[1]!;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = undefined;
      continue;
    }
    const heading = !fence && /^ {0,3}#\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) return { title: heading[1]!.trim(), start: offset + match.index, end: offset + match.index + line.length };
  }
  return undefined;
}
