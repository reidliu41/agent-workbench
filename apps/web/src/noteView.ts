export const modes = ["Preview", "Edit", "Raw"] as const;
export type Mode = typeof modes[number];
type Position = {
  top: number;
  left: number;
  selection?: [number, number, HTMLTextAreaElement["selectionDirection"]];
};
type Place = { mode: Mode } & Partial<Record<Mode, Position>>;
type Snapshot = {
  expanded: string[];
  top: number;
  focused?: string;
  places: [string, Place][];
};

function read(key: string): Snapshot | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null") as Snapshot | null;
    if (value && Array.isArray(value.expanded) && Array.isArray(value.places) && Number.isFinite(value.top)) return value;
  } catch { /* The browser may disable tab storage. */ }
}

// Only IDs and view coordinates belong to the tab. The Markdown stays on disk.
export class NoteView {
  private readonly key: string;
  readonly places = new Map<string, Place>();
  private readonly mounted = new Map<string, { mode: Mode; element: HTMLElement }>();
  private readonly restoring = new Set<string>();
  private saved?: Snapshot;

  constructor(readonly taskId: string) {
    this.key = "aw.notes.view.v1." + taskId;
    this.saved = read(this.key);
    for (const pair of this.saved?.places ?? []) {
      if (Array.isArray(pair) && typeof pair[0] === "string" && modes.includes(pair[1]?.mode)) {
        this.places.set(pair[0], pair[1]);
      }
    }
  }

  initialCards(entries: {id: string}[]) {
    this.restoring.clear();
    if (this.saved) {
      const existing = new Set(entries.map(item => item.id));
      for (const id of this.saved.expanded) if (existing.has(id)) this.restoring.add(id);
      // An empty selection is intentional. Fall back only if the open files disappeared.
      if (this.restoring.size || !this.saved.expanded.length) return new Set(this.restoring);
    }
    return new Set(entries.slice(0, 1).map(item => item.id));
  }

  private remember(id: string, mode: Mode, element: HTMLElement) {
    const position: Position = { top: element.scrollTop, left: element.scrollLeft };
    if (element instanceof HTMLTextAreaElement) {
      position.selection = [element.selectionStart, element.selectionEnd, element.selectionDirection];
    }
    this.places.set(id, { ...this.places.get(id), mode, [mode]: position });
  }

  attach(id: string, mode: Mode, element: HTMLElement) {
    this.mounted.set(id, { mode, element });
    const position = this.places.get(id)?.[mode];
    const restoring = this.restoring.delete(id);
    if (element instanceof HTMLTextAreaElement) {
      if ((restoring ? id === this.saved?.focused : mode === "Edit") && !element.closest('.session-pane[data-active="false"]')) {
        element.focus({ preventScroll: true });
      }
      const selection = position?.selection;
      if (selection && Number.isInteger(selection[0]) && Number.isInteger(selection[1])) {
        const direction = selection[2] === "forward" || selection[2] === "backward" ? selection[2] : "none";
        element.setSelectionRange(selection[0], selection[1], direction);
      }
    }
    // Focusing and setting the caret can scroll the editor independently.
    if (position) {
      element.scrollLeft = position.left;
      element.scrollTop = position.top;
    }
    return () => {
      this.remember(id, mode, element);
      this.mounted.delete(id);
    };
  }

  watch(list: HTMLElement) {
    list.scrollTop = this.saved?.top ?? 0;
    const save = () => {
      if (!list.clientHeight) return;
      let focused: string | undefined;
      for (const [id, { mode, element }] of this.mounted) {
        this.remember(id, mode, element);
        if (element === document.activeElement) focused = id;
      }
      const expanded = Array.from(list.querySelectorAll<HTMLElement>('[data-note-id][data-expanded="true"]'), el => el.dataset.noteId!);
      this.saved = { expanded, top: list.scrollTop, focused, places: [...this.places] };
      try { sessionStorage.setItem(this.key, JSON.stringify(this.saved)); }
      catch { /* The pane still keeps its in-memory positions. */ }
    };
    const hidden = () => { if (document.hidden) save(); };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      save();
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", hidden);
    };
  }
}
