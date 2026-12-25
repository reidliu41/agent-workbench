export const SHELL_SELECTION_LIMIT = 65_536;

/** Private, reusable Shell shortcuts, separate from AI prompts. */
export interface SavedShellCommand {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  pinned?: boolean;
}
export type SaveShellCommandRequest = Pick<SavedShellCommand, "title" | "content">;

export interface ShellSelectionTarget {
  paneId?: string;
  state: "new" | "ready" | "blocked";
  cwd: string;
  shellId: string | null;
  revision: number;
  reason?: string;
}

export interface RunShellSelectionRequest {
  requestId: string;
  content: string;
  target: ShellSelectionTarget;
}
