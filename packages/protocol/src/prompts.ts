/** Reusable prompts belong to Workbench, independently of native CLI sessions. */
export interface SavedPrompt {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  pinned?: boolean;
}

export type SavePromptRequest = Pick<SavedPrompt, "title" | "content">;

export const PROMPT_TITLE_LIMIT = 100;
export const PROMPT_CONTENT_LIMIT = 65536;
// Keep whitespace and indentation, but exclude terminal control sequences.
export const PROMPT_CONTROL_PATTERN = "[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f]";

/** Stable display-only partition; stored order stays available when unpinning. */
export function pinnedFirst<T extends { pinned?: boolean }>(items: T[]): T[] {
  return [...items.filter((item) => item.pinned), ...items.filter((item) => !item.pinned)];
}
