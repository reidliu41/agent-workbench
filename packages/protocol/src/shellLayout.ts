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

export const SHELL_NAME_MAX = 48;
export const SHELL_ID_MAX = 64;
export const SHELL_MAX_TABS = 8;
export const SHELL_MAX_PANES = 12;
export const SHELL_MAX_DEPTH = 6;
export const SHELL_VERSION_MAX = 1_000_000;
export const SHELL_ID_PATTERN = /^[a-zA-Z0-9-]{1,64}$/;
const LAYOUT_KEYS = new Set(["version", "tabs"]);
const SPLIT_KEYS = new Set(["id", "axis", "ratio", "first", "second"]);
const PANE_KEYS = new Set(["id", "name"]);

export class ShellLayoutError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

export function shellLeaves(node: ShellNode): ShellPane[] {
  return "axis" in node ? [...shellLeaves(node.first), ...shellLeaves(node.second)] : [node];
}

export function countPanes(node: ShellNode): number {
  return "axis" in node ? countPanes(node.first) + countPanes(node.second) : 1;
}

function fail(message: string): never {
  throw new ShellLayoutError(message);
}

function readString(value: unknown, field: string, max = SHELL_NAME_MAX): string {
  if (typeof value !== "string" || !value.length || value.length > max) fail(`Invalid Shell ${field}.`);
  return value;
}

// C0 control characters and DEL, rejected in parsed and renamed shell names alike.
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function rejectUnknownKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>, kind: string): void {
  for (const key of Object.keys(record)) if (!allowed.has(key)) fail(`Invalid Shell ${kind} field.`);
}

/** Fail-closed layout parsing. Unknown shapes, unknown fields, unbounded trees and duplicate panes never parse. */
export function parseShellLayout(value: unknown): ShellLayout {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("Invalid Shell layout.");
  const source = value as Record<string, unknown>;
  rejectUnknownKeys(source, LAYOUT_KEYS, "layout");
  const version = source.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0 || version > SHELL_VERSION_MAX) fail("Invalid Shell layout version.");
  if (!Array.isArray(source.tabs)) fail("Invalid Shell layout tabs.");
  if (source.tabs.length > SHELL_MAX_TABS) fail("Too many Shell tabs.");
  const seen = new Set<string>();
  const parseNode = (node: unknown, depth: number): ShellNode => {
    if (depth > SHELL_MAX_DEPTH) fail("Shell splits are nested too deeply.");
    if (typeof node !== "object" || node === null || Array.isArray(node)) fail("Invalid Shell node.");
    const record = node as Record<string, unknown>;
    if ("axis" in record) {
      rejectUnknownKeys(record, SPLIT_KEYS, "split");
      const axis = record.axis;
      if (axis !== "down" && axis !== "right") fail("Invalid Shell split axis.");
      const id = readString(record.id, "split id", SHELL_ID_MAX);
      if (!SHELL_ID_PATTERN.test(id)) fail("Invalid Shell split id.");
      if (seen.has(id)) fail("Duplicate Shell split id.");
      seen.add(id);
      const ratio = record.ratio;
      if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) fail("Invalid Shell split ratio.");
      if (!("first" in record) || !("second" in record)) fail("Invalid Shell split children.");
      return { id, axis, ratio, first: parseNode(record.first, depth + 1), second: parseNode(record.second, depth + 1) };
    }
    rejectUnknownKeys(record, PANE_KEYS, "pane");
    const id = readString(record.id, "pane id", SHELL_ID_MAX);
    if (!SHELL_ID_PATTERN.test(id)) fail("Invalid Shell pane id.");
    if (seen.has(id)) fail("Duplicate Shell pane id.");
    seen.add(id);
    const name = readString(record.name, "pane name");
    if (hasControlCharacter(name)) fail("Invalid Shell pane name.");
    return { id, name };
  };
  const tabs = source.tabs.map((node) => parseNode(node, 0));
  const panes = tabs.reduce((total, tab) => total + countPanes(tab), 0);
  if (panes > SHELL_MAX_PANES) fail("Too many Shell panes.");
  return { version, tabs };
}

/** Fail-closed change validation. A crafted change never reaches the layout tree. */
export function validateShellChange(value: unknown): ShellChange {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("Invalid Shell change.");
  const change = value as Record<string, unknown>;
  const action = change.action;
  if (action !== "tab" && action !== "down" && action !== "right" && action !== "rename" && action !== "resize" && action !== "close") fail("Invalid Shell action.");
  const id = readString(change.id, "Shell id", SHELL_ID_MAX);
  if (!SHELL_ID_PATTERN.test(id)) fail("Invalid Shell id.");
  if (action === "rename") {
    const name = change.name;
    if (typeof name !== "string" || !name.length || name.length > SHELL_NAME_MAX || hasControlCharacter(name)) fail("Invalid Shell name.");
    const renamed: ShellChange = { action: "rename", id, name };
    return renamed;
  }
  if (action === "resize") {
    const ratio = change.ratio;
    if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) fail("Invalid Shell ratio.");
    const resized: ShellChange = { action: "resize", id, ratio };
    return resized;
  }
  if (action === "close") {
    const confirm = change.confirm;
    if (confirm !== undefined) {
      if (typeof confirm !== "object" || confirm === null || Array.isArray(confirm)) fail("Invalid close confirmation.");
      const record = confirm as Record<string, unknown>;
      const shellId = record.shellId;
      const revision = record.revision;
      if (typeof shellId !== "string" || typeof revision !== "number" || !Number.isInteger(revision) || revision < 0) fail("Invalid close confirmation.");
      const closed: ShellChange = { action: "close", id, confirm: { shellId, revision } };
      return closed;
    }
    const closed: ShellChange = { action: "close", id };
    return closed;
  }
  if (action === "tab") { const created: ShellChange = { action: "tab", id }; return created; }
  if (action === "down") { const splitDown: ShellChange = { action: "down", id }; return splitDown; }
  const splitRight: ShellChange = { action: "right", id };
  return splitRight;
}
