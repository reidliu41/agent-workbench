import type { SessionBoardState } from "@agent-workbench/protocol";

export const boardLabels = { todo: "To do", doing: "Doing", done: "Done" };

// A sidebar move can happen while Board or Graph is open. Reuse the saved
// response without reloading the catalog or retaining it after the view closes.
const listeners = new Set<(backendId: string, board: SessionBoardState) => void>();

export function watchBoardMoves(
  backendId: string,
  apply: (board: SessionBoardState) => void,
): () => void {
  const receive = (agent: string, board: SessionBoardState) => {
    if (backendId === agent) apply(board);
  };
  listeners.add(receive);
  return () => {
    listeners.delete(receive);
  };
}

export function notifyBoardMove(backendId: string, board: SessionBoardState): void {
  for (const receive of listeners) receive(backendId, board);
}
