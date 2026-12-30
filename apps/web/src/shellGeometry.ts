import type { ShellNode, ShellPane, ShellSplit } from "@agent-workbench/protocol";

export const shellMinimum = { width: 252, height: 190 };
export const shellGap = 9;
interface Size {
  width: number;
  height: number;
}
interface Box extends Size {
  left: number;
  top: number;
}
export interface Divider {
  split: ShellSplit;
  box: Box;
  length: number;
  min: number;
  max: number;
  offset: number;
}

export function minimum(node: ShellNode): Size {
  if (!("axis" in node)) return shellMinimum;
  const a = minimum(node.first),
    b = minimum(node.second);
  return node.axis === "down"
    ? { width: Math.max(a.width, b.width), height: a.height + shellGap + b.height }
    : { height: Math.max(a.height, b.height), width: a.width + shellGap + b.width };
}

// Keep React siblings keyed by terminal, even when their parent splits change.
// The same xterm, keyboard focus, scrollback and socket survive a rearrangement.
export function arrange(root: ShellNode, size: Size) {
  const panels: { pane: ShellPane; box: Box }[] = [],
    dividers: Divider[] = [];
  function visit(node: ShellNode, box: Box): void {
    if (!("axis" in node)) {
      panels.push({ pane: node, box });
      return;
    }
    const down = node.axis === "down",
      dimension = down ? "height" : "width",
      position = down ? "top" : "left";
    const length = box[dimension] - shellGap,
      start = box[position];
    const min = minimum(node.first)[dimension],
      max = length - minimum(node.second)[dimension];
    const offset = Math.max(min, Math.min(max, Math.round(node.ratio * length)));
    dividers.push({
      split: node,
      length,
      min,
      max,
      offset,
      box: { ...box, [position]: start + offset, [dimension]: shellGap },
    });
    visit(node.first, { ...box, [dimension]: offset });
    visit(node.second, {
      ...box,
      [position]: start + offset + shellGap,
      [dimension]: length - offset,
    });
  }
  visit(root, { ...size, left: 0, top: 0 });
  return { panels, dividers };
}
