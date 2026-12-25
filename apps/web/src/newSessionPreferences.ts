import { SESSION_BOARD_COLUMNS, type SessionBoardColumn } from "@agent-workbench/protocol";

export const newSessionPreferenceKeys = {
  column: "agent-workbench.new-session.column",
  split: "agent-workbench.new-session.right",
  tab: "agent-workbench.new-session.tab",
} as const;

function readString(key: string): string | undefined {
  try {
    return window.localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeString(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Keep the dialog usable when browser storage is unavailable.
  }
}

// Stored preferences are untrusted. Only exact matches from the allowlist are
// accepted so a tampered value cannot select a different backend or lane.
export function readAllowedChoice<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const stored = readString(key);
  return allowed.find((choice) => choice === stored) ?? fallback;
}

export function readStoredBoardColumn(): SessionBoardColumn {
  return readAllowedChoice(newSessionPreferenceKeys.column, SESSION_BOARD_COLUMNS, "todo");
}

export function storeBoardColumn(column: SessionBoardColumn): void {
  if (!SESSION_BOARD_COLUMNS.includes(column)) return;
  writeString(newSessionPreferenceKeys.column, column);
}

export function readStoredSplit(): boolean {
  return readString(newSessionPreferenceKeys.split) === "true";
}

export function storeSplit(open: boolean): void {
  writeString(newSessionPreferenceKeys.split, String(open));
}

export function readStoredNewTab(): boolean {
  return readString(newSessionPreferenceKeys.tab) === "true";
}

export function storeNewTab(open: boolean): void {
  writeString(newSessionPreferenceKeys.tab, String(open));
}
