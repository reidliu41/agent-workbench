// Note Board is global to the Workbench store. Cards have their own identity
// and lifetime, independent of linked sessions and their Study notes.
export const notePriorities = ["None", "Low", "Medium", "High", "Urgent"] as const;
export const columnColors = ["Mint", "Sky", "Amber", "Green", "Rose", "Lilac"] as const;
export type NotePriority = typeof notePriorities[number];
export type ColumnColor = typeof columnColors[number];
export type NoteColumn = { id: number; name: string; color: ColumnColor; completed: boolean; revision: number };
export type NoteLink = { backendId: import("./index.js").NativeCliSession["backendId"]; sessionId: string; title: string };
export type CheckItem = { text: string; done: boolean };
export type NoteDraft = { title: string; body: string; priority: NotePriority; due: string; checklist: CheckItem[]; columnId: number; links: NoteLink[] };
export type NoteComment = { id: number; text: string; createdAt: string };
export type BoardNote = NoteDraft & { id: number; revision: number; updatedAt: string; pinned: boolean; comments: NoteComment[] };
export type NoteSummary = Omit<BoardNote, "links" | "comments" | "body" | "checklist"> & {
  preview: string; itemCount: number; checkedCount: number; linkCount: number; commentCount: number;
};
export type NoteBoardData = { columns: NoteColumn[]; cards: NoteSummary[] };
export type NoteBoardResult = NoteBoardData & { note?: BoardNote };
export type NoteBoardAction =
  | { type: "column.add"; name: string; color: ColumnColor; completed: boolean }
  | { type: "column.edit"; id: number; revision: number; name: string; color: ColumnColor; completed: boolean }
  | { type: "column.delete" | "note.delete"; id: number; revision: number }
  | { type: "column.move"; id: number; beforeId?: number }
  | { type: "note.add"; note: NoteDraft }
  | { type: "note.edit"; id: number; revision: number; note: NoteDraft }
  | { type: "note.pin"; id: number; revision: number; pinned: boolean }
  | { type: "note.move"; id: number; revision: number; columnId: number; beforeId?: number }
  | { type: "comment.add"; id: number; text: string }
  | { type: "comment.edit"; id: number; commentId: number; text: string; revision: number }
  | { type: "comment.delete"; id: number; commentId: number; revision: number };
