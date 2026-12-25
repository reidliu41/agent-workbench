import {
  countPanes,
  parseShellLayout,
  SHELL_ID_MAX,
  SHELL_MAX_DEPTH,
  SHELL_MAX_PANES,
  SHELL_MAX_TABS,
  SHELL_NAME_MAX,
  ShellLayoutError,
  type ShellNode,
  shellLeaves,
  validateShellChange,
} from "@agent-workbench/protocol";
import { describe, expect, it } from "vitest";
import { ShellLayouts } from "../../../../apps/server/src/shellLayouts";

describe("shellLayout fail-closed parsing", () => {
  it("accepts a plain leaf layout", () => {
    const layout = parseShellLayout({ version: 1, tabs: [{ id: "main", name: "Shell" }] });
    expect(layout.tabs).toHaveLength(1);
    expect(layout.tabs.flatMap(shellLeaves)).toEqual([{ id: "main", name: "Shell" }]);
  });

  it("rejects non-objects, arrays, missing version and oversized versions", () => {
    expect(() => parseShellLayout(null)).toThrow(ShellLayoutError);
    expect(() => parseShellLayout([])).toThrow(ShellLayoutError);
    expect(() => parseShellLayout({ tabs: [] })).toThrow(ShellLayoutError);
    expect(() => parseShellLayout({ version: 1000001, tabs: [] })).toThrow(ShellLayoutError);
    expect(() => parseShellLayout({ version: -1, tabs: [] })).toThrow(ShellLayoutError);
  });

  it("rejects missing tabs, too many tabs and duplicate pane ids", () => {
    expect(() => parseShellLayout({ version: 1 })).toThrow(ShellLayoutError);
    expect(() =>
      parseShellLayout({
        version: 1,
        tabs: Array.from({ length: SHELL_MAX_TABS + 1 }, (_, index) => ({
          id: `t${index}`,
          name: "T",
        })),
      }),
    ).toThrow(ShellLayoutError);
    expect(() =>
      parseShellLayout({
        version: 1,
        tabs: [
          { id: "main", name: "A" },
          { id: "main", name: "B" },
        ],
      }),
    ).toThrow(ShellLayoutError);
  });

  it("caps pane count and nesting depth fail-closed", () => {
    const deep = {
      id: "r",
      axis: "down",
      ratio: 0.5,
      first: { id: "a", name: "A" },
      second: { id: "b", name: "B" },
    };
    let node: unknown = deep;
    for (let index = 0; index < SHELL_MAX_DEPTH; index++)
      node = {
        id: `l${index}`,
        axis: "right",
        ratio: 0.5,
        first: node,
        second: { id: `z${index}`, name: "Z" },
      };
    expect(() => parseShellLayout({ version: 1, tabs: [node as never] })).toThrow(ShellLayoutError);
    const wide: ShellNode = {
      id: "r",
      axis: "down",
      ratio: 0.5,
      first: { id: "a", name: "A" },
      second: { id: "b", name: "B" },
    };
    expect(countPanes(wide)).toBe(2);
  });

  it("validates pane ids, names and reject unknown fields", () => {
    expect(() =>
      parseShellLayout({ version: 1, tabs: [{ id: "../escape", name: "Shell" }] }),
    ).toThrow(ShellLayoutError);
    expect(() =>
      parseShellLayout({ version: 1, tabs: [{ id: "a".repeat(SHELL_ID_MAX + 1), name: "Shell" }] }),
    ).toThrow(ShellLayoutError);
    expect(() => parseShellLayout({ version: 1, tabs: [{ id: "main", name: "" }] })).toThrow(
      ShellLayoutError,
    );
    expect(() =>
      parseShellLayout({
        version: 1,
        tabs: [{ id: "main", name: "x".repeat(SHELL_NAME_MAX + 1) }],
      }),
    ).toThrow(ShellLayoutError);
    expect(() =>
      parseShellLayout({ version: 1, tabs: [{ id: "main", name: "Shell" }], hidden: true }),
    ).toThrow(ShellLayoutError);
    expect(() =>
      parseShellLayout({ version: 1, tabs: [{ id: "main", name: "Shell", hidden: true }] }),
    ).toThrow(ShellLayoutError);
    expect(() =>
      parseShellLayout({
        version: 1,
        tabs: [
          {
            id: "s",
            axis: "down",
            ratio: 0.5,
            first: { id: "a", name: "A" },
            second: { id: "b", name: "B" },
            hidden: true,
          },
        ],
      }),
    ).toThrow(ShellLayoutError);
    const nullName = `Shell${String.fromCharCode(0)}name`;
    expect(() => parseShellLayout({ version: 1, tabs: [{ id: "main", name: nullName }] })).toThrow(
      ShellLayoutError,
    );
    const escapeName = `Shell${String.fromCharCode(27)}name`;
    expect(() =>
      parseShellLayout({ version: 1, tabs: [{ id: "main", name: escapeName }] }),
    ).toThrow(ShellLayoutError);
  });

  it("rejects oversized pane totals fail-closed", () => {
    const leaf = (id: string) => ({ id, name: id });
    const split = (id: string, first: unknown, second: unknown) => ({
      id,
      axis: "down",
      ratio: 0.5,
      first,
      second,
    });
    let group = 0;
    const pair = (nodes: unknown[]): unknown => {
      if (nodes.length === 1) return nodes[0];
      const half = Math.ceil(nodes.length / 2);
      group += 1;
      return split(`g${group}`, pair(nodes.slice(0, half)), pair(nodes.slice(half)));
    };
    const leaves = Array.from({ length: SHELL_MAX_PANES }, (_, index) => leaf(`p${index}`));
    const root = pair(leaves);
    expect(countPanes(root as never)).toBe(SHELL_MAX_PANES);
    const over = pair([...leaves, leaf("extra")]);
    expect(countPanes(over as never)).toBe(SHELL_MAX_PANES + 1);
    expect(() => parseShellLayout({ version: 1, tabs: [over as never] })).toThrow(ShellLayoutError);
    expect(parseShellLayout({ version: 1, tabs: [root as never] }).tabs).toHaveLength(1);
  });
});

