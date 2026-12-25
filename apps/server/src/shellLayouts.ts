import { randomUUID } from "node:crypto";
import { shellLeaves, type ShellChange, type ShellLayout, type ShellNode, type ShellPane, type ShellResult } from "@agent-workbench/protocol";

const initial: ShellLayout = { version: 0, tabs: [{ id: "main", name: "Shell" }] };

function invalid(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 409 });
}

// Owned by the session host, like the PTYs. No disk writes, background jobs
// or per-session allocation until the user changes the default layout.
export class ShellLayouts {
  private layouts = new Map<string, ShellLayout>();
  private directories = new Map<string, string>();
  private version = 0;

  get(taskId: string): ShellLayout { return this.layouts.get(taskId) ?? initial; }
  directory(id: string): string | undefined { return this.directories.get(id); }
  started(id: string): void { this.directories.delete(id); }

  require(taskId: string, id: string): ShellPane {
    const pane = this.get(taskId).tabs.flatMap(shellLeaves).find(pane => pane.id === id);
    return pane ?? invalid("This Shell was closed. Choose another terminal.");
  }

  forget(taskId: string): void {
    for (const pane of this.get(taskId).tabs.flatMap(shellLeaves)) this.directories.delete(pane.id);
    this.layouts.delete(taskId);
  }

  change(taskId: string, change: ShellChange, cwd?: string): ShellResult {
    const current = this.get(taskId);
    const panes = current.tabs.flatMap(shellLeaves);
    let created: ShellPane | undefined, matched = false;
    if (change.action !== "resize") this.require(taskId, change.id);
    if (change.action === "tab" || change.action === "down" || change.action === "right") {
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
    if (created && cwd) this.directories.set(created.id, cwd);
    if (change.action === "close") this.directories.delete(change.id);
    const layout = { tabs, version: ++this.version };
    if (tabs.length) this.layouts.set(taskId, layout);
    else this.layouts.delete(taskId);
    return { layout, created: created?.id };
  }
}
