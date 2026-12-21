export const SESSION_BOARD_COLUMNS = ["todo", "doing", "done"] as const;
export type SessionBoardColumn = typeof SESSION_BOARD_COLUMNS[number];
export type SessionBoardState = Record<SessionBoardColumn, string[]> & {
  /** Keep a deliberate To do arrangement until a card has newer activity. */
  todoOrderedAt?: string;
};
export type BoardSession = string | { id: string; lastUpdated: string };

export interface MoveSessionBoardRequest {
  backendId: string;
  sessionId: string;
  column: SessionBoardColumn;
  beforeSessionId?: string;
}

/** Catalogs are already newest first. Only To do follows catalog order. */
export function populateSessionBoard(saved: Partial<SessionBoardState>, sessions: readonly BoardSession[]): SessionBoardState {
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
  if (typeof saved.todoOrderedAt === "string") board.todoOrderedAt = saved.todoOrderedAt;
  const prior = new Set(board.todo);
  board.todo = [];
  for (const session of sessions) {
    const id = typeof session === "string" ? session : session.id;
    if (seen.has(id)) {
      if (board.todoOrderedAt && (typeof session === "string" || session.lastUpdated <= board.todoOrderedAt)) continue;
      if (!prior.delete(id)) continue;
    }
    board.todo.push(id);
    seen.add(id);
  }
  // Preserve manually placed cards and IDs temporarily absent from the catalog.
  for (const id of prior) board.todo.push(id);
  return board;
}

export function moveSessionOnBoard(saved: SessionBoardState, sessions: readonly BoardSession[], move: Omit<MoveSessionBoardRequest, "backendId">): SessionBoardState {
  const board = populateSessionBoard(saved, sessions);
  if (move.beforeSessionId === move.sessionId) return board;
  for (const column of SESSION_BOARD_COLUMNS) board[column] = board[column].filter((id) => id !== move.sessionId);
  const target = board[move.column];
  const index = move.beforeSessionId ? target.indexOf(move.beforeSessionId) : -1;
  target.splice(index < 0 ? target.length : index, 0, move.sessionId);
  if (move.column === "todo") board.todoOrderedAt = new Date().toISOString();
  return board;
}
