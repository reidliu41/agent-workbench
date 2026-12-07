export const SESSION_BOARD_COLUMNS = ["todo", "doing", "done"] as const;
export type SessionBoardColumn = typeof SESSION_BOARD_COLUMNS[number];
export type SessionBoardState = Record<SessionBoardColumn, string[]>;

export interface MoveSessionBoardRequest {
  backendId: string;
  sessionId: string;
  column: SessionBoardColumn;
  beforeSessionId?: string;
}

/** Saved ordering first; newly discovered sessions always enter To do. */
export function populateSessionBoard(saved: Partial<SessionBoardState>, sessionIds: string[]): SessionBoardState {
  const board: SessionBoardState = { todo: [], doing: [], done: [] };
  const seen = new Set<string>();
  for (const column of SESSION_BOARD_COLUMNS) {
    for (const id of Array.isArray(saved[column]) ? saved[column]! : []) {
      if (typeof id === "string" && !seen.has(id)) {
        board[column].push(id);
        seen.add(id);
      }
    }
  }
  for (const id of sessionIds) {
    if (!seen.has(id)) { board.todo.push(id); seen.add(id); }
  }
  return board;
}

export function moveSessionOnBoard(saved: SessionBoardState, sessionIds: string[], move: Omit<MoveSessionBoardRequest, "backendId">): SessionBoardState {
  const board = populateSessionBoard(saved, sessionIds);
  if (move.beforeSessionId === move.sessionId) return board;
  for (const column of SESSION_BOARD_COLUMNS) board[column] = board[column].filter((id) => id !== move.sessionId);
  const target = board[move.column];
  const index = move.beforeSessionId ? target.indexOf(move.beforeSessionId) : -1;
  target.splice(index < 0 ? target.length : index, 0, move.sessionId);
  return board;
}
