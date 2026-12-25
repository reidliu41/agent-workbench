import type { ShellLayout } from "@agent-workbench/protocol";
import { describe, expect, it } from "vitest";
import { arrange, minimum, shellGap, shellMinimum } from "../shellGeometry";

describe("shellGeometry minimum", () => {
  it("returns the pane minimum for a leaf", () => {
    expect(minimum({ id: "main", name: "Shell" })).toEqual(shellMinimum);
  });

  it("stacks vertical minimums along the split axis", () => {
    const node = {
      id: "s",
      axis: "down" as const,
      ratio: 0.5,
      first: { id: "a", name: "A" },
      second: { id: "b", name: "B" },
    };
    expect(minimum(node)).toEqual({
      width: shellMinimum.width,
      height: shellMinimum.height * 2 + shellGap,
    });
  });

  it("sides horizontal minimums along the split axis", () => {
    const node = {
      id: "s",
      axis: "right" as const,
      ratio: 0.5,
      first: { id: "a", name: "A" },
      second: { id: "b", name: "B" },
    };
    expect(minimum(node)).toEqual({
      width: shellMinimum.width * 2 + shellGap,
      height: shellMinimum.height,
    });
  });
});

describe("shellGeometry arrange", () => {
  const layout: ShellLayout = {
    version: 1,
    tabs: [
      {
        id: "tab",
        axis: "down",
        ratio: 0.5,
        first: { id: "main", name: "Shell" },
        second: { id: "logs", name: "Logs" },
      },
    ],
  };
  const node = layout.tabs[0]!;

  it("fills the canvas and keeps React sibling keys stable", () => {
    const { panels, dividers } = arrange(node, { width: 600, height: 800 });
    expect(panels.map((panel) => panel.pane.id)).toEqual(["main", "logs"]);
    expect(panels[0]!.box).toEqual({ left: 0, top: 0, width: 600, height: 396 });
    expect(panels[1]!.box).toEqual({ left: 0, top: 405, width: 600, height: 395 });
    expect(dividers).toHaveLength(1);
    expect(dividers[0]!.box).toEqual({ left: 0, top: 396, width: 600, height: shellGap });
  });

  it("clamps the divider offset to each side minimum", () => {
    const tiny = arrange({ ...node, ratio: 0.01 }, { width: 300, height: 600 });
    const offset = tiny.dividers[0]!.offset;
    expect(offset).toBeGreaterThanOrEqual(tiny.dividers[0]!.min);
    const huge = arrange({ ...node, ratio: 0.99 }, { width: 300, height: 600 });
    expect(huge.dividers[0]!.offset).toBeLessThanOrEqual(huge.dividers[0]!.max);
    expect(huge.dividers[0]!.offset).toBeGreaterThanOrEqual(huge.dividers[0]!.min);
  });

  it("sides side-by-side panes horizontally", () => {
    const side = {
      id: "s",
      axis: "right" as const,
      ratio: 0.4,
      first: { id: "a", name: "A" },
      second: { id: "b", name: "B" },
    };
    const { panels, dividers } = arrange(side, { width: 800, height: 300 });
    expect(panels[0]!.box.width).toBe(316);
    expect(panels[1]!.box.left).toBe(325);
    expect(dividers[0]!.box.width).toBe(shellGap);
  });
});
