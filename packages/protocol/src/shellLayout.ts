// A tab contains a single terminal or a tree of resizable splits. Pane IDs
// survive reconnects. A shellId instead identifies one particular PTY.
export interface ShellPane { id: string; name: string }
export interface ShellSplit {
  id: string;
  axis: "down" | "right";
  ratio: number;
  first: ShellNode;
  second: ShellNode;
}
export type ShellNode = ShellSplit | ShellPane;
export interface ShellLayout { version: number; tabs: ShellNode[] }
export type ShellChange =
  | { action: "tab" | "down" | "right"; id: string }
  | { action: "rename"; id: string; name: string }
  | { action: "resize"; id: string; ratio: number }
  | { action: "close"; id: string; confirm?: { shellId: string; revision: number } };
export interface ShellResult {
  layout: ShellLayout;
  created?: string;
  confirm?: { shellId: string; revision: number };
}

export function shellLeaves(node: ShellNode): ShellPane[] {
  return "axis" in node ? [...shellLeaves(node.first), ...shellLeaves(node.second)] : [node];
}
