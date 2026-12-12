export const SHELL_SELECTION_LIMIT = 65_536;

export interface ShellSelectionTarget {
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
