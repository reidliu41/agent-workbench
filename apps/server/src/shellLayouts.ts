import { randomUUID } from "node:crypto";
import {
  SHELL_MAX_PANES,
  SHELL_MAX_TABS,
  countPanes,
  parseShellLayout,
  shellLeaves,
  validateShellChange,
  type ShellChange,
  type ShellLayout,
  type ShellNode,
  type ShellPane,
  type ShellResult,
} from "@agent-workbench/protocol";

const initial: ShellLayout = { version: 0, tabs: [{ id: "main", name: "Shell" }] };

function invalid(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 409 });
}

function safeDirectory(cwd: string | undefined): string | undefined {
  if (typeof cwd !== "string" || !cwd.length || cwd.length > 4096 || cwd.includes("\0") || !cwd.startsWith("/")) return undefined;
  return cwd;
}

// Owned by the session host, like the PTYs. No disk writes, background jobs
// or per-session allocation until the user changes the default layout.
export class ShellLayouts {
  private layouts = new Map<string, ShellLayout>();
  private directories = new Map<string, string>();
  private version = 0;

  get(taskId: string): ShellLayout { return parseShellLayout(this.layouts.get(taskId) ?? initial); }
  directory(id: string): string | undefined { return safeDirectory(this.directories.get(id)); }
  started(id: string): void { this.directories.delete(id); }

  require(taskId: string, id: string): ShellPane {
    const pane = this.get(taskId).tabs.flatMap(shellLeaves).find(pane => pane.id === id);
    return pane ?? invalid("This Shell was closed. Choose another terminal.");
  }

  forget(taskId: string): void {
    for (const pane of this.get(taskId).tabs.flatMap(shellLeaves)) this.directories.delete(pane.id);
    this.layouts.delete(taskId);
  }

  clearAll(): void {
    this.layouts.clear();
    this.directories.clear();
    this.version = 0;
  }

  change(taskId: string, change: ShellChange, cwd?: string): ShellResult {
    change = validateShellChange(change);
    const current = this.get(taskId);
    const panes = current.tabs.flatMap(shellLeaves);
    let created: ShellPane | undefined, matched = false;
    if (change.action !== "resize") this.require(taskId, change.id);
    if (change.action === "tab" || change.action === "down" || change.action === "right") {
      if (change.action === "tab" && current.tabs.length >= SHELL_MAX_TABS) invalid("Too many Shell tabs.");
      if (panes.length >= SHELL_MAX_PANES) invalid("Too many Shell panes.");
      const names = new Set(panes.map(pane => pane.name));
      let index = 2;
      while (names.has(`Shell ${index}`)) index++;
      created = { id: randomUUID(), name: `Shell ${index}` };
    }
    const edit = (node: ShellNode): ShellNode | undefined => {
      if ("axis" in node) {
        if (node.id === change.id && change.action === "resize") {
          matched = true;
          return { ...node, ratio: change.ratio };
        }
        const first = edit(node.first), second = edit(node.second);
        if (!first || !second) return first ?? second;
        return first === node.first && second === node.second ? node : { ...node, first, second };
      }
      if (node.id !== change.id) return node;
      switch (change.action) {
        case "close": return undefined;
        case "rename": {
          const name = change.name.trim();
          if (!name || panes.some(p => p.id !== node.id && p.name === name)) invalid("Choose a unique, non-empty Shell name.");
          return { ...node, name };
        }
        case "right": case "down":
          return { id: randomUUID(), axis: change.action, first: node, second: created!, ratio: .5 };
        default: return node;
      }
    };
    const tabs = current.tabs.map(edit).filter((n): n is ShellNode => !!n);
    if (change.action === "resize" && !matched) invalid("This divider no longer exists.");
    if (change.action === "tab") tabs.push(created!);
    const panesAfter = tabs.reduce((total, tab) => total + countPanes(tab), 0);
    if (panesAfter > SHELL_MAX_PANES) invalid("Too many Shell panes.");
    // Validate the candidate on a throwaway object before touching any state.
    // Storing an invalid layout first (for example one nested deeper than
    // SHELL_MAX_DEPTH) would poison every later get() and change() call.
    const candidate: ShellLayout = { tabs, version: this.version + 1 };
    const validated = parseShellLayout(candidate);
    this.version = validated.version;
    const recorded = safeDirectory(cwd);
    if (created && recorded) this.directories.set(created.id, recorded);
    if (change.action === "close") this.directories.delete(change.id);
    if (validated.tabs.length) this.layouts.set(taskId, validated);
    else this.layouts.delete(taskId);
    return { layout: validated, created: created?.id };
  }
}