describe("validateShellChange fail-closed", () => {
  it("accepts a rename change", () => {
    expect(validateShellChange({ action: "rename", id: "main", name: "Logs" })).toEqual({
      action: "rename",
      id: "main",
      name: "Logs",
    });
  });

  it("rejects unknown actions, missing ids and oversized names", () => {
    expect(() => validateShellChange({ action: "explode", id: "main" })).toThrow(ShellLayoutError);
    expect(() => validateShellChange({ action: "rename", name: "Logs" })).toThrow(ShellLayoutError);
    expect(() =>
      validateShellChange({ action: "rename", id: "main", name: "x".repeat(SHELL_NAME_MAX + 1) }),
    ).toThrow(ShellLayoutError);
    expect(() => validateShellChange({ action: "close", id: "../../etc" })).toThrow(
      ShellLayoutError,
    );
    expect(() => validateShellChange(null)).toThrow(ShellLayoutError);
  });

  it("rejects resize changes without a sane ratio", () => {
    expect(() => validateShellChange({ action: "resize", id: "s", ratio: 2 })).toThrow(
      ShellLayoutError,
    );
    expect(() => validateShellChange({ action: "resize", id: "s", ratio: -1 })).toThrow(
      ShellLayoutError,
    );
    expect(() => validateShellChange({ action: "resize", id: "s" })).toThrow(ShellLayoutError);
  });
});

describe("ShellLayouts.change rejects oversized splits atomically", () => {
  it("keeps the stored layout intact when a split exceeds the depth cap", () => {
    const layouts = new ShellLayouts();
    const taskId = "task-1";
    const initial = layouts.get(taskId);
    expect(initial.tabs).toHaveLength(1);
    const initialTab = initial.tabs[0];
    if (!initialTab) throw new Error("expected the initial Shell tab");
    let leafId = initialTab.id;
    let layout = initial;
    for (let index = 0; index < SHELL_MAX_DEPTH; index++) {
      const action: "down" | "right" = index % 2 === 0 ? "down" : "right";
      const result = layouts.change(taskId, { action, id: leafId });
      layout = result.layout;
      if (!result.created) throw new Error("expected the split to create a Shell");
      leafId = result.created;
    }
    expect(layout.tabs.flatMap(shellLeaves)).toHaveLength(SHELL_MAX_DEPTH + 1);
    expect(() => layouts.change(taskId, { action: "down", id: leafId })).toThrow(ShellLayoutError);
    expect(layouts.get(taskId)).toEqual(layout);
    const renamed = layouts.change(taskId, { action: "rename", id: "main", name: "Main shell" });
    expect(renamed.layout.version).toBe(layout.version + 1);
    expect(renamed.layout.tabs.flatMap(shellLeaves)).toHaveLength(SHELL_MAX_DEPTH + 1);
    const added = layouts.change(taskId, { action: "tab", id: "main" });
    expect(added.layout.tabs).toHaveLength(2);
    expect(added.created).toBeDefined();
  });
});
